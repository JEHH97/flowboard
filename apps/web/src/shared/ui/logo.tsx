"use client";

import { useId } from "react";

/**
 * Flowboard mark: three kanban lanes at different heights with a card
 * dot in transit above the last lane — work moving through columns.
 * One geometry for sidebar, auth and the app icon so the brand is
 * identical at every size, in light and dark.
 */
export function LogoMark({
  size = 32,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  const gradientId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role="img"
      aria-label="Flowboard"
      className={`shrink-0 ${className}`}
    >
      <defs>
        <linearGradient
          id={gradientId}
          x1="4"
          y1="2"
          x2="28"
          y2="30"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#1e8a63" />
          <stop offset="0.55" stopColor="#14684c" />
          <stop offset="1" stopColor="#0c4a35" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${gradientId})`} />
      <rect
        x="0.75"
        y="0.75"
        width="30.5"
        height="30.5"
        rx="8.25"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.16"
        strokeWidth="1.5"
      />
      <rect
        x="7.4"
        y="11"
        width="3.9"
        height="11"
        rx="2.2"
        fill="#ffffff"
        fillOpacity="0.82"
      />
      <rect x="13.8" y="8" width="4.4" height="16" rx="2.2" fill="#ffffff" />
      <rect
        x="20.7"
        y="14"
        width="3.9"
        height="8"
        rx="2.2"
        fill="#ffffff"
        fillOpacity="0.62"
      />
      <circle cx="22.65" cy="9.6" r="2" fill="#a7e8c5" />
    </svg>
  );
}

export default function Logo({
  size = 32,
  wordmarkClassName = "text-[1.1875rem]",
  className = "",
}: {
  size?: number;
  wordmarkClassName?: string;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark size={size} />
      <span
        className={`font-display leading-none font-bold tracking-[-0.035em] text-ink ${wordmarkClassName}`}
      >
        flow<span className="text-accent-strong">board</span>
      </span>
    </span>
  );
}
