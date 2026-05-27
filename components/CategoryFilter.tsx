"use client";
import { CATEGORIES, CATEGORY_COLORS, type Category } from "@/lib/types";

interface Props {
  active: Set<Category>;
  onToggle: (c: Category) => void;
}

export default function CategoryFilter({ active, onToggle }: Props) {
  return (
    <div className="flex flex-wrap gap-2">
      {CATEGORIES.map((c) => {
        const isOn = active.has(c);
        const color = CATEGORY_COLORS[c];
        return (
          <button
            key={c}
            onClick={() => onToggle(c)}
            className="px-3 py-1.5 text-sm rounded-full border transition shadow-sm"
            style={{
              background: isOn ? color : "#fff",
              color: isOn ? "#fff" : color,
              borderColor: color,
            }}
          >
            {c}
          </button>
        );
      })}
    </div>
  );
}
