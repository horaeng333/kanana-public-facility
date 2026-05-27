"use client";
import { useState } from "react";
import type { DiagError } from "@/lib/voice-types";

interface Props {
  diagError: DiagError;
  onDismiss?: () => void;
}

/**
 * 음성 API 오류 진단 패널.
 * 모바일에서 devtools 없이 서버 응답 구조를 확인할 수 있도록 화면에 직접 표시.
 * - 기본: 에러 요약 1줄 + "자세히" 버튼
 * - 펼쳤을 때: HTTP 상태·에러 코드·raw body 전체 (스크롤 가능, 텍스트 선택 가능)
 */
export default function VoiceDiagPanel({ diagError, onDismiss }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const fullText = buildFullText(diagError);

  const handleCopy = () => {
    navigator.clipboard?.writeText(fullText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div
      className="fixed bottom-6 left-3 right-20 z-[999] rounded-xl border border-rose-300 bg-rose-50 shadow-lg"
      style={{ userSelect: "text", WebkitUserSelect: "text" }}
    >
      {/* 요약 행 */}
      <div className="flex items-start gap-2 px-3 py-2">
        <span className="mt-px shrink-0 text-rose-500">⚠</span>
        <p className="flex-1 text-xs font-medium text-rose-800 leading-snug break-all">
          {diagError.message}
        </p>
        <div className="flex shrink-0 items-center gap-1 ml-1">
          <button
            onClick={() => setExpanded((v) => !v)}
            className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-rose-200 text-rose-800 active:bg-rose-300"
          >
            {expanded ? "접기" : "자세히"}
          </button>
          {onDismiss && (
            <button
              onClick={onDismiss}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-rose-200 text-rose-800 active:bg-rose-300"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* 상세 패널 */}
      {expanded && (
        <div className="border-t border-rose-200 px-3 pb-3">
          {/* 메타 행 */}
          <div className="flex flex-wrap gap-x-4 gap-y-1 pt-2 text-[11px] text-rose-700">
            <span>
              <span className="font-semibold">HTTP</span>{" "}
              {diagError.httpStatus ?? "—"}
            </span>
            <span>
              <span className="font-semibold">code</span>{" "}
              {diagError.code ?? "—"}
            </span>
            <span>
              <span className="font-semibold">phase</span>{" "}
              {diagError.phase ?? "—"}
            </span>
            <span>
              <span className="font-semibold">시각</span>{" "}
              {diagError.ts.replace("T", " ").replace(/\..+$/, "")}
            </span>
          </div>

          {/* raw body */}
          {diagError.rawBody && (
            <div className="mt-2">
              <p className="text-[10px] font-semibold text-rose-600 mb-1">
                서버 응답 (raw)
              </p>
              <pre
                className="max-h-48 overflow-y-auto rounded bg-rose-100 p-2 text-[10px] text-rose-900 whitespace-pre-wrap break-all leading-relaxed"
                style={{ userSelect: "text", WebkitUserSelect: "text" }}
              >
                {diagError.rawBody}
              </pre>
            </div>
          )}

          {/* 복사 버튼 */}
          <button
            onClick={handleCopy}
            className="mt-2 w-full rounded-lg py-1.5 text-xs font-medium bg-rose-200 text-rose-800 active:bg-rose-300"
          >
            {copied ? "복사됨 ✓" : "전체 복사"}
          </button>
        </div>
      )}
    </div>
  );
}

function buildFullText(e: DiagError): string {
  return [
    `[voice 에러 진단]`,
    `시각: ${e.ts}`,
    `메시지: ${e.message}`,
    `HTTP: ${e.httpStatus ?? "—"}`,
    `코드: ${e.code ?? "—"}`,
    `단계: ${e.phase ?? "—"}`,
    e.rawBody ? `\n--- 서버 응답 ---\n${e.rawBody}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
