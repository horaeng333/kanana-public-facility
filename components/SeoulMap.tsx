"use client";
import { useEffect, useMemo } from "react";
import {
  MapContainer,
  TileLayer,
  GeoJSON,
  Marker,
  Popup,
  CircleMarker,
  useMap,
} from "react-leaflet";
import L from "leaflet";
import MarkerClusterGroup from "react-leaflet-cluster";
import type { FeatureCollection, Feature } from "geojson";
import { CATEGORY_COLORS, type Facility } from "@/lib/types";
import { kakaoMapDirectionsUrl } from "@/lib/kakao";
import geo from "@data/seoul_municipalities_geo_simple.json";

const SEOUL_CENTER: [number, number] = [37.5665, 126.978];

const districtStyle = {
  default: {
    color: "#475569",
    weight: 1,
    fillColor: "#cbd5e1",
    fillOpacity: 0.25,
  },
  hover: {
    color: "#1d4ed8",
    weight: 2,
    fillColor: "#3b82f6",
    fillOpacity: 0.35,
  },
  selected: {
    color: "#1e3a8a",
    weight: 2.5,
    fillColor: "#2563eb",
    fillOpacity: 0.45,
  },
};

function makePinIcon(color: string) {
  const html = `<div class="facility-pin" style="width:14px;height:14px;background:${color}"></div>`;
  return L.divIcon({
    className: "",
    html,
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });
}

function FlyTo({ position }: { position: [number, number] | null }) {
  const map = useMap();
  useEffect(() => {
    if (position) {
      map.flyTo(position, Math.max(map.getZoom(), 13), { duration: 0.7 });
    }
  }, [position, map]);
  return null;
}

interface Props {
  facilities: Facility[];
  selectedDistrict: string | null;
  onSelectDistrict: (name: string | null) => void;
  userPosition?: { lat: number; lng: number } | null;
  flyTo?: [number, number] | null;
}

export default function SeoulMap({
  facilities,
  selectedDistrict,
  onSelectDistrict,
  userPosition,
  flyTo,
}: Props) {
  const data = geo as unknown as FeatureCollection;

  const iconCache = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(CATEGORY_COLORS).map(([k, v]) => [k, makePinIcon(v)]),
      ),
    [],
  );

  return (
    <MapContainer
      center={SEOUL_CENTER}
      zoom={11}
      minZoom={10}
      maxZoom={18}
      style={{ height: "100%", width: "100%" }}
      scrollWheelZoom
    >
      <TileLayer
        attribution='&copy; <a href="https://carto.com/">CARTO</a>'
        url="https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png"
      />

      <GeoJSON
        data={data}
        style={(feat) => {
          const name = (feat as Feature)?.properties?.name as string;
          if (name === selectedDistrict) return districtStyle.selected;
          return districtStyle.default;
        }}
        onEachFeature={(feature, layer) => {
          const name = feature.properties?.name as string;
          layer.on({
            click: () => {
              onSelectDistrict(name === selectedDistrict ? null : name);
            },
            mouseover: (e) => {
              if (name !== selectedDistrict) {
                (e.target as L.Path).setStyle(districtStyle.hover);
              }
            },
            mouseout: (e) => {
              if (name !== selectedDistrict) {
                (e.target as L.Path).setStyle(districtStyle.default);
              }
            },
          });
          layer.bindTooltip(name, { sticky: true, direction: "top" });
        }}
      />

      <MarkerClusterGroup chunkedLoading maxClusterRadius={50}>
        {facilities.map((f) => (
          <Marker
            key={f.id}
            position={[f.lat, f.lng]}
            icon={iconCache[f.category]}
          >
            <Popup>
              <div className="space-y-1 text-sm">
                <p className="font-semibold">{f.name}</p>
                <p className="text-xs text-slate-500">
                  {f.category} · {f.district}
                </p>
                <p className="text-xs">📍 {f.address}</p>
                {f.phone && <p className="text-xs">📞 {f.phone}</p>}
                <a
                  href={kakaoMapDirectionsUrl(f, userPosition)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block text-blue-600 hover:underline text-xs font-medium pt-1"
                >
                  카카오맵 길찾기 →
                </a>
              </div>
            </Popup>
          </Marker>
        ))}
      </MarkerClusterGroup>

      {userPosition && (
        <CircleMarker
          center={[userPosition.lat, userPosition.lng]}
          radius={8}
          pathOptions={{
            color: "#2563eb",
            fillColor: "#3b82f6",
            fillOpacity: 0.6,
            weight: 2,
          }}
        >
          <Popup>현재 위치</Popup>
        </CircleMarker>
      )}

      <FlyTo position={flyTo ?? null} />
    </MapContainer>
  );
}
