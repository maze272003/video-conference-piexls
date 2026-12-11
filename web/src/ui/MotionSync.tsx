import { useEffect } from "react";
import { useStore } from "../store";
import { resolveMotion } from "./motion";

/** Applies data-motion="reduced"|"full" on <html> from the setting (auto = prefers-reduced-motion).
 *  CSS keys the reduced-motion block on the attribute; PixiJS reads the attribute for the dance. */
export function MotionSync() {
  const pref = useStore((s) => s.settings.reducedMotion ?? "auto");
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      document.documentElement.dataset.motion = resolveMotion(pref, mq.matches) ? "reduced" : "full";
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [pref]);
  return null;
}
