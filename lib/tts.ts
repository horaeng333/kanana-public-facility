/**
 * TTS 출력. 현재는 browser SpeechSynthesis 만 구현.
 * PCM 모드 (Kanana 음성 스트림 재생) 는 Phase 1 후반에 추가 — 04-decisions-log ADR-004.
 */

export type TtsMode = "browser" | "pcm";

export function getAudioMode(): TtsMode {
  if (typeof process === "undefined") return "browser";
  const env = process.env.NEXT_PUBLIC_AUDIO_OUTPUT_MODE;
  return env === "pcm" ? "pcm" : "browser";
}

/**
 * ADR-023 — 전화번호 한글 변환 (1차 안전망).
 * Kanana-O TTS가 "02-3153-0151" 같은 텍스트에서 0을 묵음 처리하는 경향(가설).
 * speak() 호출 직전에 표준 전화번호 패턴을 한글 숫자로 풀어 자연 발음 유도.
 * 모델 측 프롬프트 가이드(v0.8)와 이중 안전망.
 *
 * 변환 예: "02-3153-0151" → "공이, 삼일오삼, 공일오일"
 * 비전화 숫자(주소 번지·거리·시간)는 손대지 않음.
 */
const KOR_DIGITS = ["공", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"] as const;

/**
 * 톤 태그 (대괄호 안 내용) 제거 — Kanana audio가 아닌 OS TTS fallback 보호용.
 * ADR-024 F5d: 모델이 `[다정하게] 어머, ...` 같은 톤 태그 포함 응답 생성.
 * Kanana audio는 카카오 공식 패턴대로 대괄호 무시 + 연기 표현.
 * OS TTS는 "대괄호 다정하게 대괄호"처럼 글자 발음 위험 → 정규식 제거.
 */
export function stripToneTags(text: string): string {
  return text.replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * 전화번호 패턴을 한글 숫자로 변환 + OS TTS 환경 차이 완화.
 *
 * Kanana-O audio output 활성 시(ADR-024)에는 이 함수가 호출되지 않음
 * — DPO 학습이 `~`, 끝 부호 어조, 대괄호 연기를 정상 처리.
 * preprocessForTTS는 OS TTS fallback 전용.
 *
 * 안전망 처리:
 *  - 전화번호 0 묵음 대응 (ADR-023)
 *  - 톤 태그 `[...]` 제거 (ADR-024 F5d)
 *  - `~`(틸데) 제거 — PC Chrome Heami/Google이 "물결표"로 글자 그대로 발음하는 환경 보호
 *  - 잔여 다중 공백 정리
 */
export function preprocessForTTS(text: string): string {
  return stripToneTags(text)
    .replace(/(\d{2,4})-(\d{3,4})-(\d{4})/g, (_match, a, b, c) =>
      [a, b, c]
        .map((group: string) =>
          Array.from(group)
            .map((d) => KOR_DIGITS[Number(d)])
            .join(""),
        )
        .join(", "),
    )
    .replace(/~/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * SpeechSynthesis 로 한국어 발화.
 * 완료(또는 실패) 시 resolve. 항상 await 가능.
 */
export function speakBrowser(text: string): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      resolve();
      return;
    }
    try {
      const u = new SpeechSynthesisUtterance(preprocessForTTS(text));
      u.lang = "ko-KR";
      u.rate = 1.0;
      u.pitch = 1.0;
      u.onend = () => resolve();
      u.onerror = () => resolve();
      // 보장 차원에서 기존 큐 비우기 (barge-in)
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch {
      resolve();
    }
  });
}

export function cancelSpeak(): void {
  if (typeof window === "undefined") return;
  try {
    window.speechSynthesis?.cancel();
  } catch {}
}

/**
 * 통합 진입점. 향후 pcm 모드를 받아 분기.
 */
export async function speak(text: string, _mode: TtsMode = "browser") {
  // _mode 가 pcm 이어도 현재 단계에선 browser 폴백
  return speakBrowser(text);
}
