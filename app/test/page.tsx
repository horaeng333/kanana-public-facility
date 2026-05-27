/**
 * /test — 개발용 텍스트 모드 페이지 (ADR-012, Phase A).
 *
 * 목적: 음성 인식 변수를 제거하고 의도 분류 / filter 추출 / normalize / applyIntent 흐름만
 *       단독 검증. 한도 10회/일 환경에서 프롬프트 iteration 효율 ↑.
 *
 * 두 가지 모드:
 *  - 단일 입력: 발화 한 줄 → IntentJSON 확인
 *  - 배치 모드: 06-test-cases.md 의 케이스를 줄바꿈으로 붙여 일괄 실행 → 통과율 측정
 *
 * 프로덕션 사용자 동선과 무관 — 메뉴 노출 없음.
 */
"use client";
import { useCallback, useMemo, useState } from "react";
import {
  isValidIntent,
  normalizeIntent,
  type IntentJSON,
} from "@/lib/intent";
import type { HistoryTurn } from "@/lib/kanana-prompt";

interface RunResult {
  text: string;
  raw?: IntentJSON;
  normalized?: IntentJSON;
  error?: string;
  ms: number;
}

export default function TestPage() {
  const [text, setText] = useState("강남구 도서관 알려줘");
  const [history, setHistory] = useState<HistoryTurn[]>([]);
  const [results, setResults] = useState<RunResult[]>([]);
  const [running, setRunning] = useState(false);
  const [batchInput, setBatchInput] = useState("");
  const [districtCtx, setDistrictCtx] = useState("마포구");

  const callApi = useCallback(
    async (utterance: string, hist: HistoryTurn[]): Promise<RunResult> => {
      const start = Date.now();
      try {
        const res = await fetch("/api/voice", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: utterance,
            history: hist,
            client_context: {
              current_district: districtCtx || null,
              user_lat: null,
              user_lng: null,
              now_hhmm: new Date().toTimeString().slice(0, 5),
            },
            audio_mode: "browser",
          }),
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => "");
          return { text: utterance, error: `HTTP ${res.status}: ${errBody.slice(0, 200)}`, ms: Date.now() - start };
        }
        if (!res.body) {
          return { text: utterance, error: "응답 본문 없음", ms: Date.now() - start };
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let raw: IntentJSON | undefined;
        let serverError: string | undefined;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl;
          while ((nl = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line) continue;
            try {
              const obj = JSON.parse(line);
              if (obj.type === "meta" && isValidIntent(obj.data)) {
                raw = obj.data as IntentJSON;
              } else if (obj.type === "error") {
                serverError = obj.message || obj.code;
              }
            } catch {
              /* 미완 라인 무시 */
            }
          }
        }

        if (serverError) {
          return { text: utterance, error: serverError, ms: Date.now() - start };
        }
        if (!raw) {
          return { text: utterance, error: "의도 JSON 미수신", ms: Date.now() - start };
        }

        const normalized = normalizeIntent(raw);
        return { text: utterance, raw, normalized, ms: Date.now() - start };
      } catch (e: any) {
        return { text: utterance, error: e?.message ?? "네트워크 오류", ms: Date.now() - start };
      }
    },
    [districtCtx],
  );

  const runOne = useCallback(async () => {
    if (!text.trim() || running) return;
    setRunning(true);
    const r = await callApi(text.trim(), history);
    setResults((prev) => [r, ...prev]);
    // history 누적 — 멀티턴 테스트 가능
    if (r.normalized) {
      setHistory((prev) => [
        ...prev,
        { role: "user", transcript: r.normalized!.transcript },
        { role: "assistant", assistant_json: JSON.stringify(r.normalized) },
      ]);
    }
    setRunning(false);
  }, [text, history, running, callApi]);

  const runBatch = useCallback(async () => {
    if (running) return;
    const lines = batchInput
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    setRunning(true);
    const acc: RunResult[] = [];
    for (const line of lines) {
      // 배치는 history 없이 단일 턴씩 — 의도 분류 정확도 측정
      const r = await callApi(line, []);
      acc.push(r);
      setResults([...acc].reverse());
    }
    setRunning(false);
  }, [batchInput, running, callApi]);

  const reset = () => {
    setHistory([]);
    setResults([]);
  };

  const stats = useMemo(() => {
    const total = results.length;
    const ok = results.filter((r) => !!r.normalized && !r.error).length;
    const failed = total - ok;
    const avgMs = total
      ? Math.round(results.reduce((s, r) => s + r.ms, 0) / total)
      : 0;
    return { total, ok, failed, avgMs };
  }, [results]);

  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <header>
          <h1 className="text-xl font-bold">/test — 텍스트 모드 회귀</h1>
          <p className="text-sm text-slate-600">
            음성 인식 변수 제거 · 의도 분류/filter/normalize 단독 검증 · 한도 절약 iteration용
          </p>
        </header>

        <section className="rounded-lg border bg-white p-4">
          <label className="text-xs font-medium text-slate-500">
            현재 사용자 위치(구) — 컨텍스트 주입용
          </label>
          <input
            value={districtCtx}
            onChange={(e) => setDistrictCtx(e.target.value)}
            placeholder="예: 마포구 (비우면 알 수 없음)"
            className="mt-1 w-full rounded border px-3 py-2 text-sm"
          />
        </section>

        <section className="rounded-lg border bg-white p-4 space-y-3">
          <div>
            <label className="text-xs font-medium text-slate-500">
              단일 발화 (Enter로 실행 / history 누적 → 멀티턴 검증 가능)
            </label>
            <div className="mt-1 flex gap-2">
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void runOne();
                }}
                placeholder='예: "강남구 도서관 알려줘"'
                className="flex-1 rounded border px-3 py-2 text-sm"
                disabled={running}
              />
              <button
                onClick={() => void runOne()}
                disabled={running || !text.trim()}
                className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {running ? "..." : "실행"}
              </button>
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-500">
              배치 (한 줄에 하나씩 — history 없이 단일 턴씩 평가)
            </label>
            <textarea
              value={batchInput}
              onChange={(e) => setBatchInput(e.target.value)}
              placeholder={"강남구 도서관 알려줘\n근처 야경 명소\n거기 전화번호\n응 부탁해\n어 잠시만요"}
              rows={4}
              className="mt-1 w-full rounded border px-3 py-2 text-sm font-mono"
              disabled={running}
            />
            <button
              onClick={() => void runBatch()}
              disabled={running || !batchInput.trim()}
              className="mt-2 rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {running ? "실행 중..." : "배치 실행"}
            </button>
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-500">
            <button
              onClick={reset}
              className="rounded border px-3 py-1 hover:bg-slate-100"
            >
              초기화
            </button>
            <span>history: {history.length}턴</span>
            <span>
              결과 {stats.total} · 성공 {stats.ok} · 실패 {stats.failed} · 평균 {stats.avgMs}ms
            </span>
          </div>
        </section>

        <section className="space-y-2">
          {results.length === 0 && (
            <div className="rounded-lg border border-dashed bg-white/50 p-8 text-center text-sm text-slate-400">
              결과가 여기 표시됩니다.
            </div>
          )}
          {results.map((r, i) => (
            <article
              key={i}
              className={`rounded-lg border p-3 text-sm ${
                r.error ? "border-rose-300 bg-rose-50" : "bg-white"
              }`}
            >
              <header className="flex items-center justify-between">
                <span className="font-medium">🎙 {r.text}</span>
                <span className="text-xs text-slate-400">{r.ms}ms</span>
              </header>
              {r.error && (
                <div className="mt-1 text-rose-600">❌ {r.error}</div>
              )}
              {r.normalized && (
                <div className="mt-2 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="font-medium text-slate-700 mb-1">정규화 후</div>
                    <pre className="rounded bg-slate-50 p-2 overflow-x-auto">
                      {JSON.stringify(r.normalized, null, 2)}
                    </pre>
                  </div>
                  {r.raw && (
                    <div>
                      <div className="font-medium text-slate-500 mb-1">모델 원본</div>
                      <pre className="rounded bg-slate-50 p-2 overflow-x-auto text-slate-500">
                        {JSON.stringify(r.raw, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </article>
          ))}
        </section>
      </div>
    </div>
  );
}
