"use client";
import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import type SeoulMap from "./SeoulMap";

const Map = dynamic(() => import("./SeoulMap"), {
  ssr: false,
  loading: () => (
    <div className="h-full w-full flex items-center justify-center bg-slate-100 text-slate-500">
      지도를 불러오는 중…
    </div>
  ),
});

export default function MapWrapper(props: ComponentProps<typeof SeoulMap>) {
  return <Map {...props} />;
}
