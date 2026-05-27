"use client";
import type { Facility } from "@/lib/types";
import FacilityCard from "./FacilityCard";

interface Props {
  facilities: Array<Facility & { _distance?: number | null }>;
  origin?: { lat: number; lng: number } | null;
  title: string;
  subtitle?: string;
  emptyMessage?: string;
}

export default function FacilityList({
  facilities,
  origin,
  title,
  subtitle,
  emptyMessage = "표시할 시설이 없습니다.",
}: Props) {
  return (
    <div className="flex h-full flex-col">
      <div className="border-b bg-white px-4 py-3">
        <h2 className="text-lg font-bold text-slate-900">{title}</h2>
        {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
        <p className="text-xs text-slate-400 mt-1">{facilities.length}개</p>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-3 bg-slate-50">
        {facilities.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 px-6 text-center">
            <div className="text-5xl mb-3">🔍</div>
            <p className="text-sm text-slate-700 font-medium whitespace-pre-line leading-relaxed">
              {emptyMessage}
            </p>
            <p className="text-xs text-slate-400 mt-3">
              다른 카테고리·구로 다시 시도해 보세요
            </p>
          </div>
        ) : (
          facilities.map((f) => (
            <FacilityCard
              key={f.id}
              facility={f}
              distance={f._distance ?? null}
              origin={origin}
            />
          ))
        )}
      </div>
    </div>
  );
}
