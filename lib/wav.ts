/**
 * Float32 PCM → 16-bit mono WAV (16kHz) 인코더.
 *
 * 디자인:
 * - 입력: 임의 sampleRate의 Float32Array(들). 보통 브라우저 AudioContext는 48kHz
 * - 출력: 16kHz, 16-bit, mono WAV (Kanana-O 스펙)
 * - 외부 의존성 0. ~80 LOC.
 *
 * 참고: 02-api-contract.md / KANANA_CONTEXT.md §2
 */

const TARGET_SAMPLE_RATE = 16000;

/**
 * 여러 Float32Array 청크를 하나로 concat.
 */
export function concatFloat32(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * 선형 보간 다운샘플. 16kHz 외에는 거의 안 씀.
 * 단순화를 위해 업샘플은 미지원 (어차피 마이크가 48kHz 이상이라 거의 다운만 함).
 */
export function downsampleTo16k(
  input: Float32Array,
  inputRate: number,
): Float32Array {
  if (inputRate === TARGET_SAMPLE_RATE) return input;
  if (inputRate < TARGET_SAMPLE_RATE) {
    // 업샘플 필요. 단순 nearest-neighbor로만.
    const ratio = TARGET_SAMPLE_RATE / inputRate;
    const out = new Float32Array(Math.floor(input.length * ratio));
    for (let i = 0; i < out.length; i++) {
      out[i] = input[Math.floor(i / ratio)] ?? 0;
    }
    return out;
  }
  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLength = Math.floor(input.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const lo = Math.floor(srcIdx);
    const hi = Math.min(lo + 1, input.length - 1);
    const t = srcIdx - lo;
    out[i] = input[lo] * (1 - t) + input[hi] * t;
  }
  return out;
}

/**
 * Float32 [-1,1] → Int16 [-32768, 32767]
 */
function floatTo16BitPCM(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

/**
 * Int16 PCM + WAV 헤더 → ArrayBuffer (mono).
 */
function buildWav(samples: Int16Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  // RIFF chunk
  writeStr(view, 0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(view, 8, "WAVE");

  // fmt sub-chunk
  writeStr(view, 12, "fmt ");
  view.setUint32(16, 16, true);          // sub-chunk size
  view.setUint16(20, 1, true);           // PCM format
  view.setUint16(22, 1, true);           // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate (mono * 16-bit)
  view.setUint16(32, 2, true);           // block align
  view.setUint16(34, 16, true);          // bits per sample

  // data sub-chunk
  writeStr(view, 36, "data");
  view.setUint32(40, samples.length * 2, true);

  // samples
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    view.setInt16(offset, samples[i], true);
  }
  return buffer;
}

function writeStr(view: DataView, offset: number, s: string) {
  for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
}

/**
 * 메인: Float32 청크 + 원래 sampleRate → 16kHz WAV ArrayBuffer
 */
export function encodeWav16k(
  chunks: Float32Array[],
  inputSampleRate: number,
): ArrayBuffer {
  const merged = concatFloat32(chunks);
  const resampled = downsampleTo16k(merged, inputSampleRate);
  const pcm16 = floatTo16BitPCM(resampled);
  return buildWav(pcm16, TARGET_SAMPLE_RATE);
}

/**
 * ArrayBuffer → Base64 (브라우저).
 * 큰 버퍼라도 chunk 단위로 처리해 stack overflow 회피.
 */
export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + CHUNK)),
    );
  }
  return typeof btoa !== "undefined"
    ? btoa(binary)
    : Buffer.from(binary, "binary").toString("base64");
}

/**
 * 녹음된 청크 → Kanana-O 입력용 base64 WAV.
 */
export function chunksToBase64Wav(
  chunks: Float32Array[],
  inputSampleRate: number,
): string {
  return arrayBufferToBase64(encodeWav16k(chunks, inputSampleRate));
}

/**
 * 녹음 길이 (초) — 컷오프 판정용.
 */
export function chunksDurationSec(
  chunks: Float32Array[],
  inputSampleRate: number,
): number {
  const totalSamples = chunks.reduce((s, c) => s + c.length, 0);
  return totalSamples / inputSampleRate;
}
