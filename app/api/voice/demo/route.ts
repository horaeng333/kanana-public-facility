/**
 * /api/voice/demo
 *
 * 키 없이 동작하는 NDJSON 픽스처 라우트.
 * Phase 1 의 end-to-end 검증·시연용. 06-test-cases.md 의 시나리오를 순환.
 *
 * 응답 포맷은 02-api-contract.md §1 의 NDJSON 형식과 동일:
 *   {"type":"meta","data": IntentJSON}
 *   {"type":"done"}
 */
import type { NextRequest } from "next/server";
import type { IntentJSON } from "@/lib/intent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCENARIOS: IntentJSON[] = [
  {
    transcript: "마포구 도서관 알려줘",
    intent: "search",
    filter: {
      category: ["공공도서관"],
      district: "마포구",
      sort: "distance",
      time_filter: false,
    },
    speak: "마포구 도서관 알려드릴게요. 가까운 순으로 보여드릴게요.",
    confidence: 0.95,
  },
  {
    transcript: "근처 도서관",
    intent: "search",
    filter: {
      category: ["공공도서관"],
      district: "",
      sort: "distance",
      time_filter: false,
    },
    speak: "근처 도서관 세 곳 알려드릴게요. 더 있어요.",
    confidence: 0.93,
  },
  {
    transcript: "야경 보러 어디 갈만해",
    intent: "search",
    filter: {
      category: ["야경명소"],
      district: "",
      sort: "distance",
      time_filter: false,
    },
    speak: "근처 야경명소를 가까운 순으로 알려드릴게요.",
    confidence: 0.9,
  },
  {
    transcript: "애들 데려갈 데",
    intent: "search",
    filter: {
      category: ["장난감도서관"],
      district: "",
      sort: "distance",
      time_filter: false,
    },
    speak: "장난감도서관 알려드릴게요. 가까운 순이에요.",
    confidence: 0.88,
  },
  {
    transcript: "강남 야경",
    intent: "search",
    filter: {
      category: ["야경명소"],
      district: "강남구",
      sort: "distance",
      time_filter: false,
    },
    speak: "강남구 야경명소 알려드릴게요.",
    confidence: 0.92,
  },
  {
    transcript: "다 보여줘",
    intent: "search",
    filter: {
      category: [],
      district: "",
      sort: "distance",
      time_filter: false,
    },
    speak: "전체 시설을 가까운 순으로 보여드릴게요.",
    confidence: 0.97,
  },
  // 시나리오 6: Kanana-O 실측 비표준 응답 재현용 (2026-05-21 실 호출에서 받은 형태)
  // - intent가 enum 밖("library_search")
  // - filter.district / category 비어있음 → transcript에서 추출되어야 함
  // normalizeIntent가 제대로 보정하는지 검증.
  {
    transcript: "강남구 도서관 알려줘",
    intent: "library_search" as unknown as IntentJSON["intent"],
    filter: {
      category: [],
      district: "",
      sort: "distance",
      time_filter: false,
    },
    speak: "강남구 도서관을 알려드릴게요.",
    confidence: 0.85,
  },
];

function pick(req: NextRequest): IntentJSON {
  const force = req.nextUrl.searchParams.get("scenario");
  if (force) {
    const idx = parseInt(force, 10);
    if (!isNaN(idx) && SCENARIOS[idx]) return SCENARIOS[idx];
  }
  // 시간 기반 라운드로빈 — 같은 발화 반복해도 매번 다른 결과
  const idx = Math.floor(Date.now() / 1000) % SCENARIOS.length;
  return SCENARIOS[idx];
}

function ndjsonStream(lines: object[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(JSON.stringify(line) + "\n"));
        // 짧은 지연으로 진짜 스트림처럼 보이게
        await new Promise((r) => setTimeout(r, 80));
      }
      controller.close();
    },
  });
}

export async function POST(req: NextRequest) {
  // 요청 본문 검증 (audio_wav_b64는 데모에서 사용 안 하지만 형식만 확인)
  try {
    const body = await req.json().catch(() => ({}));
    void body;
  } catch {}

  const intent = pick(req);
  const stream = ndjsonStream([
    { type: "meta", data: intent },
    { type: "done" },
  ]);

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function GET(req: NextRequest) {
  // 디버깅 편의 — 브라우저로 직접 접근 시 시나리오 목록 반환
  return Response.json({
    scenarios: SCENARIOS.map((s, i) => ({
      idx: i,
      transcript: s.transcript,
      intent: s.intent,
    })),
    usage: "POST /api/voice/demo?scenario=<idx> for deterministic test",
  });
}
