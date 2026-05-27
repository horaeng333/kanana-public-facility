"use client";
import { useState } from "react";
import { VOICE_LABELS, type VoiceState } from "@/lib/voice-types";

interface Props {
  state?: VoiceState;
  onClick?: (currentState: VoiceState) => void;
  /** 데모용: 외부 상태가 없으면 클릭마다 idle → listening → processing 순으로 순환 */
  demo?: boolean;
}

const DEMO_CYCLE: VoiceState[] = ["idle", "listening", "processing", "speaking"];

/**
 * 화면 우하단 고정 플로팅 마이크 버튼.
 *
 * 디자인 결정:
 *  - 고정 표시(KANANA_CONTEXT.md §4 Feature 1)
 *  - 단일 톤(어르신 모드 분기 없음) → 상태별 색만 바꿈
 *  - 큰 히트 영역(72px), aria-label, role=button
 *  - listening은 적색 펄스 + 외곽 ripple, processing은 회전 spinner
 */
export default function VoiceButton({ state, onClick, demo = true }: Props) {
  const [demoIdx, setDemoIdx] = useState(0);
  const effectiveState: VoiceState =
    state ?? (demo ? DEMO_CYCLE[demoIdx] : "idle");

  const handleClick = () => {
    if (effectiveState === "unsupported") return;
    if (state == null && demo) {
      setDemoIdx((i) => (i + 1) % DEMO_CYCLE.length);
    }
    onClick?.(effectiveState);
  };

  const visual = getVisual(effectiveState);

  return (
    <div className="fixed bottom-6 right-6 z-[1000] flex flex-col items-center gap-2 select-none">
      {/* status pill above button */}
      <div
        className="px-3 py-1 rounded-full text-xs font-medium shadow bg-white/95 backdrop-blur border text-slate-700"
        aria-live="polite"
      >
        {VOICE_LABELS[effectiveState]}
      </div>

      <button
        type="button"
        onClick={handleClick}
        aria-label={`음성 검색: ${VOICE_LABELS[effectiveState]}`}
        aria-pressed={effectiveState === "listening"}
        disabled={effectiveState === "unsupported"}
        className={`relative h-[72px] w-[72px] rounded-full shadow-lg transition-transform active:scale-95
          focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-300
          disabled:cursor-not-allowed ${visual.bg}`}
      >
        {/* ripple — listening 상태에서만 */}
        {effectiveState === "listening" && (
          <>
            <span className="absolute inset-0 rounded-full bg-red-500/40 animate-ping" />
            <span className="absolute -inset-2 rounded-full bg-red-500/20 animate-ping [animation-delay:300ms]" />
          </>
        )}

        {/* icon */}
        <span className="relative flex h-full w-full items-center justify-center text-white">
          {effectiveState === "processing" ? (
            <Spinner />
          ) : effectiveState === "speaking" ? (
            <SpeakerIcon />
          ) : effectiveState === "unsupported" ? (
            <MicOffIcon />
          ) : effectiveState === "error" ? (
            <AlertIcon />
          ) : (
            <MicIcon pulsing={effectiveState === "listening"} />
          )}
        </span>
      </button>
    </div>
  );
}

function getVisual(s: VoiceState): { bg: string } {
  switch (s) {
    case "listening":
      return { bg: "bg-red-500 hover:bg-red-600" };
    case "processing":
      return { bg: "bg-amber-500" };
    case "speaking":
      return { bg: "bg-emerald-500" };
    case "error":
      return { bg: "bg-rose-600 hover:bg-rose-700" };
    case "unsupported":
      return { bg: "bg-slate-400" };
    case "idle":
    default:
      return { bg: "bg-blue-600 hover:bg-blue-700" };
  }
}

/* ──────────────────────────── icons (inline SVG, no extra deps) */

function MicIcon({ pulsing = false }: { pulsing?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={`h-8 w-8 ${pulsing ? "animate-pulse" : ""}`}
      aria-hidden
    >
      <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3Z" />
      <path
        d="M19 11a1 1 0 0 0-2 0 5 5 0 0 1-10 0 1 1 0 0 0-2 0 7 7 0 0 0 6 6.92V20H8a1 1 0 0 0 0 2h8a1 1 0 0 0 0-2h-3v-2.08A7 7 0 0 0 19 11Z"
      />
    </svg>
  );
}

function MicOffIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-8 w-8" aria-hidden>
      <path d="M3.3 2.3a1 1 0 0 0-1.4 1.4L20.3 22a1 1 0 0 0 1.4-1.4l-2.6-2.6A7 7 0 0 0 19 11a1 1 0 0 0-2 0c0 1.2-.34 2.3-.93 3.25l-1.5-1.5c.27-.54.43-1.13.43-1.75V6a3 3 0 0 0-5.83-1.02L3.3 2.3ZM9 11V6.5L14.5 12c-.46.32-1 .5-1.5.5a3 3 0 0 1-3-3 3 3 0 0 1 .07-.5L9 11Zm-4 0a1 1 0 0 0-2 0 7 7 0 0 0 6 6.92V20H8a1 1 0 0 0 0 2h8a1 1 0 0 0 0-2h-3v-2.08c.5-.07.98-.2 1.44-.38L9.4 12.32A4.99 4.99 0 0 1 5 11Z" />
    </svg>
  );
}

function SpeakerIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-8 w-8" aria-hidden>
      <path d="M3 10v4a1 1 0 0 0 1 1h3l4 4a1 1 0 0 0 1.7-.7V5.7A1 1 0 0 0 11 5L7 9H4a1 1 0 0 0-1 1Zm13.5 2a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4Zm-2.5-8.5v2.07A6.5 6.5 0 0 1 18.5 12a6.5 6.5 0 0 1-4.5 6.43v2.07A8.5 8.5 0 0 0 20.5 12 8.5 8.5 0 0 0 14 3.5Z" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-8 w-8" aria-hidden>
      <path d="M12 2 1 21h22L12 2Zm0 6 8.5 14.5h-17L12 8Zm-1 5v4h2v-4h-2Zm0 6v2h2v-2h-2Z" />
    </svg>
  );
}

function Spinner() {
  return (
    <svg viewBox="0 0 24 24" className="h-8 w-8 animate-spin" aria-hidden>
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeOpacity="0.3"
        strokeWidth="3"
        fill="none"
      />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}
