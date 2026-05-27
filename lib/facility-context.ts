/**
 * 시설 매칭/요약 헬퍼 (ADR-017, 절충형 2-pass)
 *
 * 1차 호출 결과 IntentJSON으로 facilities.json을 필터하고,
 * 2차 Kanana 호출에 컨텍스트로 넣을 시설 정보 요약을 생성.
 *
 * 책임:
 *  - needs2ndPass(intent): 2차 호출 필요 여부 분기
 *  - matchFacilitiesForIntent: intent 종류별 시설 매칭
 *  - summarizeFacilitiesForPrompt: 모델 context에 넣을 텍스트 변환 (결측 명시)
 *
 * 비의도적 hallucination 방지: 시설 특성(어린이실·주차 등)은 데이터에 없는 항목.
 * 이 헬퍼는 facilities.json 필드만 사용 (name, address, phone, hours, district, category, lat, lng).
 */
import { haversineMeters } from "./distance";
import type { IntentJSON, Intent, IntentFilter } from "./intent";
import type { Facility } from "./types";
import { DISTRICT_NAMES } from "./kanana-prompt";

/**
 * 2차 Kanana 호출이 필요한 의도인지.
 *
 * ADR-024 변경: 모든 발화에 2-pass 강제 (단 unknown/stop 제외).
 *  - 1차: intent JSON 분류 (text only)
 *  - 2차: 자연 speak + audio (modalities text+audio) — 페르소나 음성 활성화
 *
 * unknown/stop은 audio 호출 의미 없음 (clarify 톤은 1차 speak로 충분, OS TTS fallback).
 *
 * ADR-024 F7 추가 제외: action_directions
 *  - 카카오맵으로 즉시 페이지 이탈 → 음성 안내 불필요 (카카오맵 자체 음성 안내 사용)
 *  - 1-pass로 API 절약 + UX 빠름
 */
export function needs2ndPass(intent: Intent): boolean {
  return (
    intent !== "unknown" &&
    intent !== "stop" &&
    intent !== "action_directions"
  );
}

/**
 * 2차 호출에서 시설 데이터 컨텍스트가 필요한 의도인지 (ADR-024).
 *
 * 변경 사유 (F5b): search에도 시설 데이터 주입 — 컨텍스트 없으면 모델이
 * "지금 마포구라서 강남까지 멀다" 같은 hallucination 응답 생성.
 * 상위 3개 시설을 컨텍스트로 주면 데이터 기반 자연 안내.
 */
export function needsFacilityContext(intent: Intent): boolean {
  return (
    intent === "search" ||
    intent === "detail" ||
    intent === "more" ||
    intent === "action_directions" ||
    intent === "action_call"
  );
}

export interface MatchResult {
  matched: Facility[];
  totalCount: number;
}

/**
 * ADR-019 안전망: history에서 가장 최근 search assistant_json을 파싱해 filter 추출.
 * 모델이 history 컨텍스트를 못 잡았을 때 매칭 fallback용.
 */
function extractLastSearchFilter(
  history: Array<{ role: string; assistant_json?: string }> | undefined,
): IntentFilter | null {
  if (!history || history.length === 0) return null;
  // 최신부터 거꾸로 — 가장 최근 assistant turn에서 search filter 찾기
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i];
    if (turn.role !== "assistant" || !turn.assistant_json) continue;
    try {
      const obj = JSON.parse(turn.assistant_json);
      if (
        obj?.intent === "search" &&
        obj?.filter &&
        typeof obj.filter === "object"
      ) {
        return obj.filter as IntentFilter;
      }
    } catch {
      /* invalid JSON — skip */
    }
  }
  return null;
}

/**
 * ADR-020: transcript에서 새 구 이름 명시 검사.
 * - "송파구 도서관" → "송파구" 반환
 * - "강남" (구 없이) → "강남구" 반환 (어간 매칭)
 * - "여기서/근처" → null (명시 없음)
 */
function transcriptHasExplicitDistrict(transcript: string): string | null {
  if (!transcript) return null;
  for (const d of DISTRICT_NAMES) {
    if (transcript.includes(d)) return d;
    // 어간 매칭: "강남구" → "강남"
    const stem = d.slice(0, -1);
    if (stem.length >= 2 && transcript.includes(stem)) return d;
  }
  return null;
}

/**
 * ADR-020: 사용자 멘탈 모델에 맞는 effective filter 결정.
 *
 * 우선순위:
 *  1. transcript에 새 구 이름 명시 → 그 구 우선 (사용자가 새 검색 시도)
 *  2. transcript에 명시 없음 + history search district 있음 → history district 유지
 *     (사용자 멘탈 모델: "여기서/그 중에" 등은 직전 검색 컨텍스트)
 *  3. 둘 다 없음 → 현재 turn filter
 *
 * detail / action_directions / action_call / more 의도에서 호출. search에는 불필요.
 */
function resolveEffectiveFilter(
  intent: IntentJSON,
  history: Array<{ role: string; assistant_json?: string }> | undefined,
): IntentFilter | null {
  const transcript = intent.transcript ?? "";
  const currentFilter = intent.filter;
  const historyFilter = extractLastSearchFilter(history);

  // 1. transcript에 새 구 명시 → 명시된 구 우선
  const explicit = transcriptHasExplicitDistrict(transcript);
  if (explicit) {
    return {
      category: currentFilter?.category ?? historyFilter?.category ?? [],
      district: explicit,
      sort: currentFilter?.sort ?? historyFilter?.sort ?? "distance",
      time_filter: currentFilter?.time_filter ?? false,
    };
  }

  // 2. transcript에 새 구 명시 없고 history에 search district 있음 → history 유지
  //    (사용자 멘탈 모델: "여기서/그 중에/저기" 등은 직전 검색 유지)
  if (historyFilter?.district) {
    return {
      category:
        currentFilter?.category && currentFilter.category.length > 0
          ? currentFilter.category
          : historyFilter.category ?? [],
      district: historyFilter.district,
      sort: currentFilter?.sort ?? historyFilter.sort ?? "distance",
      time_filter: currentFilter?.time_filter ?? false,
    };
  }

  // 3. 기본 — 현재 turn filter
  return currentFilter ?? null;
}

/**
 * 시설 풀에서 filter로 필터링 + (origin 있으면) 거리순 정렬.
 */
function filterAndSort(
  facilities: Facility[],
  filter: { category?: string[]; district?: string } | null | undefined,
  origin?: { lat: number; lng: number } | null,
): Facility[] {
  let pool = facilities;
  if (filter?.category && filter.category.length > 0) {
    pool = pool.filter((x) => filter.category!.includes(x.category));
  }
  if (filter?.district) {
    pool = pool.filter((x) => x.district === filter.district);
  }
  if (origin) {
    pool = pool
      .map((x) => ({ x, d: haversineMeters(origin.lat, origin.lng, x.lat, x.lng) }))
      .sort((a, b) => a.d - b.d)
      .map((p) => p.x);
  }
  return pool;
}

/**
 * intent의 필드(context_ref, filter)로 facilities를 매칭.
 *
 * - detail / action_*: context_ref 시설명으로 1개 매칭 (정확 → 부분)
 *   ★ ADR-019 fallback: context_ref 비었으면 직전 search filter로 검색 → 1번째 시설로 대체
 * - more: filter로 다시 검색 → 거리순 상위 5개
 * - search: 호출되지 않음 (1-pass)
 * - unknown / stop: 빈 결과
 */
export function matchFacilitiesForIntent(
  intent: IntentJSON,
  facilities: Facility[],
  origin?: { lat: number; lng: number } | null,
  history?: Array<{ role: string; assistant_json?: string }>,
): MatchResult {
  // detail/action_* — context_ref 시설명으로 1개 매칭
  if (
    intent.intent === "detail" ||
    intent.intent === "action_directions" ||
    intent.intent === "action_call"
  ) {
    const name = intent.context_ref?.trim();
    if (name) {
      // 정확 매치 → 부분 매치
      const exact = facilities.find((f) => f.name === name);
      if (exact) return { matched: [exact], totalCount: 1 };
      const partial = facilities.find((f) => f.name.includes(name) || name.includes(f.name));
      if (partial) return { matched: [partial], totalCount: 1 };
    }

    // ADR-020 fallback: resolveEffectiveFilter로 사용자 멘탈 모델 우선시
    // - transcript에 새 구 명시 → 그 구 (사용자 새 검색 의도)
    // - "여기서/그 중에" → history search district 유지 (모델이 GPS로 점프하더라도)
    const effectiveFilter = resolveEffectiveFilter(intent, history);
    if (effectiveFilter) {
      const pool = filterAndSort(facilities, effectiveFilter, origin);
      // 첫 번째 시설로 대체 매칭
      if (pool.length > 0) {
        return { matched: [pool[0]], totalCount: pool.length };
      }
    }

    return { matched: [], totalCount: 0 };
  }

  // more — filter 재검색 + 거리순 상위 5개. resolveEffectiveFilter도 적용 가능하지만
  // more는 보통 같은 검색 흐름이라 그대로 직전 search filter 우선.
  if (intent.intent === "more") {
    const filter = resolveEffectiveFilter(intent, history);
    const pool = filterAndSort(facilities, filter, origin);
    return { matched: pool.slice(0, 5), totalCount: pool.length };
  }

  // search — 현재 turn filter 그대로 검색 + 거리순 상위 3개 (ADR-024 F5b).
  // 음성 안내는 짧게 — 상위 3곳만으로 충분 ("세 곳 있어요. A, B, C ...").
  if (intent.intent === "search") {
    const filter = intent.filter ?? null;
    const pool = filterAndSort(facilities, filter, origin);
    return { matched: pool.slice(0, 3), totalCount: pool.length };
  }

  return { matched: [], totalCount: 0 };
}

/**
 * 매칭된 시설들을 2차 호출 context에 들어갈 텍스트로 변환.
 * 결측 필드는 명시적으로 "(정보 없음)"으로 표시 — 모델이 자연 안내 생성하도록.
 */
export function summarizeFacilitiesForPrompt(matched: Facility[]): string {
  if (matched.length === 0) return "(매칭된 시설 없음)";

  return matched
    .map((f) => {
      const lines = [
        `- ${f.name}`,
        `  카테고리: ${f.category}`,
        `  구: ${f.district}`,
        `  주소: ${f.address || "(정보 없음)"}`,
        `  전화: ${f.phone || "(정보 없음)"}`,
        `  영업시간: ${f.hours || "(정보 없음)"}`,
      ];
      return lines.join("\n");
    })
    .join("\n\n");
}
