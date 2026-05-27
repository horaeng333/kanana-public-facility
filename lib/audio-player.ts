"use client";

/**
 * ADR-024: Kanana-O PCM audio output 재생기.
 *
 * Kanana-O 응답 delta.audio.data 는 base64 encoded 24kHz 16-bit mono PCM
 * (HuggingFace 공식 API doc, snapcode.tistory.com/200 검증).
 *
 * 구조:
 *  - 모듈 단일 AudioContext (마이크용 ctx와 분리, 24kHz로 고정)
 *  - 청크 도착할 때마다 AudioBufferSourceNode 생성 → 시간 누적 schedule → 연속 재생
 *  - signalChunksDone() + 모든 source 재생 완료 → awaitPlaybackEnd resolve
 *
 * 모바일 호환:
 *  - iOS Safari/Android: AudioContext는 user gesture 안에서 unlock 필요
 *  - unlockAudio()를 마이크 버튼 onClick 안에서 호출 → 이후 비동기 콜백에서 schedule 가능
 *  - SpeechSynthesis와 달리 AudioContext는 unlock 후 비동기 재생 안정적
 *
 * Kanana-O 응답이 다른 sample rate를 보낸다면 빠르게/느리게 들림 — D2 검증에서 확인.
 */

const SAMPLE_RATE = 24000;
const SAFETY_TIMEOUT_MS = 20_000; // awaitPlaybackEnd 안전망

let ctx: AudioContext | null = null;
let nextStartTime = 0;
let activeSources: AudioBufferSourceNode[] = [];
let onEndCallbacks: Array<() => void> = [];
let chunksDoneSignaled = false;
let scheduledChunkCount = 0;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (ctx && ctx.state !== "closed") return ctx;
  const AC = (window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext) as typeof AudioContext | undefined;
  if (!AC) return null;
  try {
    ctx = new AC({ sampleRate: SAMPLE_RATE });
  } catch {
    // 일부 환경에서 sampleRate 옵션 거부 — 기본값으로
    ctx = new AC();
  }
  nextStartTime = 0;
  return ctx;
}

/**
 * user gesture 안에서 호출 — iOS Safari·Android AudioContext unlock.
 * 마이크 버튼 onClick 핸들러 안에서 부르세요.
 */
export function unlockAudio(): void {
  const c = getCtx();
  if (!c) return;
  if (c.state === "suspended") {
    void c.resume().catch(() => {});
  }
  // warmup: 1샘플 무음 재생 → 일부 모바일 브라우저에서 추가 unlock 신호
  try {
    const buf = c.createBuffer(1, 1, c.sampleRate);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(c.destination);
    src.start();
  } catch {
    /* warmup 실패 무해 */
  }
}

/**
 * base64 encoded raw PCM 16-bit mono 청크를 받아 schedule.
 * 디코드 실패는 무음으로 처리 (재생 흐름 끊기지 않음).
 */
export function playPcmChunk(b64: string): void {
  const c = getCtx();
  if (!c) return;

  try {
    // base64 → Uint8Array
    const bin = atob(b64);
    if (bin.length < 2) return;
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

    // Int16Array (LE) → Float32 (-1.0~1.0)
    const sampleCount = Math.floor(bytes.byteLength / 2);
    if (sampleCount === 0) return;
    const i16 = new Int16Array(bytes.buffer, bytes.byteOffset, sampleCount);
    const f32 = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) f32[i] = i16[i] / 32768;

    // 24kHz buffer 생성. ctx.sampleRate 와 다르면 브라우저가 자동 resample.
    const buf = c.createBuffer(1, sampleCount, SAMPLE_RATE);
    buf.copyToChannel(f32, 0);

    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(c.destination);

    const now = c.currentTime;
    const startAt = Math.max(nextStartTime, now);
    src.start(startAt);
    nextStartTime = startAt + buf.duration;

    activeSources.push(src);
    scheduledChunkCount++;

    src.onended = () => {
      const idx = activeSources.indexOf(src);
      if (idx >= 0) activeSources.splice(idx, 1);
      maybeNotifyEnd();
    };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[audio-player] playPcmChunk decode failed:", (e as Error).message);
  }
}

/**
 * 서버에서 모든 audio_chunk 도착 완료(`done` 이벤트) 시 호출.
 * 이미 schedule된 source가 모두 onended를 받으면 awaitPlaybackEnd가 resolve.
 */
export function signalChunksDone(): void {
  chunksDoneSignaled = true;
  maybeNotifyEnd();
}

function maybeNotifyEnd(): void {
  if (!chunksDoneSignaled) return;
  if (activeSources.length > 0) return;
  const cbs = onEndCallbacks;
  onEndCallbacks = [];
  chunksDoneSignaled = false;
  scheduledChunkCount = 0;
  for (const cb of cbs) {
    try {
      cb();
    } catch {
      /* callback 오류 격리 */
    }
  }
}

/**
 * 재생 완료까지 await.
 * 안전망 timeout — 안 끝나도 일정 시간 후 resolve 해서 UI stuck 방지.
 */
export function awaitPlaybackEnd(timeoutMs = SAFETY_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve) => {
    if (scheduledChunkCount === 0 && !chunksDoneSignaled) {
      // 청크가 한 번도 안 옴 — 즉시 resolve (PCM 모드 아닌 경우 등)
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    onEndCallbacks.push(finish);
    setTimeout(finish, timeoutMs);
  });
}

/** 현재 재생/스케줄링 중인 모든 source 즉시 중단 (barge-in). */
export function cancelAudio(): void {
  for (const s of activeSources) {
    try {
      s.stop();
    } catch {
      /* 이미 끝남 */
    }
  }
  activeSources = [];
  nextStartTime = ctx?.currentTime ?? 0;
  chunksDoneSignaled = false;
  scheduledChunkCount = 0;
  const cbs = onEndCallbacks;
  onEndCallbacks = [];
  for (const cb of cbs) {
    try {
      cb();
    } catch {
      /* 무시 */
    }
  }
}

/** 진단/디버그 용 — 현재 상태 스냅샷. */
export function audioPlayerState(): {
  ctxState: AudioContextState | "none";
  activeSourceCount: number;
  scheduledChunkCount: number;
  chunksDoneSignaled: boolean;
  nextStartTime: number;
} {
  return {
    ctxState: ctx?.state ?? "none",
    activeSourceCount: activeSources.length,
    scheduledChunkCount,
    chunksDoneSignaled,
    nextStartTime,
  };
}
