"use client";
import { CATEGORY_COLORS, type Facility } from "@/lib/types";
import { kakaoMapDirectionsUrl } from "@/lib/kakao";
import { formatDistance } from "@/lib/distance";

interface Props {
  facility: Facility;
  distance?: number | null;
  origin?: { lat: number; lng: number } | null;
}

export default function FacilityCard({ facility, distance, origin }: Props) {
  const color = CATEGORY_COLORS[facility.category];
  return (
    <article className="rounded-lg border bg-white p-4 shadow-sm hover:shadow transition">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold text-slate-900 truncate">
            {facility.name}
          </h3>
          <div className="mt-1 flex items-center gap-2 text-xs">
            <span
              className="px-2 py-0.5 rounded-full text-white"
              style={{ background: color }}
            >
              {facility.category}
            </span>
            <span className="text-slate-500">{facility.district}</span>
            {distance != null && (
              <span className="text-slate-700 font-medium">
                {formatDistance(distance)}
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="mt-3 space-y-1 text-sm text-slate-600">
        <p className="line-clamp-2">📍 {facility.address}</p>
        {facility.phone && <p>📞 {facility.phone}</p>}
        {facility.hours && (
          <p className="text-xs text-slate-500 line-clamp-2">
            🕐 {facility.hours}
          </p>
        )}
      </div>
      <div className="mt-3">
        <a
          href={kakaoMapDirectionsUrl(facility, origin)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-sm font-medium text-blue-600 hover:underline"
        >
          카카오맵 길찾기 →
        </a>
      </div>
    </article>
  );
}
