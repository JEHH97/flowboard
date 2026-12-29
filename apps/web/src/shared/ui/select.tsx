"use client";

import type React from "react";
import { ChevronDown } from "lucide-react";

/**
 * One select for the whole app. Native behaviour and accessibility,
 * custom chrome: the chevron is optically centred on the same 42px
 * control height as inputs and buttons, with symmetric padding so
 * text never runs under the arrow.
 */
export default function Select({
  wrapperClassName = "",
  className = "",
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & {
  wrapperClassName?: string;
}) {
  return (
    <span className={`select-wrap ${wrapperClassName}`}>
      <select className={`select-control ${className}`} {...props}>
        {children}
      </select>
      <ChevronDown
        size={16}
        strokeWidth={2.25}
        aria-hidden="true"
        className="select-chevron"
      />
    </span>
  );
}
