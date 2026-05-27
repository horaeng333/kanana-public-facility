"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import facilitiesData from "@data/facilities.json";
import geoData from "@data/seoul_municipalities_geo_simple.json";
import type { FeatureCollection } from "geojson";
import { CATEGORIES, type Category, type Facility } from "@/lib/types";
import { useGeolocation } from "@/hooks/useGeolocation";
import { haversineMeters } from "@/lib/distance";
import { kakaoMapDirectionsUrl } from "@/lib/kakao";
import CategoryFilter from "@/components/CategoryFilter";
import FacilityList from "@/components/FacilityList";
import MapWrapper from "@/components/MapWrapper";
import VoiceButton from "@/components/VoiceButton";
import VoiceDiagPanel from "@/components/VoiceDiagPanel";
import { useVoiceSession } from "@/hooks/useVoiceSession";
import { speak as speakTTS, getAudioMode, stripToneTags } from "@/lib/tts";

const ALL_FACILITIES = facilitiesData as Facility[];
const DISTRICTS: string[] = (geoData as unknown as FeatureCollection).features
  .map((f) => f.properties?.name as string)
  .filter(Boolean)
  .sort((a, b) => a.localeCompare(b, "ko"));

export default function Page() {
  const [selectedDistrict, setSelectedDistrict] = useState<string | null>(null);
  const [activeCategories, setActiveCategories] = useState<Set<Category>>(
    () => new Set(CATEGORIES),
  );
  const [nearbyMode, setNearbyMode] = useState(true);

  const geo = useGeolocation();
  const origin = geo.position;

  // 음성 세션이 가리키는 "마지막 시설" — Phase 2 멀티턴 컨텍스트
  const [lastFacility, setLastFacility] = useState<string | null>(null);

  // 현재 위치 → 구 추론 (단순화: 가장 가까운 시설의 district 사용)
  const currentDistrict = useMemo(() => {
    if (!origin) return null;
    let nearest: Facility | null = null;
    let minDist = Infinity;
    for (const f of ALL_FACILITIES) {
      const d = haversineMeters(origin.lat, origin.lng, f.lat, f.lng);
      if (d < minDist) { minDist = d; nearest = f; }
    }
    return nearest?.district ?? null;
  }, [origin]);

  // 음성 세션 — IntentJSON을 받아 위 setter들에 적용
  const originRef = useRef(origin);
  originRef.current = origin;
  const districtRef = useRef(currentDistrict);
  districtRef.current = currentDistrict;

  // 액션 핸들러 — Feature 4 (KANANA_CONTEXT.md §4 / prompt/03 Phase 3)
  const findFacilityByName = useCallback((name: string) => {
    // 정확 매치 → 부분 매치 순
    return (
      ALL_FACILITIES.find((f) => f.name === name) ??
      ALL_FACILITIES.find((f) => f.name.includes(name))
    );
  }, []);

  const handleDirections = useCallback(
    (facilityName: string) => {
      const f = findFacilityByName(facilityName);
      if (!f) return;
      const url = kakaoMapDirectionsUrl(f, originRef.current ?? null);
      window.open(url, "_blank", "noopener,noreferrer");
    },
    [findFacilityByName],
  );

  const handleCall = useCallback(
    (facilityName: string) => {
      const f = findFacilityByName(facilityName);
      if (!f) return;
      // ADR-017: phone 결측 시 페르소나 톤 fallback 안내 (봄이 엄마 반말 톤, v0.9.2)
      if (!f.phone) {
        void speakTTS(
          `${f.name} 전화번호 정보가 없네. 방문 시 확인해봐.`,
          getAudioMode(),
        );
        return;
      }
      // tel: 스킴은 모바일에서만 의미 있음 — 데스크탑은 무시되지만 안전
      const tel = "tel:" + f.phone.replace(/[^0-9+]/g, "");
      window.location.href = tel;
    },
    [findFacilityByName],
  );

  const voice = useVoiceSession({
    setSelectedDistrict,
    setActiveCategories,
    setNearbyMode,
    setLastFacility,
    lastFacility, // ADR-024 F7: action_directions 지시어 fallback용
    onDirections: handleDirections,
    onCall: handleCall,
    onStop: () => {/* 종료 인사는 speak로 처리됨 */},
    getClientContext: () => ({
      current_district: districtRef.current,
      user_lat: originRef.current?.lat ?? null,
      user_lng: originRef.current?.lng ?? null,
    }),
  });

  const handleVoiceTap = useCallback(() => { void voice.tap(); }, [voice]);

  const toggleCategory = (c: Category) => {
    setActiveCategories((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  };

  const categoryFiltered = useMemo(
    () => ALL_FACILITIES.filter((f) => activeCategories.has(f.category)),
    [activeCategories],
  );

  const showNearby = nearbyMode && origin && !selectedDistrict;

  const listItems = useMemo(() => {
    if (showNearby) {
      return categoryFiltered
        .map((f) => ({
          ...f,
          _distance: haversineMeters(origin!.lat, origin!.lng, f.lat, f.lng),
        }))
        .sort((a, b) => a._distance - b._distance)
        .slice(0, 30);
    }
    if (selectedDistrict) {
      // ADR-017: selectedDistrict 모드도 GPS 있으면 거리순 정렬 (이전엔 정렬 누락이라
      // 모델 speak "가까운 순"과 화면 표시 순서가 불일치했음)
      return categoryFiltered
        .filter((f) => f.district === selectedDistrict)
        .map((f) => ({
          ...f,
          _distance: origin
            ? haversineMeters(origin.lat, origin.lng, f.lat, f.lng)
            : null,
        }))
        .sort((a, b) => (a._distance ?? Infinity) - (b._distance ?? Infinity));
    }
    return categoryFiltered.slice(0, 50).map((f) => ({ ...f, _distance: null }));
  }, [showNearby, selectedDistrict, categoryFiltered, origin]);

  const flyTo: [number, number] | null = useMemo(() => {
    if (selectedDistrict) {
      const sample = ALL_FACILITIES.find((f) => f.district === selectedDistrict);
      if (sample) return [sample.lat, sample.lng];
    }
    if (showNearby && origin) return [origin.lat, origin.lng];
    return null;
  }, [selectedDistrict, showNearby, origin]);

  const title = showNearby
    ? "내 주변 시설"
    : selectedDistrict
      ? `${selectedDistrict} 시설`
      : "전체 시설";

  const subtitle = showNearby
    ? "거리순으로 가까운 30곳"
    : selectedDistrict
      ? "구를 다시 누르면 선택 해제"
      : "지도에서 구를 선택하거나 위치를 허용해 주세요";

  // 컨텍스트별 친절한 빈 결과 안내 (페르소나 톤)
  const emptyMessage = useMemo(() => {
    const activeCategoryNames = Array.from(activeCategories);
    const categoryLabel =
      activeCategoryNames.length === CATEGORIES.length
        ? "선택하신 시설"
        : activeCategoryNames.join("·");
    if (selectedDistrict) {
      return `${selectedDistrict}엔 ${categoryLabel}이(가) 없어요.\n다른 구나 카테고리를 살펴보시겠어요?`;
    }
    if (showNearby) {
      return `근처에 ${categoryLabel}이(가) 없어요.\n범위를 넓히거나 구를 직접 골라보세요.`;
    }
    return `조건에 맞는 시설이 없어요.`;
  }, [selectedDistrict, showNearby, activeCategories]);

  // 모바일 목록 모달 토글
  const [mobileListOpen, setMobileListOpen] = useState(false);

  return (
    <div className="flex h-screen flex-col">
      <header className="border-b bg-white px-4 py-3 shadow-sm z-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              우리 동네 공공시설 찾기
            </h1>
            <p className="text-xs text-slate-500">
              서울 25개 구 · 공공도서관 · 야경명소 · 장난감도서관 (총{" "}
              {ALL_FACILITIES.length}곳)
            </p>
          </div>
          <div className="flex items-center gap-3">
            <CategoryFilter
              active={activeCategories}
              onToggle={toggleCategory}
            />
            <div className="hidden md:block h-6 w-px bg-slate-200" />
            <label className="flex items-center gap-1.5 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={nearbyMode}
                onChange={(e) => setNearbyMode(e.target.checked)}
                className="accent-blue-600"
              />
              내 주변 모드
            </label>
            <select
              value={selectedDistrict ?? ""}
              onChange={(e) =>
                setSelectedDistrict(e.target.value === "" ? null : e.target.value)
              }
              className="text-sm border rounded px-2 py-1 bg-white"
            >
              <option value="">구 선택…</option>
              {DISTRICTS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        </div>
        {geo.loading && (
          <p className="text-xs text-slate-400 mt-1">위치 정보 요청 중…</p>
        )}
        {geo.error && (
          <p className="text-xs text-amber-600 mt-1">
            위치 정보를 가져올 수 없어요 — 구 선택 모드로 이용해 주세요.
          </p>
        )}
      </header>

      <main className="flex flex-1 overflow-hidden">
        <section className="flex-1 relative">
          <MapWrapper
            facilities={categoryFiltered}
            selectedDistrict={selectedDistrict}
            onSelectDistrict={setSelectedDistrict}
            userPosition={origin}
            flyTo={flyTo}
          />
        </section>
        <aside className="w-[360px] max-w-[40vw] border-l bg-white hidden md:block">
          <FacilityList
            facilities={listItems}
            origin={origin}
            title={title}
            subtitle={subtitle}
            emptyMessage={emptyMessage}
          />
        </aside>

        {/* 모바일 전용: 목록 보기 버튼 + 풀스크린 모달 — 마이크 버튼 옆(텍스트 모드 자리)으로 이동 (구 선택 가림 해결) */}
        <button
          onClick={() => setMobileListOpen(true)}
          className="md:hidden fixed bottom-6 right-28 z-[998] px-3 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium shadow"
          aria-label="시설 목록 보기"
        >
          📋 목록 보기
        </button>

        {mobileListOpen && (
          <div className="md:hidden fixed inset-0 z-[1100] bg-white flex flex-col">
            <div className="flex items-center justify-between border-b px-4 py-3 shadow-sm">
              <h2 className="text-base font-semibold">{title}</h2>
              <button
                onClick={() => setMobileListOpen(false)}
                className="text-2xl text-slate-500 hover:text-slate-900 px-2"
                aria-label="목록 닫기"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-hidden">
              <FacilityList
                facilities={listItems}
                origin={origin}
                title={title}
                subtitle={subtitle}
                emptyMessage={emptyMessage}
              />
            </div>
          </div>
        )}
      </main>

      {/* Kanana-O 음성 인터페이스 — Feature 1: 데모 라우트 연결 (실제 마이크 녹음 동작) */}
      <VoiceButton
        state={voice.state}
        onClick={handleVoiceTap}
        demo={false}
      />

      {/* ADR-017+: 디버그용 텍스트 입력 모드 — 음성 ASR 변수 제거하고 의도+카드+TTS 흐름 검증 */}
      <DebugTextInput onSubmit={(t) => void voice.submitText(t)} disabled={voice.state === "processing"} />

      {/* ADR-021 옵션 B: TTS 진단 패널 — SpeechSynthesis 상태 + 테스트 버튼 (API 0회) */}
      <TtsDebugPanel />

      {/* 디버그: 마지막 받아쓴 발화 표시 (개발 중 화면 좌하단) */}
      {voice.lastIntent && (
        <div className="fixed bottom-6 left-6 z-[999] max-w-xs px-3 py-2 rounded-lg bg-white/95 backdrop-blur shadow border text-xs text-slate-600">
          <div className="font-medium text-slate-900">
            🎙 {voice.lastIntent.transcript}
          </div>
          <div className="mt-1 text-slate-500">
            intent: <code>{voice.lastIntent.intent}</code>
            {voice.lastIntent.filter && (
              <> · {voice.lastIntent.filter.district || "(현재위치)"} ·{" "}
              {(voice.lastIntent.filter.category ?? []).join(", ") || "전체"}</>
            )}
          </div>
          {voice.lastIntent.speak && (
            <div className="mt-1 text-slate-600 italic">
              🔊 {stripToneTags(voice.lastIntent.speak)}
            </div>
          )}
        </div>
      )}
      {voice.diagError && (
        <VoiceDiagPanel
          diagError={voice.diagError}
          onDismiss={voice.reset}
        />
      )}
      {lastFacility && null /* Phase 2 컨텍스트 보존용 (현재 미사용) */}
    </div>
  );
}

/**
 * 디버그용 텍스트 입력 (ADR-017+).
 * 음성 버튼 좌측에 작은 입력창. 한도 절약 + 음성 ASR 변수 제거 검증용.
 */
function DebugTextInput({
  onSubmit,
  disabled,
}: {
  onSubmit: (text: string) => void;
  disabled: boolean;
}) {
  const [text, setText] = useState("");
  const [expanded, setExpanded] = useState(false);

  const submit = () => {
    if (!text.trim() || disabled) return;
    onSubmit(text.trim());
    setText("");
  };

  if (!expanded) {
    return (
      <button
        onClick={() => setExpanded(true)}
        className="fixed bottom-6 right-56 z-[998] px-3 py-2 rounded-lg bg-slate-800/90 text-white text-xs hover:bg-slate-900 shadow"
        title="텍스트로 검색 (디버그)"
      >
        텍스트 모드
      </button>
    );
  }

  return (
    <div className="fixed bottom-6 right-56 z-[998] flex items-center gap-2 px-3 py-2 rounded-lg bg-white/95 backdrop-blur shadow-lg border">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") setExpanded(false);
        }}
        placeholder="강남구 도서관 찾아줘"
        className="text-sm border rounded px-2 py-1 w-56"
        autoFocus
      />
      <button
        onClick={submit}
        disabled={disabled || !text.trim()}
        className="px-3 py-1 rounded bg-blue-600 text-white text-sm disabled:opacity-50"
      >
        실행
      </button>
      <button
        onClick={() => setExpanded(false)}
        className="text-slate-400 hover:text-slate-600 text-sm"
        title="닫기"
      >
        ✕
      </button>
    </div>
  );
}

/**
 * ADR-021 옵션 B: TTS 진단 패널.
 *
 * 모바일(iOS Safari / Android 삼성 인터넷)에서 음성 응답이 안 들리는 원인 진단용.
 * SpeechSynthesis API 상태 + 한국어 voices 유무 + 테스트 버튼 (API 호출 0회).
 *
 * 검증 절차: 패널 펼침 → "🔊 테스트" 버튼 클릭 → 음성 들리는지 + 화면에 onstart/onend/onerror 표시.
 *  - 들림 + onend → SpeechSynthesis 정상. 진짜 음성 흐름의 비동기 컨텍스트 문제 가능성
 *  - 안 들림 + onerror → 에러 코드로 원인 진단
 *  - 안 들림 + onend 도달 → 시스템 음량/무음 모드 의심
 *  - 안 들림 + onstart 미도달 → 자동 재생 차단
 *  - ko voice 0개 → 한국어 voice 미설치 → 다른 lang 시도 필요
 */
function TtsDebugPanel() {
  const [open, setOpen] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [lastEvent, setLastEvent] = useState<string>("(아직 테스트 안 함)");
  const [testText, setTestText] = useState("강남구 공공도서관 찾아드릴게요");
  const [supported, setSupported] = useState<boolean | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ok = "speechSynthesis" in window;
    setSupported(ok);
    if (!ok) return;
    const update = () => setVoices(Array.from(window.speechSynthesis.getVoices()));
    update();
    window.speechSynthesis.onvoiceschanged = update;
    return () => {
      try {
        window.speechSynthesis.onvoiceschanged = null;
      } catch {}
    };
  }, []);

  const runTest = () => {
    if (typeof window === "undefined" || !window.speechSynthesis) {
      setLastEvent("❌ window.speechSynthesis 자체가 없음");
      return;
    }
    try {
      const u = new SpeechSynthesisUtterance(testText);
      u.lang = "ko-KR";
      u.rate = 1.0;
      u.pitch = 1.0;
      const t0 = Date.now();
      u.onstart = () => setLastEvent(`▶ onstart (+${Date.now() - t0}ms)`);
      u.onend = () => setLastEvent(`✅ onend (+${Date.now() - t0}ms) — 들렸나요?`);
      u.onerror = (e) => {
        // SpeechSynthesisErrorEvent — error 속성
        const code = (e as SpeechSynthesisErrorEvent).error || "unknown";
        setLastEvent(`❌ onerror: ${code} (+${Date.now() - t0}ms)`);
      };
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
      setLastEvent(`⏳ speak() 호출 직후 — 결과 대기...`);
    } catch (err: any) {
      setLastEvent(`❌ throw: ${err?.message ?? err}`);
    }
  };

  const koVoices = voices.filter((v) => v.lang.toLowerCase().startsWith("ko"));
  const ua =
    typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 60) : "";

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-6 left-6 z-[999] px-2 py-1 rounded bg-yellow-200 text-yellow-900 text-[10px] shadow"
        title="TTS 디버그"
      >
        🔧 TTS
      </button>
    );
  }

  return (
    <div className="fixed bottom-6 left-6 z-[1000] w-[320px] max-w-[calc(100vw-3rem)] rounded-lg bg-yellow-50 border border-yellow-300 shadow-lg text-xs p-3">
      <div className="flex items-center justify-between mb-2">
        <span className="font-medium text-yellow-900">🔧 TTS 진단 (API 0회)</span>
        <button
          onClick={() => setOpen(false)}
          className="text-yellow-700 hover:text-yellow-900 px-1"
        >
          ✕
        </button>
      </div>
      <div className="space-y-1 text-slate-700">
        <div>
          SpeechSynthesis: {supported == null ? "..." : supported ? "✅ 있음" : "❌ 없음"}
        </div>
        <div>
          Voices: <b>{voices.length}</b>개 · ko: <b>{koVoices.length}</b>개
        </div>
        <div className="break-all text-slate-500 text-[10px]">UA: {ua}…</div>
        <div className="mt-1 p-2 bg-white rounded border border-yellow-200 break-all">
          <div className="text-[10px] text-slate-500">최근 이벤트</div>
          <div className="font-mono">{lastEvent}</div>
        </div>
      </div>
      <div className="mt-2">
        <input
          value={testText}
          onChange={(e) => setTestText(e.target.value)}
          className="w-full text-xs border rounded px-2 py-1"
          placeholder="발화 텍스트"
        />
        <button
          onClick={runTest}
          className="mt-1 w-full px-2 py-1.5 rounded bg-yellow-500 hover:bg-yellow-600 text-white font-medium"
        >
          🔊 테스트 (API 0회)
        </button>
      </div>
      {koVoices.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[10px] text-slate-500">
            ko voices 펼치기
          </summary>
          <ul className="mt-1 max-h-32 overflow-y-auto text-[10px] text-slate-600">
            {koVoices.map((v) => (
              <li key={`${v.name}-${v.lang}`} className="truncate">
                {v.name} · {v.lang} {v.localService ? "(local)" : "(remote)"}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
