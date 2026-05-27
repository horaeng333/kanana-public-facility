"use client";
import { useCallback, useRef, useState } from "react";
import {
  applyIntent,
  isValidIntent,
  normalizeIntent,
  type ApplyIntentDeps,
  type IntentJSON,
} from "@/lib/intent";
import type { HistoryTurn } from "@/lib/kanana-prompt";
import { getAudioMode, speak, cancelSpeak } from "@/lib/tts";
import {
  awaitPlaybackEnd,
  cancelAudio,
  playPcmChunk,
  signalChunksDone,
  unlockAudio,
} from "@/lib/audio-player";
import type { DiagError, VoiceState } from "@/lib/voice-types";
import { useVoiceRecording } from "./useVoiceRecording";

interface UseVoiceSessionOpts extends ApplyIntentDeps {
  getClientContext: () => {
    current_district: string | null;
    user_lat: number | null;
    user_lng: number | null;
  };
}

export interface UseVoiceSession {
  state: VoiceState;
  lastIntent: IntentJSON | null;
  history: HistoryTurn[];
  diagError: DiagError | null;
  tap: () => Promise<void>;
  /** 디버그 — 텍스트 입력 모드. 음성 ASR 변수 제거하고 의도 분류+카드+TTS 흐름 검증 */
  submitText: (text: string) => Promise<void>;
  reset: () => void;
  isSupported: boolean;
}

const MAX_HISTORY = 6;            // 최근 3턴(user+assistant 쌍 3개)
const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * 음성 세션 상태머신 + 멀티턴 history + transcript 캐시.
 *
 * 캐시(ADR-007): 같은 transcript 재발화 시 API 호출 생략.
 * 데모 사용은 별도. 이 훅은 항상 /api/voice (실제 Kanana-O) 호출.
 */
export function useVoiceSession(opts: UseVoiceSessionOpts): UseVoiceSession {
  const rec = useVoiceRecording();
  const [state, setState] = useState<VoiceState>("idle");
  const [lastIntent, setLastIntent] = useState<IntentJSON | null>(null);
  const [history, setHistory] = useState<HistoryTurn[]>([]);
  const [diagError, setDiagError] = useState<DiagError | null>(null);

  const makeDiag = (
    e: any,
    phase: DiagError["phase"],
    extra?: Partial<DiagError>,
  ): DiagError => ({
    message: e?.message ?? "알 수 없는 오류",
    code: e?.diagCode,
    httpStatus: e?.diagStatus,
    rawBody: e?.diagBody,
    phase,
    ts: new Date().toISOString(),
    ...extra,
  });

  if (!rec.isSupported && state !== "unsupported") {
    setState("unsupported");
  }

  const inFlightRef = useRef(false);
  const cacheRef = useRef<Map<string, { at: number; intent: IntentJSON }>>(
    new Map(),
  );
  const historyRef = useRef<HistoryTurn[]>([]);
  historyRef.current = history;

  const callServer = useCallback(
    async (input: { wavBase64?: string; text?: string }): Promise<IntentJSON> => {
      const ctx = opts.getClientContext();

      // throw 에 진단 필드를 첨부하는 헬퍼
      const diagThrow = (
        msg: string,
        opts2?: { code?: string; status?: number; body?: string },
      ): never => {
        const e = new Error(msg) as any;
        e.diagCode = opts2?.code;
        e.diagStatus = opts2?.status;
        e.diagBody = opts2?.body?.slice(0, 2000);
        throw e;
      };

      // ADR-010: NEXT_PUBLIC_VOICE_API_MODE=demo 이면 /api/voice/demo 라우트로 전환.
      const endpoint =
        process.env.NEXT_PUBLIC_VOICE_API_MODE === "demo"
          ? "/api/voice/demo"
          : "/api/voice";

      // ADR-017+: input 일반화 — wavBase64(음성) 또는 text(텍스트 디버그 모드) 둘 중 하나
      const requestBody: Record<string, unknown> = {
        history: historyRef.current.slice(-MAX_HISTORY),
        client_context: {
          ...ctx,
          now_hhmm: new Date().toTimeString().slice(0, 5),
        },
        audio_mode: getAudioMode(),
      };
      if (input.wavBase64) requestBody.audio_wav_b64 = input.wavBase64;
      if (input.text) requestBody.text = input.text;

      let res: Response;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody),
        });
      } catch (e: any) {
        diagThrow(`네트워크 오류: ${e?.message ?? "fetch 실패"}`, { code: "network" });
      }

      // 503/401 등 비정상 HTTP — JSON body 전체 캡처
      if (!res!.ok) {
        const rawBody = await res!.text().catch(() => "");
        let msg = `HTTP ${res!.status}`;
        let code: string | undefined;
        try {
          const obj = JSON.parse(rawBody);
          msg = obj.message || obj.code || msg;
          code = obj.code;
        } catch { /* raw text 그대로 */ }
        diagThrow(msg, { code, status: res!.status, body: rawBody });
      }
      if (!res!.body) diagThrow("응답 본문 없음", { status: res!.status });
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const reader = res!.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let intent: IntentJSON | null = null;
      // 스트림에서 받은 라인들 중 비정상 라인 누적 (진단용)
      const rawLines: string[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;

          let obj: {
            type: string;
            data?: unknown;
            message?: string;
            code?: string;
            diag?: Record<string, unknown>;
          } | null = null;
          try {
            obj = JSON.parse(line);
          } catch {
            rawLines.push(line.slice(0, 200));
            continue;
          }
          if (!obj) continue;

          if (obj.type === "meta" && isValidIntent(obj.data)) {
            intent = obj.data as IntentJSON;
          } else if (obj.type === "response_meta") {
            // ADR-017: 2차 호출 결과 — speak 갱신
            const speakUpdated = (obj.data as { speak?: unknown } | undefined)?.speak;
            if (intent !== null && typeof speakUpdated === "string" && speakUpdated.trim()) {
              const base = intent as IntentJSON;
              intent = { ...base, speak: speakUpdated };
            }
          } else if (obj.type === "error") {
            // diag 필드가 있으면 사람이 읽기 좋은 형태로 rawBody 구성
            const diagBody = obj.diag
              ? formatServerDiag(obj.diag)
              : line.slice(0, 2000);
            // catch 밖에서 throw — 같은 catch에 삼켜지지 않도록
            diagThrow(obj.message || obj.code || "server error", {
              code: obj.code,
              status: res!.status,
              body: diagBody,
            });
          } else if (obj.type === "audio_chunk") {
            // ADR-024: PCM 모드 — base64 청크 받자마자 클라이언트 AudioContext에 schedule.
            // 스트리밍 도착 즉시 재생 시작 (latency 최소화).
            const b64 = (obj as { b64?: unknown }).b64;
            if (typeof b64 === "string" && b64.length > 0) {
              playPcmChunk(b64);
            }
          } else if (obj.type === "done") {
            // 모든 audio chunk 도착 완료 신호. awaitPlaybackEnd 가 resolve 가능 상태로.
            signalChunksDone();
          } else {
            rawLines.push(line.slice(0, 200));
          }
        }
      }

      if (!intent) {
        diagThrow("응답에 의도 JSON이 없습니다", {
          code: "no_intent",
          status: res!.status,
          body: rawLines.length > 0
            ? `수신된 라인:\n${rawLines.join("\n")}`
            : "(수신된 데이터 없음)",
        });
      }
      return intent!;
    },
    [opts],
  );

  const cacheGet = useCallback(
    (transcript: string): IntentJSON | null => {
      if (!transcript) return null;
      const hit = cacheRef.current.get(transcript);
      if (!hit) return null;
      if (Date.now() - hit.at > CACHE_TTL_MS) {
        cacheRef.current.delete(transcript);
        return null;
      }
      return hit.intent;
    },
    [],
  );

  const cachePut = useCallback((intent: IntentJSON) => {
    if (!intent.transcript) return;
    cacheRef.current.set(intent.transcript, { at: Date.now(), intent });
  }, []);

  const pushHistory = useCallback((intent: IntentJSON) => {
    const userTurn: HistoryTurn = {
      role: "user",
      transcript: intent.transcript,
    };
    // ADR-011: assistant 턴에 IntentJSON 그대로 — 멀티턴에서 모델이 자기 형식 이어가도록
    const asstTurn: HistoryTurn = {
      role: "assistant",
      assistant_json: JSON.stringify(intent),
      context_ref: intent.context_ref ?? null,
    };
    setHistory((prev) => {
      const next = [...prev, userTurn, asstTurn];
      return next.length > MAX_HISTORY ? next.slice(-MAX_HISTORY) : next;
    });
  }, []);

  const processResult = useCallback(
    async (input: { wavBase64?: string; text?: string }) => {
      setState("processing");
      try {
        const rawIntent = await callServer(input);
        // 부분 JSON 방어 (ADR-010): 누락 필드 기본값 채우기 — applyIntent/렌더 .join 크래시 방지
        const intent = normalizeIntent(rawIntent);

        // 캐시에 이미 있는 transcript면 그쪽 결과를 우선 (디터미니스틱)
        const cached = cacheGet(intent.transcript);
        const finalIntent = cached ?? intent;
        if (!cached) cachePut(intent);

        setLastIntent(finalIntent);
        pushHistory(finalIntent);
        applyIntent(finalIntent, opts);

        // ADR-024: 음성 재생 — PCM 모드와 browser TTS 모드 분리.
        // PCM: Kanana-O가 보낸 audio 청크는 audio_chunk 이벤트에서 이미 schedule됨.
        //      여기선 재생 완료만 기다림. (OS 내장 TTS 호출 X — 페르소나 톤 보존)
        // browser: 기존 OS 내장 TTS 흐름.
        // 양쪽 모두 8초 안전망 타임아웃 — Promise stuck 으로 버튼 안 풀리는 사고 방지.
        const mode = getAudioMode();
        if (finalIntent.speak || mode === "pcm") {
          setState("speaking");
          const playPromise =
            mode === "pcm"
              ? awaitPlaybackEnd()
              : finalIntent.speak
                ? speak(finalIntent.speak, mode)
                : Promise.resolve();
          await Promise.race([
            playPromise,
            new Promise<void>((r) => setTimeout(r, 20000)),
          ]);
        }
        setState("idle");
      } catch (e: any) {
        setDiagError(makeDiag(e, "stream"));
        setState("error");
      }
    },
    [callServer, cacheGet, cachePut, pushHistory, opts],
  );

  const tap = useCallback(async () => {
    // ADR-024: user gesture 안에서 AudioContext unlock — iOS Safari/Android 모바일 필수.
    // 마이크 권한 요청 + Kanana-O PCM 재생 모두 이 unlock에 의존.
    unlockAudio();
    cancelSpeak();
    cancelAudio();
    if (state === "unsupported") return;
    if (inFlightRef.current) return;

    if (state === "speaking") {
      setState("idle");
      return;
    }
    if (state === "listening") {
      rec.stop();
      return;
    }
    if (state === "idle" || state === "error") {
      setDiagError(null);
      inFlightRef.current = true;
      try {
        setState("listening");
        const result = await rec.start();
        if (!result) {
          setState("idle");
          return;
        }
        await processResult({ wavBase64: result.wavBase64 });
      } catch (e: any) {
        setDiagError(makeDiag(e, "recording"));
        setState("error");
      } finally {
        inFlightRef.current = false;
      }
    }
  }, [state, rec, processResult]);

  /**
   * 디버그용 텍스트 입력 모드 (ADR-017+).
   * 음성 ASR 변수 제거하고 의도 분류 + 카드 갱신 + TTS 흐름 전체 검증.
   */
  const submitText = useCallback(
    async (text: string) => {
      if (!text.trim() || inFlightRef.current) return;
      // ADR-024: 텍스트 모드도 user gesture에서 호출됨 (실행 버튼). unlock 같이.
      unlockAudio();
      cancelSpeak();
      cancelAudio();
      if (state === "speaking") setState("idle");
      setDiagError(null);
      inFlightRef.current = true;
      try {
        await processResult({ text: text.trim() });
      } finally {
        inFlightRef.current = false;
      }
    },
    [state, processResult],
  );

  const reset = useCallback(() => {
    cancelSpeak();
    cancelAudio();
    setHistory([]);
    setLastIntent(null);
    setDiagError(null);
    cacheRef.current.clear();
    setState(rec.isSupported ? "idle" : "unsupported");
  }, [rec.isSupported]);

  return {
    state,
    lastIntent,
    history,
    diagError,
    tap,
    submitText,
    reset,
    isSupported: rec.isSupported,
  };
}

/** 서버 no_meta 에러의 diag 객체를 사람이 읽기 좋은 텍스트로 변환 */
function formatServerDiag(d: Record<string, unknown>): string {
  const lines: string[] = [
    `upstream HTTP: ${d.upstreamStatus ?? "—"}`,
    `수신 바이트: ${d.totalBytes ?? "—"}`,
    `전체 라인: ${d.totalRawLines ?? "—"}  data: 라인: ${d.dataLineCount ?? "—"}  [DONE] 수신: ${d.gotDone ? "Y" : "N"}`,
    `jsonAccum 길이: ${d.jsonAccumLength ?? "—"}`,
  ];

  if (d.jsonParseError) {
    lines.push(`JSON parse 에러: ${d.jsonParseError}`);
  }
  if (d.jsonAccumLength && Number(d.jsonAccumLength) > 0) {
    lines.push(`\n--- jsonAccum (처음 500자) ---\n${d.jsonAccumPreview}`);
  }
  if (Array.isArray(d.choiceKeysSample) && d.choiceKeysSample.length > 0) {
    lines.push(`\n--- content 없는 choice (처음 3개) ---`);
    lines.push(...d.choiceKeysSample);
  }
  if (Array.isArray(d.sampleLines) && d.sampleLines.length > 0) {
    lines.push(`\n--- SSE 처음 ${d.sampleLines.length}줄 ---`);
    lines.push(...d.sampleLines);
  }
  return lines.join("\n");
}
