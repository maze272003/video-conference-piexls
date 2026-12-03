import { useEffect, useRef } from "react";
import { session } from "../session";
import { getState, saveSettings, useStore } from "../store";
import { t } from "../i18n";
import { MapIcon, MapOffIcon } from "./Icons";

// css px. Phones cap the map (122 + the 3px frame on each side = 128px, inside the 130px
// budget of ui-refresh #7); wider viewports keep the comfortable 200px overview. Measured on
// resize by the draw loop, not React state, so no re-render churn while rotating a phone.
const WIDE = 200;
const PHONE = 122;
const miniWidth = () => (window.innerWidth <= 480 ? PHONE : WIDE);

/**
 * Overview of the whole office, redrawn 4 times a second from the world view (never per frame, never
 * through React state). Areas show head counts sent by the server, so busy places are visible from
 * anywhere without an office-wide position feed. Click to run to that spot.
 */
export function Minimap() {
  const enabled = useStore((s) => s.settings.minimap);
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.key.toLowerCase() !== "m" || e.ctrlKey || e.metaKey || e.altKey || e.repeat || document.querySelector(".scrim, .editor")) return;
      saveSettings({ minimap: !getState().settings.minimap });
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // The office picture is scaled once into a thumbnail; each redraw only blits that small image.
    let thumb: HTMLCanvasElement | null = null;
    let thumbOf: HTMLCanvasElement | null = null;
    const draw = () => {
      if (document.hidden) return;
      const c = ref.current, view = session.view, map = view?.currentMap(), img = view?.mapImage();
      if (!c || !view || !map || !img) return;
      const w = miniWidth();
      const s = w / (map.w * 16);
      const h = Math.round(map.h * 16 * s);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + "px"; c.style.height = h + "px"; }
      if (thumbOf !== img || !thumb || thumb.width !== c.width || thumb.height !== c.height) {
        // also rebuilt when the canvas is resized (phone <-> desktop width), so the blit
        // never paints a stale-size thumbnail into the new box
        thumb = document.createElement("canvas");
        thumb.width = c.width;
        thumb.height = c.height;
        const tg = thumb.getContext("2d")!;
        tg.imageSmoothingEnabled = true;
        tg.drawImage(img, 0, 0, thumb.width, thumb.height);
        tg.fillStyle = "rgba(20, 16, 40, 0.25)";
        tg.fillRect(0, 0, thumb.width, thumb.height);
        thumbOf = img;
      }
      const g = c.getContext("2d")!;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(thumb, 0, 0);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      // people in view (area of interest), me on top
      g.fillStyle = "#ffffff";
      for (const e of view.debugEntities()) { g.beginPath(); g.arc(e.x * s, e.y * s, 2, 0, 7); g.fill(); }
      const dest = view.destination();
      if (dest) { g.strokeStyle = "#3cc9b0"; g.lineWidth = 1.5; g.strokeRect(dest.x * s - 3, dest.y * s - 3, 6, 6); }
      const me = view.position();
      g.fillStyle = "#ffb84d"; g.strokeStyle = "#1a1526"; g.lineWidth = 1.5;
      g.beginPath(); g.arc(me.x * s, me.y * s, 3.5, 0, 7); g.fill(); g.stroke();
      // head counts per area
      const counts = getState().areaCounts;
      g.font = "700 10px system-ui, sans-serif";
      g.textAlign = "center"; g.textBaseline = "middle";
      map.areas.forEach((a, i) => {
        const n = counts[i] ?? 0;
        if (!n) return;
        const x = (a.x + a.w / 2) * 16 * s, y = (a.y + a.h / 2) * 16 * s;
        g.fillStyle = "#1a1526"; g.beginPath(); g.arc(x, y, 7, 0, 7); g.fill();
        g.fillStyle = "#ffe9a8"; g.fillText(n > 99 ? "99+" : String(n), x, y + 0.5);
      });
    };
    draw();
    const timer = window.setInterval(draw, 250);
    return () => clearInterval(timer);
  }, [enabled]);

  const click = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const map = session.view?.currentMap();
    if (!map) return;
    const r = e.currentTarget.getBoundingClientRect();
    // scale from the live rect: the canvas may be mid-resize between the viewport change
    // and the next draw tick, and the click must land where the map actually is
    const s = r.width / (map.w * 16);
    session.view?.goTo(Math.floor((e.clientX - r.left) / s / 16), Math.floor((e.clientY - r.top) / s / 16));
  };
  return (
    <section className="minimap" aria-label={t("minimap.title")}>
      <button className="map-toggle" aria-expanded={enabled} aria-controls="minimap" aria-label={enabled ? t("map.hide") : t("map.show")} title={enabled ? t("map.hide") : t("map.show")} onClick={() => saveSettings({ minimap: !getState().settings.minimap })}>{enabled ? <MapIcon /> : <MapOffIcon />}</button>
      <canvas id="minimap" ref={ref} className={enabled ? "" : "hidden"} style={{ width: miniWidth() }} onClick={click} role="img" aria-label={t("minimap.hint")} title={t("minimap.hint")} />
    </section>
  );
}
