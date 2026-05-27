/**
 * Kanana-O 음성 인터페이스 — 클라이언트 상태 머신
 *
 * 전이도:
 *   idle ──tap──▶ listening ──silence/stop──▶ processing ──response──▶ speaking ──end──▶ idle
 *   error / unsupported 는 모든 상태에서 진입 가능, 사용자 액션으로 idle 복귀
 */
export type VoiceState =
  | "idle"          // 대기. 마이크 버튼 클릭 가능
  | "listening"     // 녹음 중. 침묵 감지 또는 사용자가 다시 누르면 종료
  | "processing"    // ASR + 의도 추출 + 필터 적용 진행 중
  | "speaking"      // TTS 재생 중
  | "error"         // API/권한/네트워크 오류 — 메시지 표시 후 idle 복귀 가능
  | "unsupported";  // MediaRecorder / Web Audio 미지원 환경

export interface VoiceStateInfo {
  state: VoiceState;
  message?: string;
}

/** 음성 API 호출 실패 시 화면에 표시할 구조화된 에러 정보 */
export interface DiagError {
  message: string;
  code?: string;
  httpStatus?: number;
  /** 서버 raw body / 스트림 첫 2000자 */
  rawBody?: string;
  /** 어느 단계에서 실패했는지 */
  phase?: "recording" | "http" | "stream" | "no_intent";
  ts: string; // ISO timestamp
}

export const VOICE_LABELS: Record<VoiceState, string> = {
  idle: "말로 찾기",
  listening: "듣고 있어요",
  processing: "찾아보는 중",
  speaking: "안내 중",
  error: "다시 시도",
  unsupported: "지원 안 됨",
};
