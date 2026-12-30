import type { DietType } from "@/lib/domain/schemas";

export function DietBadge({ type }: { type: DietType }) {
  if (type === "none") return null;

  const meta: Record<Exclude<DietType, "none">, { label: string; color: string; shape: "dot" | "tri" | "leaf" }> = {
    veg: { label: "Vegetarian", color: "#22C55E", shape: "dot" },
    vegan: { label: "Vegan", color: "#4ADE80", shape: "leaf" },
    egg: { label: "Contains Egg", color: "#F59E0B", shape: "dot" },
    "non-veg": { label: "Non-Vegetarian", color: "#EF4444", shape: "tri" },
  };

  const info = meta[type];

  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]"
      aria-label={info.label}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 14 14"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          x="1"
          y="1"
          width="12"
          height="12"
          rx="2"
          fill="none"
          stroke={info.color}
          strokeWidth="1.5"
        />
        {info.shape === "dot" && <circle cx="7" cy="7" r="3.2" fill={info.color} />}
        {info.shape === "tri" && <polygon points="7,3.5 10.5,10 3.5,10" fill={info.color} />}
        {info.shape === "leaf" && (
          <path d="M4.2 8.8c0-2.8 2.2-4.6 5.2-4.8-.2 3-2 5.2-4.8 5.2z" fill={info.color} />
        )}
      </svg>
      <span>{info.label}</span>
    </span>
  );
}
