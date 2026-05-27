/**
 * /api/voice — Kanana-O API 프록시.
 *
 * 책임:
 *  1. 환경변수 KANANA_O_API_KEY 검사 (없으면 503 — 클라이언트에 명확히 에러 전달)
 *  2. 클라이언트 컨텍스트 + history + 현재 턴 오디오로 messages 빌드
 *  3. Kanana-O /chat/completions (SSE 스트림) 호출
 *  4. SSE → NDJSON 변환해 클라이언트로 흘림
 *      - delta.content 누적 → meta(IntentJSON)
 *      - delta.audio.data → audio_chunk 청크 그대로 통과
 *
 * 보안: API 키는 절대 클라이언트로 나가지 않음. 응답 본문에도 포함 X.
 * 참조: prompt/02-api-contract.md, prompt/04-decisions-log ADR-001
 */
import type { NextRequest } from "next/server";
import {
  buildMessages,
  buildMessagesFromText,
  buildResponseMessages,
  type ClientContext,
  type HistoryTurn,
} from "@/lib/kanana-prompt";
import { isValidIntent, type IntentJSON } from "@/lib/intent";
import {
  needs2ndPass,
  needsFacilityContext,
  matchFacilitiesForIntent,
  summarizeFacilitiesForPrompt,
} from "@/lib/facility-context";
import facilitiesData from "@data/facilities.json";
import type { Facility } from "@/lib/types";

const ALL_FACILITIES = facilitiesData as Facility[];

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface VoiceRequestBody {
  /** 음성 모드 — base64 인코딩된 WAV. text 와 둘 중 하나만 채움 */
  audio_wav_b64?: string;
  /** 텍스트 모드 (ADR-012, Phase A) — 음성 인식 변수 제거하고 의도 분류만 단독 테스트 */
  text?: string;
  history?: HistoryTurn[];
  client_context: ClientContext;
  audio_mode: "pcm" | "browser";
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.KANANA_O_API_KEY;
  const baseUrl = process.env.KANANA_O_BASE_URL;
  const voice = process.env.KANANA_O_VOICE || "preset_spk_1";

  if (!apiKey || !baseUrl) {
    return Response.json(
      {
        type: "error",
        code: "no_key",
        message:
          "API 키가 설정되지 않았습니다. .env.local에 KANANA_O_API_KEY를 등록하고 dev 서버를 재시작하세요.",
      },
      { status: 503 },
    );
  }

  let body: VoiceRequestBody;
  try {
    body = (await req.json()) as VoiceRequestBody;
  } catch {
    return Response.json(
      { type: "error", code: "bad_request", message: "본문 파싱 실패" },
      { status: 400 },
    );
  }

  // ADR-018 진단 로그: 1차 요청 요약 (API 키/audio base64 본문 제외, 도메인 데이터만)
  console.log("[voice] 1st-pass request:", {
    hasAudio: typeof body.audio_wav_b64 === "string" && body.audio_wav_b64.length > 0,
    hasText: typeof body.text === "string" && body.text.trim().length > 0,
    text_preview: body.text?.slice(0, 100) ?? null,
    audio_size_bytes: body.audio_wav_b64?.length ?? 0,
    history_turns: body.history?.length ?? 0,
    current_district: body.client_context.current_district,
    now_hhmm: body.client_context.now_hhmm,
    audio_mode: body.audio_mode,
  });

  // ADR-012: audio_wav_b64 또는 text 중 하나 필수
  const hasAudio = typeof body.audio_wav_b64 === "string" && body.audio_wav_b64.length > 0;
  const hasText = typeof body.text === "string" && body.text.trim().length > 0;
  if (!hasAudio && !hasText) {
    return Response.json(
      {
        type: "error",
        code: "no_input",
        message: "audio_wav_b64 또는 text 중 하나는 필수입니다",
      },
      { status: 400 },
    );
  }

  // Kanana-O 요청 본문 — 모드별 messages 빌더 선택
  const messages = hasAudio
    ? buildMessages({
        ctx: body.client_context,
        history: body.history ?? [],
        audioWavB64: body.audio_wav_b64!,
      })
    : buildMessagesFromText({
        ctx: body.client_context,
        history: body.history ?? [],
        text: body.text!.trim(),
      });

  // ADR-024 확정: 1차 호출은 항상 text only + response_format json_object.
  //  - 1차 호출에 modalities audio 추가 시 모델이 응답 텍스트(JSON 전체)를 발음 (D2-1 검증)
  //  - 그래서 audio는 2차 호출에서만 활성화. 1차는 의도 분류 전용으로 격리.
  const kananaBody: Record<string, unknown> = {
    model: "kanana-o",
    messages,
    response_format: { type: "json_object" },
    modalities: ["text"],
    stream: true,
    extra_body: { latency_first: false },
    latency_first: false,
    temperature: 0.5,
  };

  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(kananaBody),
    });
  } catch (e: any) {
    return Response.json(
      {
        type: "error",
        code: "network",
        message: e?.message ?? "Kanana-O 호출 실패",
      },
      { status: 502 },
    );
  }

  if (!upstream.ok || !upstream.body) {
    const errText = await upstream.text().catch(() => "");
    // ADR-024 진단: PCM 모드 502 원인 추적용 — upstream status·errText 본문 그대로 로그
    console.error("[voice] upstream NOT OK:", {
      status: upstream.status,
      audio_mode: body.audio_mode,
      hasResponseFormat: "response_format" in kananaBody,
      hasModalitiesAudio:
        Array.isArray(kananaBody.modalities) &&
        (kananaBody.modalities as string[]).includes("audio"),
      audioParam: kananaBody.audio ?? null,
      errText_first_500: errText.slice(0, 500),
    });
    const code =
      upstream.status === 401
        ? "unauthorized"
        : upstream.status === 429
          ? "quota"
          : upstream.status >= 500
            ? "upstream_5xx"
            : "upstream_4xx";
    return Response.json(
      {
        type: "error",
        code,
        message: errText.slice(0, 300) || `upstream ${upstream.status}`,
      },
      { status: 502 },
    );
  }

  // SSE → NDJSON 변환 스트림
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enc = new TextEncoder();
      const dec = new TextDecoder();
      const reader = upstream.body!.getReader();

      let sseBuffer = "";
      let jsonAccum = "";
      let metaEmitted = false;
      // ADR-017: 1차 parsed intent를 외부 scope에 보관 (2차 호출에서 사용)
      let metaIntent: IntentJSON | null = null;

      // ── SSE 진단 수집 ──────────────────────────────────────────────
      const diag = {
        totalBytes: 0,          // upstream에서 받은 총 바이트
        totalRawLines: 0,       // 모든 non-empty 라인 수
        dataLineCount: 0,       // "data:" 로 시작하는 라인 수
        gotDone: false,         // "data: [DONE]" 수신 여부
        sampleLines: [] as string[], // 처음 20줄 (각 최대 300자)
        choiceKeysSample: [] as string[], // content 없는 choice의 keys (처음 3개)
        jsonParseError: "",     // jsonAccum이 있는데 parse 실패 시 에러 메시지
      };
      const MAX_SAMPLE = 20;
      const MAX_SAMPLE_BYTES = 4096;
      let sampleBytes = 0;

      const recordLine = (raw: string) => {
        diag.totalRawLines++;
        const trimmed = raw.trim();
        if (!trimmed) return;
        if (sampleLines_full()) return;
        const entry = trimmed.slice(0, 300);
        diag.sampleLines.push(entry);
        sampleBytes += entry.length;
      };
      const sampleLines_full = () =>
        diag.sampleLines.length >= MAX_SAMPLE || sampleBytes >= MAX_SAMPLE_BYTES;
      // ────────────────────────────────────────────────────────────────

      const emit = (obj: object) => {
        controller.enqueue(enc.encode(JSON.stringify(obj) + "\n"));
      };

      const tryEmitMeta = () => {
        if (metaEmitted || !jsonAccum.trim()) return;
        let toParse = jsonAccum.trim();
        // 1차 정제: 마크다운 코드블록 제거 (```json ... ``` 패턴)
        const mdMatch = toParse.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
        if (mdMatch) toParse = mdMatch[1].trim();
        // 2차 정제 (ADR-015 — 외부 검증 사례 safeParseJson 패턴):
        // 모델이 JSON 앞에 "다음은 결과입니다:" 또는 뒤에 추가 텍스트를 붙이는 경우 대비.
        // 첫 `{` ~ 마지막 `}` 까지 잘라서 추출.
        const braceStart = toParse.indexOf("{");
        const braceEnd = toParse.lastIndexOf("}");
        if (braceStart >= 0 && braceEnd > braceStart) {
          toParse = toParse.slice(braceStart, braceEnd + 1);
        }
        try {
          const parsed = JSON.parse(toParse);
          if (isValidIntent(parsed)) {
            emit({ type: "meta", data: parsed });
            metaEmitted = true;
            metaIntent = parsed as IntentJSON; // ADR-017: 2차 호출용 보관
            // ADR-018 진단 로그: 1차 응답 parsed
            console.log("[voice] 1st-pass parsed intent:", {
              transcript: parsed.transcript,
              intent: parsed.intent,
              filter_district: parsed.filter?.district ?? null,
              filter_category: parsed.filter?.category ?? null,
              context_ref: parsed.context_ref ?? null,
              detail_field: parsed.detail_field ?? null,
              confirmed: parsed.confirmed ?? null,
              confidence: parsed.confidence ?? null,
              speak: parsed.speak,
            });
          } else {
            emit({ type: "error", code: "bad_intent_shape", message: "모델 응답이 스키마와 다름" });
            metaEmitted = true;
            // ADR-018: 스키마 어긋난 raw 응답도 로그
            console.warn("[voice] 1st-pass bad_intent_shape:", {
              parsed_keys: Object.keys(parsed ?? {}),
              raw_first_300: toParse.slice(0, 300),
            });
          }
        } catch (e: any) {
          diag.jsonParseError = e?.message ?? "JSON.parse 실패";
          // ADR-018: JSON parse 실패 시 raw 응답도 로그
          console.warn("[voice] 1st-pass JSON.parse failed:", {
            error: e?.message,
            raw_first_300: toParse.slice(0, 300),
          });
        }
      };

      // Kanana-O는 OpenAI 표준(증분)이 아니라 매 청크마다 누적된 전체 텍스트를 보낸다.
      // 감지: 새 content가 기존 jsonAccum 으로 시작하면 cumulative → 교체.
      // 아니면 incremental → append (이전 OpenAI 호환 코드 보존).
      const appendContent = (chunk: string) => {
        if (jsonAccum && chunk.startsWith(jsonAccum)) {
          jsonAccum = chunk;          // cumulative 모드
        } else if (chunk.startsWith(jsonAccum.slice(0, Math.min(20, jsonAccum.length))) && chunk.length > jsonAccum.length) {
          jsonAccum = chunk;          // 부분 일치 cumulative (안전망)
        } else {
          jsonAccum += chunk;         // incremental
        }
      };

      const accumulateContent = (choice: any) => {
        const delta = choice.delta ?? {};
        if (typeof delta.content === "string") {
          appendContent(delta.content);
        } else if (typeof choice.message?.content === "string") {
          appendContent(choice.message.content);
        } else {
          // content가 없는 choice — keys를 최대 3개까지 기록
          if (diag.choiceKeysSample.length < 3) {
            const ck = Object.keys(choice).join(",");
            const dk = Object.keys(delta).join(",");
            diag.choiceKeysSample.push(`choice[${ck}] delta[${dk}]`);
          }
        }
        const audioB64 = delta?.audio?.data ?? delta?.audio?.audio ?? null;
        if (typeof audioB64 === "string" && audioB64.length > 0) {
          emit({ type: "audio_chunk", b64: audioB64 });
        }
      };

      const processRawEvent = (rawEvent: string) => {
        for (const line of rawEvent.split("\n")) {
          recordLine(line);
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          diag.dataLineCount++;
          const payload = trimmed.slice(5).trim();
          if (!payload) continue;
          if (payload === "[DONE]") { diag.gotDone = true; continue; }
          let event: any;
          try { event = JSON.parse(payload); } catch { continue; }
          const choice = event?.choices?.[0];
          if (!choice) continue;
          accumulateContent(choice);
          if (choice.finish_reason) tryEmitMeta();
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          diag.totalBytes += value.byteLength;
          sseBuffer += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
          let sep;
          while ((sep = sseBuffer.indexOf("\n\n")) !== -1) {
            const rawEvent = sseBuffer.slice(0, sep);
            sseBuffer = sseBuffer.slice(sep + 2);
            processRawEvent(rawEvent);
          }
        }

        if (sseBuffer.trim()) processRawEvent(sseBuffer);

        tryEmitMeta();

        if (!metaEmitted) {
          emit({
            type: "error",
            code: "no_meta",
            message: "응답에 의도 JSON이 없습니다",
            // ── 진단 정보 (클라이언트 VoiceDiagPanel에 rawBody로 표시) ──
            diag: {
              upstreamStatus: upstream.status,
              totalBytes: diag.totalBytes,
              totalRawLines: diag.totalRawLines,
              dataLineCount: diag.dataLineCount,
              gotDone: diag.gotDone,
              jsonAccumLength: jsonAccum.length,
              jsonAccumPreview: jsonAccum.slice(0, 500) || "(비어있음)",
              jsonParseError: diag.jsonParseError || null,
              choiceKeysSample: diag.choiceKeysSample,
              sampleLines: diag.sampleLines,
            },
          });
        }

        // ADR-018 진단 로그: 2-pass 분기 결정
        if (metaIntent !== null) {
          console.log("[voice] 2nd-pass decision:", {
            intent: (metaIntent as IntentJSON).intent,
            needs_2nd: needs2ndPass((metaIntent as IntentJSON).intent),
          });
        } else {
          console.log("[voice] 2nd-pass decision: skipped (no metaIntent)");
        }

        // ADR-024: 모든 발화 2-pass + audio output 활성화.
        //  - 1차 = intent JSON 분류 (text only, 위에서 처리)
        //  - 2차 = 자연 speak + audio chunk (PCM 모드일 때 modalities text+audio)
        //  - search: 시설 컨텍스트 없이 1차 speak를 그대로 발음시킴
        //  - detail/action_*/more: 시설 컨텍스트 주입 + 자연 응답 생성 + audio
        if (metaIntent !== null && needs2ndPass((metaIntent as IntentJSON).intent)) {
          const second = metaIntent as IntentJSON;
          try {
            let facilitiesSummary = "";
            if (needsFacilityContext(second.intent)) {
              const origin =
                typeof body.client_context.user_lat === "number" &&
                typeof body.client_context.user_lng === "number"
                  ? { lat: body.client_context.user_lat, lng: body.client_context.user_lng }
                  : null;
              const { matched, totalCount } = matchFacilitiesForIntent(
                second,
                ALL_FACILITIES,
                origin,
                body.history,
              );
              console.log("[voice] 2nd-pass matched facilities:", {
                intent: second.intent,
                context_ref: second.context_ref,
                total_count: totalCount,
                matched_names: matched.map((m) => m.name),
              });
              if (matched.length === 0) {
                // 시설 컨텍스트가 필요한데 매칭 0 — 2차 호출 skip, 1차 speak 사용
                console.warn("[voice] 2nd-pass skipped: no facility matched");
                emit({ type: "done" });
                return;
              }
              facilitiesSummary = summarizeFacilitiesForPrompt(matched);
            }

            const responseMessages = buildResponseMessages({
              ctx: body.client_context,
              intent: {
                transcript: second.transcript,
                intent: second.intent,
                context_ref: second.context_ref,
                detail_field: second.detail_field,
                confirmed: second.confirmed,
                filter: second.filter,
              },
              facilitiesSummary,
              prevSpeak: second.speak ?? "",
            });

            const respBody: Record<string, unknown> = {
              model: "kanana-o",
              messages: responseMessages,
              stream: true,
              extra_body: { latency_first: false },
              latency_first: false,
              temperature: 0.5,
            };
            // PCM 모드면 modalities text+audio. browser 모드면 text only (OS TTS fallback).
            if (body.audio_mode === "pcm") {
              respBody.modalities = ["text", "audio"];
              respBody.audio = { voice };
            } else {
              respBody.modalities = ["text"];
            }

            const respUpstream = await fetch(`${baseUrl}/chat/completions`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
              },
              body: JSON.stringify(respBody),
            });
            if (!respUpstream.ok || !respUpstream.body) {
              const errText = await respUpstream.text().catch(() => "");
              console.error("[voice] 2nd-pass upstream NOT OK:", {
                status: respUpstream.status,
                audio_mode: body.audio_mode,
                errText_first_500: errText.slice(0, 500),
              });
              // 2차 실패 — 1차 speak로 fallback (response_meta emit 생략)
            } else {
              // 2차 SSE 파싱 — 1차와 동일 패턴 + audio_chunk passthrough
              const reader2 = respUpstream.body.getReader();
              let sseBuf2 = "";
              let speakAccum = "";
              // ADR-024 F5c 진단: audio chunk 도착 패턴 추적
              let audioChunkCount = 0;
              let audioBytesTotal = 0;
              let firstAudioAt = 0;
              let lastAudioAt = 0;
              const t0 = Date.now();
              while (true) {
                const r = await reader2.read();
                if (r.done) break;
                sseBuf2 += dec
                  .decode(r.value, { stream: true })
                  .replace(/\r\n/g, "\n")
                  .replace(/\r/g, "\n");
                let sep2;
                while ((sep2 = sseBuf2.indexOf("\n\n")) !== -1) {
                  const rawEvent = sseBuf2.slice(0, sep2);
                  sseBuf2 = sseBuf2.slice(sep2 + 2);
                  for (const line of rawEvent.split("\n")) {
                    const trimmed = line.trim();
                    if (!trimmed.startsWith("data:")) continue;
                    const payload = trimmed.slice(5).trim();
                    if (!payload || payload === "[DONE]") continue;
                    let ev: any;
                    try {
                      ev = JSON.parse(payload);
                    } catch {
                      continue;
                    }
                    const ch = ev?.choices?.[0];
                    if (!ch) continue;
                    const dContent =
                      typeof ch.delta?.content === "string"
                        ? ch.delta.content
                        : typeof ch.message?.content === "string"
                          ? ch.message.content
                          : null;
                    if (dContent !== null) {
                      // cumulative vs incremental 감지 (1차와 동일)
                      if (speakAccum && dContent.startsWith(speakAccum)) {
                        speakAccum = dContent;
                      } else if (
                        speakAccum &&
                        dContent.startsWith(
                          speakAccum.slice(0, Math.min(20, speakAccum.length)),
                        ) &&
                        dContent.length > speakAccum.length
                      ) {
                        speakAccum = dContent;
                      } else {
                        speakAccum += dContent;
                      }
                    }
                    const audioB64 =
                      ch.delta?.audio?.data ?? ch.delta?.audio?.audio ?? null;
                    if (typeof audioB64 === "string" && audioB64.length > 0) {
                      audioChunkCount++;
                      audioBytesTotal += audioB64.length;
                      const dt = Date.now() - t0;
                      if (firstAudioAt === 0) firstAudioAt = dt;
                      lastAudioAt = dt;
                      emit({ type: "audio_chunk", b64: audioB64 });
                    }
                  }
                }
              }
              const finalSpeak = speakAccum.trim();
              // PCM 추정 길이: 24kHz mono 16-bit → 1초 = 48000 bytes
              // base64는 raw bytes 대비 4/3배 → b64_bytes / 48000 * 3/4 ≈ 실제 초
              const estPcmBytes = Math.floor((audioBytesTotal * 3) / 4);
              const estDurationSec = (estPcmBytes / 48000).toFixed(2);
              console.log("[voice] 2nd-pass speak (audio mode " + body.audio_mode + "):", {
                speak_first_200: finalSpeak.slice(0, 200),
                speak_length: finalSpeak.length,
                audio_chunk_count: audioChunkCount,
                audio_b64_bytes_total: audioBytesTotal,
                est_pcm_bytes: estPcmBytes,
                est_duration_sec: estDurationSec,
                first_audio_ms: firstAudioAt,
                last_audio_ms: lastAudioAt,
              });
              if (finalSpeak) {
                emit({ type: "response_meta", data: { speak: finalSpeak } });
              }
            }
          } catch (e: any) {
            // 2차 실패는 치명적 X — 1차 speak로 fallback
            console.warn("[voice] 2nd-pass failed:", e?.message ?? e);
          }
        }

        emit({ type: "done" });
      } catch (err: any) {
        emit({ type: "error", code: "stream_failed", message: err?.message ?? "스트림 실패" });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      // 일부 프록시가 스트림 버퍼링하지 않게
      "X-Accel-Buffering": "no",
    },
  });
}

// 디버그 — 키 등록 여부만 확인 (값 절대 노출 X)
export function GET() {
  const hasKey = !!process.env.KANANA_O_API_KEY;
  const hasUrl = !!process.env.KANANA_O_BASE_URL;
  return Response.json({
    status: hasKey && hasUrl ? "ready" : "no_key",
    has_key: hasKey,
    has_base_url: hasUrl,
    audio_voice: process.env.KANANA_O_VOICE || "preset_spk_1",
  });
}
