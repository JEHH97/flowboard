"use client";

import {
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

/**
 * Overlay stacking scale (tokens in styles.css):
 *   --z-topbar        30  sticky chrome
 *   --z-menu-backdrop 55  click-away layer under a menu
 *   --z-menu          60  menus / popovers
 *   --z-drawer        70  side panels
 *   --z-modal         80  search palette, command palette, modals
 *   --z-toast         54  toasts (below menus: never cover one)
 * Native <dialog> showModal() lives in the browser top layer, above
 * all of these, which is what confirm/profile dialogs want.
 *
 * Menus render through a portal to <body>: a menu nested inside the
 * sticky sidebar or topbar inherits that ancestor's stacking
 * context (position: sticky always creates one), so its z-index is
 * trapped and board cards paint over it no matter how large it is.
 * The portal escapes every ancestor context; the theme still
 * applies because dark mode is a class on <html>.
 */
export function Portal({ children }: { children: ReactNode }) {
  // Menus only render after a user interaction, never during SSR,
  // so the portal can mount in the same commit: refs and the
  // focus-first-item effect see the real menu DOM immediately.
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

export type MenuPlacement = "below" | "above";
export type MenuAlign = "left" | "right";

/**
 * Fixed positioning for a portal menu anchored to its trigger
 * button. On small screens the menu becomes a bottom sheet;
 * otherwise it anchors below/above the trigger, flipping when it
 * would run off the viewport, and follows the trigger on scroll
 * and resize so it never detaches from its button.
 */
export function useAnchoredMenu(
  open: boolean,
  anchorRef: React.RefObject<HTMLElement | null>,
  {
    width,
    align = "right",
    placement = "below",
    estimatedHeight = 320,
    onEscape,
  }: {
    width: number;
    align?: MenuAlign;
    placement?: MenuPlacement;
    estimatedHeight?: number;
    onEscape?: () => void;
  },
): CSSProperties {
  const compute = useCallback((): CSSProperties => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || window.innerWidth < 640) {
      // Bottom sheet: clear the home indicator and never grow past
      // the dynamic viewport; long menus scroll internally.
      return {
        left: 12,
        right: 12,
        bottom: "calc(12px + env(safe-area-inset-bottom))",
        top: "auto",
        width: "auto",
        maxHeight: "calc(100dvh - 24px - env(safe-area-inset-bottom))",
      };
    }
    const left =
      align === "right"
        ? Math.max(
            8,
            Math.min(rect.right - width, window.innerWidth - width - 8),
          )
        : Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 16;
    const flip =
      placement === "below"
        ? spaceBelow < Math.min(estimatedHeight, 240) && spaceAbove > spaceBelow
        : spaceAbove < Math.min(estimatedHeight, 240) &&
          spaceBelow > spaceAbove;
    const effective = flip
      ? placement === "below"
        ? "above"
        : "below"
      : placement;
    if (effective === "below") {
      return {
        left,
        top: rect.bottom + 8,
        width,
        maxHeight: Math.max(160, spaceBelow),
      };
    }
    return {
      left,
      bottom: window.innerHeight - rect.top + 8,
      width,
      maxHeight: Math.max(160, spaceAbove),
    };
  }, [align, anchorRef, estimatedHeight, placement, width]);

  const [style, setStyle] = useState<CSSProperties>({});
  useEffect(() => {
    if (!open || !onEscape) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onEscape();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onEscape, open]);
  useEffect(() => {
    if (!open) return;
    const update = () => setStyle(compute());
    update();
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    window.visualViewport?.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [compute, open]);
  return style;
}
