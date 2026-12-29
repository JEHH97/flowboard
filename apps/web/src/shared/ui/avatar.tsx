const PALETTE = [
  "#176c52",
  "#2f6f8f",
  "#7a5c9e",
  "#b0653a",
  "#4d7c0f",
  "#0f766e",
  "#9d4e6e",
  "#5563b8",
];

/** Stable color per user id/name so a person keeps their color everywhere. */
export function colorFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1)
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length] as string;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export default function Avatar({
  name,
  seed,
  size = "md",
  title,
}: {
  name: string;
  seed?: string;
  size?: "sm" | "md";
  title?: string;
}) {
  return (
    <span
      className={`inline-grid shrink-0 place-items-center rounded-full font-bold text-white ring-2 ring-surface ${
        size === "sm" ? "h-6 w-6 text-[10px]" : "h-8 w-8 text-xs"
      }`}
      style={{ backgroundColor: colorFor(seed ?? name) }}
      title={title ?? name}
      aria-label={title ?? name}
      role="img"
    >
      {initials(name)}
    </span>
  );
}
