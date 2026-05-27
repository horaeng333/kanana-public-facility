import type { Facility } from "./types";

export function kakaoMapDirectionsUrl(
  facility: Facility,
  origin?: { lat: number; lng: number } | null,
): string {
  const dest = `${facility.name},${facility.lat},${facility.lng}`;
  if (origin) {
    const src = `내위치,${origin.lat},${origin.lng}`;
    return `https://map.kakao.com/?sName=${encodeURIComponent(
      "내위치",
    )}&eName=${encodeURIComponent(facility.name)}&sX=${origin.lng}&sY=${
      origin.lat
    }&eX=${facility.lng}&eY=${facility.lat}`;
  }
  return `https://map.kakao.com/link/to/${encodeURIComponent(dest)}`;
}
