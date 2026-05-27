"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { chunksDurationSec, chunksToBase64Wav } from "@/lib/wav";

export interface RecordingResult {
  wavBase64: string;
  durationSec: number;
}

export interface UseVoiceRecording {
  isSupported: boolean;
  isRecording: boolean;
  rms: number;
  /** 녹음 시작. Promise는 자동/수동 정지 시점에 결과로 resolve */
  start: () => Promise<RecordingResult | null>;
  /** 사용자 강제 종료. start()의 Promise 가 resolve 됨 */
  stop: () => void;
  error: string | null;
}

/**
 * 마이크 녹음 + 침묵 자동 종료 + 16kHz WAV base64 출력.
 *
 *   start() ─녹음 시작─▶ 침묵 감지로 자동 stop ─▶ Promise resolve(RecordingResult|null)
 *           └──사용자가 stop() 호출 가능────────┘
 *
 * 길이 < MIN_DURATION_SEC 이면 resolve(null).
 *
 * 비고: ScriptProcessorNode 는 deprecated 지만 모든 브라우저 호환.
 * 08-known-issues 참조 — AudioWorklet 마이그레이션은 MVP 후.
 */
const SILENCE_THRESHOLD = 0.015;
const SILENCE_HOLD_MS = 1500;     // 어르신 호흡 고려
const MIN_DURATION_SEC = 0.5;
const MAX_DURATION_SEC = 30;
const PROCESSOR_BUFFER_SIZE = 4096;

export function useVoiceRecording(): UseVoiceRecording {
  const [isRecording, setIsRecording] = useState(false);
  const [rms, setRms] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isSupported, setIsSupported] = useState(true);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ok =
      !!navigator.mediaDevices?.getUserMedia &&
      !!(window.AudioContext || (window as any).webkitAudioContext);
    setIsSupported(ok);
  }, []);

  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const chunksRef = useRef<Float32Array[]>([]);
  const inputSampleRateRef = useRef<number>(48000);

  const silenceStartRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const resolverRef = useRef<((r: RecordingResult | null) => void) | null>(
    null,
  );
  // 자동 정지 후 stop 함수가 중복 호출되는 것 막기
  const finishingRef = useRef(false);

  const teardown = useCallback(() => {
    try { processorRef.current?.disconnect(); } catch {}
    try { sourceRef.current?.disconnect(); } catch {}
    streamRef.current?.getTracks().forEach((t) => t.stop());
    ctxRef.current?.close().catch(() => {});
    processorRef.current = null;
    sourceRef.current = null;
    streamRef.current = null;
    ctxRef.current = null;
    silenceStartRef.current = null;
    setIsRecording(false);
  }, []);

  /** 내부: 현재 chunks → 결과, 정리, resolver 호출 */
  const finish = useCallback(() => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    const chunks = chunksRef.current;
    const sr = inputSampleRateRef.current;
    chunksRef.current = [];
    const dur = chunksDurationSec(chunks, sr);
    const result: RecordingResult | null =
      dur < MIN_DURATION_SEC
        ? null
        : { wavBase64: chunksToBase64Wav(chunks, sr), durationSec: dur };
    teardown();
    resolverRef.current?.(result);
    resolverRef.current = null;
  }, [teardown]);

  const stop = useCallback(() => {
    if (!finishingRef.current && resolverRef.current) finish();
  }, [finish]);

  const start = useCallback((): Promise<RecordingResult | null> => {
    return new Promise(async (resolve) => {
      if (isRecording || resolverRef.current) {
        resolve(null);
        return;
      }
      setError(null);
      chunksRef.current = [];
      silenceStartRef.current = null;
      startedAtRef.current = performance.now();
      finishingRef.current = false;
      resolverRef.current = resolve;

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        streamRef.current = stream;

        const AC =
          window.AudioContext || (window as any).webkitAudioContext;
        let ctx: AudioContext;
        try {
          ctx = new AC({ sampleRate: 16000 });
        } catch {
          ctx = new AC();
        }
        ctxRef.current = ctx;
        inputSampleRateRef.current = ctx.sampleRate;

        const source = ctx.createMediaStreamSource(stream);
        sourceRef.current = source;

        const processor = ctx.createScriptProcessor(
          PROCESSOR_BUFFER_SIZE,
          1,
          1,
        );
        processorRef.current = processor;

        processor.onaudioprocess = (e: AudioProcessingEvent) => {
          if (finishingRef.current) return;
          const input = e.inputBuffer.getChannelData(0);
          chunksRef.current.push(new Float32Array(input));

          let sumSq = 0;
          for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
          const currentRms = Math.sqrt(sumSq / input.length);
          setRms(currentRms);

          const now = performance.now();
          if (currentRms < SILENCE_THRESHOLD) {
            if (silenceStartRef.current == null) {
              silenceStartRef.current = now;
            } else if (now - silenceStartRef.current >= SILENCE_HOLD_MS) {
              // 침묵 임계 시간 초과 → 자동 종료
              queueMicrotask(finish);
            }
          } else {
            silenceStartRef.current = null;
          }

          if (now - startedAtRef.current > MAX_DURATION_SEC * 1000) {
            queueMicrotask(finish);
          }
        };

        source.connect(processor);
        processor.connect(ctx.destination);
        setIsRecording(true);
      } catch (e: any) {
        setError(e?.message ?? "마이크 접근 실패");
        teardown();
        resolverRef.current = null;
        resolve(null);
      }
    });
  }, [isRecording, finish, teardown]);

  useEffect(() => () => teardown(), [teardown]);

  return { isSupported, isRecording, rms, start, stop, error };
}
