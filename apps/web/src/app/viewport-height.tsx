"use client";

import { useEffect } from "react";

/**
 * Keeps --app-height equal to the real visible height.
 *
 * Safari iOS recalculates dvh late (or not at all) across
 * rotation, which left a white box / unpainted strip after
 * turning the phone back to portrait. Measuring innerHeight on
 * resize, orientationchange and visualViewport changes, with a
 * delayed re-measure because Safari reports the old size first,
 * keeps the app shell exactly viewport-sized in both orientations.
 */
export default function ViewportHeight() {
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const apply = () => {
      document.documentElement.style.setProperty(
        "--app-height",
        `${window.innerHeight}px`,
      );
    };
    const applySoon = () => {
      apply();
      requestAnimationFrame(apply);
      for (const delay of [60, 300]) timers.push(setTimeout(apply, delay));
    };
    applySoon();
    window.addEventListener("resize", applySoon);
    window.addEventListener("orientationchange", applySoon);
    window.visualViewport?.addEventListener("resize", applySoon);
    return () => {
      for (const timer of timers) clearTimeout(timer);
      window.removeEventListener("resize", applySoon);
      window.removeEventListener("orientationchange", applySoon);
      window.visualViewport?.removeEventListener("resize", applySoon);
    };
  }, []);
  return null;
}
