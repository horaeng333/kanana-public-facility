/**
 * Intent JSON 스키마 + 클라이언트 상태 적용 함수.
 * 02-api-contract.md §2 의 단일 소스.
 */
import { CATEGORIES, type Category } from "./types";

export type Intent =
  | "search"
  | "detail"
  | "more"
  | "action_directions"
  | "action_call"
  | "stop"
  | "unknown";

export interface IntentFilter {
  category: string[];           // 비어있으면 전체
  district: string;             // "" = 현재 위치/전체
  sort: "distance" | "name";
  time_filter: boolean;
}

export interface IntentJSON {
  transcript: string;
  intent: Intent;
  filter?: IntentFilter;
  context_ref?: string | null;
  detail_field?: "phone" | "address" | "hours" | "all" | null;
  confirmed?: boolean | null;
  speak: string;
  confidence?: number;
}

export function isValidIntent(x: unknown): x is IntentJSON {
  if (!x || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  if (
    typeof o.transcript !== "string" ||
    typeof o.intent !== "string" ||
    typeof o.speak !== "string"
  ) return false;
  // filter가 있다면 category 배열이어야 함 (없으면 normalizeIntent에서 채움)
  if (o.filter && typeof o.filter === "object") {
    const f = o.filter as Record<string, unknown>;
    if (f.category !== undefined && !Array.isArray(f.category)) return false;
    if (f.district !== undefined && typeof f.district !== "string") return false;
  }
  return true;
}

/* ──────────────────────────────────────────────────────────
 * 모델 응답 정규화 (ADR-010 + 후속 보강)
 *
 * Kanana-O는 우리 스키마를 100% 따르지 않는 경향이 있다:
 *  - intent 값을 우리 enum 밖으로(예: "library_search") 자유롭게 만듦
 *  - filter.district / category 를 비워두고 transcript에만 정보 남김
 *
 * 정규화 책임:
 *  1. intent 별칭 매핑 (library_search → search 등)
 *  2. transcript에서 25개 구 이름 / 카테고리 키워드 추출해 filter 자동 채움
 *  3. 누락된 보조 필드 기본값 채움
 * ────────────────────────────────────────────────────────── */

const INTENT_ALIAS: Record<string, Intent> = {
  search: "search",
  library_search: "search",
  search_library: "search",
  facility_search: "search",
  find: "search",
  detail: "detail",
  info: "detail",
  more: "more",
  next: "more",
  action_directions: "action_directions",
  directions: "action_directions",
  navigate: "action_directions",
  action_call: "action_call",
  call: "action_call",
  phone_call: "action_call",
  stop: "stop",
  end: "stop",
  quit: "stop",
  unknown: "unknown",
};

const DISTRICT_LIST: readonly string[] = [
  "종로구", "중구", "용산구", "성동구", "광진구",
  "동대문구", "중랑구", "성북구", "강북구", "도봉구",
  "노원구", "은평구", "서대문구", "마포구", "양천구",
  "강서구", "구로구", "금천구", "영등포구", "동작구",
  "관악구", "서초구", "강남구", "송파구", "강동구",
];

// 카테고리 키워드 → 정식 카테고리 매핑 (입력 폭 넓게)
const CATEGORY_KEYWORDS: Array<{ keywords: readonly string[]; category: Category }> = [
  { keywords: ["도서관", "공공도서관", "독서실", "북카페"], category: "공공도서관" },
  { keywords: ["야경", "야경명소", "전망대", "노을", "뷰"], category: "야경명소" },
  { keywords: ["장난감", "장난감도서관", "키즈", "아이"], category: "장난감도서관" },
];

function aliasIntent(raw: string): Intent {
  const k = raw.toLowerCase().trim();
  return INTENT_ALIAS[k] ?? "unknown";
}

function inferDistrict(transcript: string): string {
  for (const d of DISTRICT_LIST) {
    if (transcript.includes(d)) return d;
    // "강남" 같이 "구" 없이 말한 경우도 인식
    const stem = d.slice(0, -1); // "강남구" → "강남"
    if (transcript.includes(stem)) return d;
  }
  return "";
}

function inferCategories(transcript: string): Category[] {
  const found: Category[] = [];
  for (const { keywords, category } of CATEGORY_KEYWORDS) {
    if (keywords.some((kw) => transcript.includes(kw)) && !found.includes(category)) {
      found.push(category);
    }
  }
  return found;
}

/**
 * 모델이 부분 JSON을 반환해도 안전하게 동작하도록 누락 필드를 기본값으로 채움 +
 * intent 별칭 매핑 + transcript 기반 자동 추출.
 */
export function normalizeIntent(raw: IntentJSON): IntentJSON {
  const transcript = raw.transcript ?? "";
  const intent = aliasIntent(raw.intent);

  // filter 정규화
  const f = raw.filter;
  const filterPresent = !!f || intent === "search"; // search면 filter 강제 생성
  let category: string[] = Array.isArray(f?.category) ? (f!.category as string[]) : [];
  let district = typeof f?.district === "string" ? f!.district : "";

  // transcript 기반 추출 (모델이 비워둔 경우만 보강 — 모델이 채운 건 존중)
  if (category.length === 0) {
    const inferred = inferCategories(transcript);
    if (inferred.length > 0) category = inferred;
  }
  if (!district) {
    const inferred = inferDistrict(transcript);
    if (inferred) district = inferred;
  }

  return {
    ...raw,
    intent,
    transcript,
    filter: filterPresent
      ? {
          category,
          district,
          sort: f?.sort === "name" ? "name" : "distance",
          time_filter: !!f?.time_filter,
        }
      : undefined,
    context_ref: raw.context_ref ?? null,
    detail_field: raw.detail_field ?? null,
    confirmed: raw.confirmed ?? null,
    confidence: typeof raw.confidence === "number" ? raw.confidence : 0,
  };
}

/* ──────────────────────────────────────────────────────────
 * 클라이언트 setter 어댑터
 * ────────────────────────────────────────────────────────── */

export interface ApplyIntentDeps {
  setSelectedDistrict: (d: string | null) => void;
  setActiveCategories: (s: Set<Category>) => void;
  setNearbyMode: (on: boolean) => void;
  /** "거기/그곳"의 대상 추적 — 멀티턴(Phase 2)부터 본격 사용 */
  setLastFacility?: (name: string | null) => void;
  /** 직전 발화 시설명 (지시어 fallback). ADR-024 F7. */
  lastFacility?: string | null;
  /** 액션 — Phase 3 에서 채움 */
  onDirections?: (facilityName: string) => void;
  onCall?: (facilityName: string) => void;
  onStop?: () => void;
}

/**
 * IntentJSON 한 건을 받아 React 상태를 갱신.
 * Phase 1 에서는 search 만 의미 있게 동작하고 나머지는 hook 으로만 남김.
 */
export function applyIntent(intent: IntentJSON, deps: ApplyIntentDeps): void {
  switch (intent.intent) {
    case "search": {
      const f = intent.filter;
      if (f) {
        // category: [] = 전체 표시 → 모든 카테고리 켜기
        const next: Set<Category> =
          f.category.length === 0
            ? new Set(CATEGORIES)
            : new Set(
                f.category.filter((c): c is Category =>
                  (CATEGORIES as readonly string[]).includes(c),
                ),
              );
        deps.setActiveCategories(next);

        // district: "" → 현재 위치 모드로
        if (f.district === "") {
          deps.setSelectedDistrict(null);
          deps.setNearbyMode(true);
        } else {
          deps.setSelectedDistrict(f.district);
          deps.setNearbyMode(false);
        }
      }
      break;
    }
    case "detail":
    case "more":
      // Phase 2 — context_ref 기반 멀티턴. 현재는 lastFacility 추적만.
      if (intent.context_ref) deps.setLastFacility?.(intent.context_ref);
      break;
    case "action_directions": {
      // ADR-024 F7: 1-pass로 즉시 카카오맵 연동.
      //  - 시설명 명시 발화 ("논현문화마루도서관 가는 방법") → context_ref에서 시설명 사용
      //  - 지시어 발화 ("거기 어떻게 가") → context_ref 비었으면 lastFacility로 fallback
      //  - confirmed 조건 제거 (명령형 발화도 즉시 액션)
      const target = intent.context_ref ?? deps.lastFacility ?? null;
      if (target) {
        deps.onDirections?.(target);
        deps.setLastFacility?.(target);
      }
      break;
    }
    case "action_call":
      if (intent.confirmed && intent.context_ref) {
        deps.onCall?.(intent.context_ref);
      }
      break;
    case "stop":
      deps.onStop?.();
      break;
    case "unknown":
    default:
      // speak 텍스트로 재요청 안내만 — 상태 변경 없음
      break;
  }
}
