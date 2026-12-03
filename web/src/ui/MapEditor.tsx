import { useEffect, useRef, useState } from "react";
import { session } from "../session";
import { cloneMap, computeSolid, propSize, PROP_TYPES, toWire } from "../game/mapModel";
import type { MapData } from "../net/protocol";
import { toast, useStore } from "../store";
import { t } from "../i18n";
import { ChevronDownIcon } from "./Icons";

type Tool = "wall" | "prop" | "erase" | "room" | "unroom" | "desk" | "content";
const INTERACTIVE = ["note", "embed", "image", "portal", "whiteboard", "spotlight"];

/** The server limits names in UTF-8 bytes; cut whole characters until the name fits. */
function fitBytes(s: string, max: number) {
  const enc = new TextEncoder();
  const chars = Array.from(s);
  while (chars.length && enc.encode(chars.join("")).length > max) chars.pop();
  return chars.join("");
}

/** Bounded editor history: at most 50 in-memory map snapshots, never raw payloads. */
const HISTORY_CAP = 50;
const pushCapped = (stack: MapData[], m: MapData): MapData[] => {
  const next = stack.length >= HISTORY_CAP ? stack.slice(1) : [...stack];
  next.push(m);
  return next;
};
/** Deep equality for the dirty flag. Both sides are JSON clones of the same draft lineage,
 *  so key order is stable and a stringify comparison is exact. */
const sameMap = (a: MapData | null, b: MapData | null): boolean => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));

export function MapEditor({ onClose }: { onClose: () => void }) {
  const roster = useStore((s) => s.roster);
  const [tool, setTool] = useState<Tool>("wall");
  const [propType, setPropType] = useState("plant");
  const [assignTo, setAssignTo] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [ready, setReady] = useState(false);
  const [content, setContent] = useState<{ index: number; label: string; data: string; toX: number; toY: number } | null>(null);
  const [portalX, setPortalX] = useState(9);
  const [portalY, setPortalY] = useState(7);
  const [pending, setPending] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [roomName, setRoomName] = useState("");
  const [access, setAccess] = useState("open");
  const [past, setPast] = useState<MapData[]>([]);
  const [future, setFuture] = useState<MapData[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [delRoom, setDelRoom] = useState(-1);
  const draft = useRef<MapData | null>(null);
  const original = useRef<MapData | null>(null);
  const saved = useRef<MapData | null>(null); // the map as last loaded or saved: baseline of the dirty flag
  const pendingSnap = useRef<MapData | null>(null); // pre-gesture snapshot; the first apply() commits it
  const drag = useRef<{ x: number; y: number; paint?: boolean } | null>(null);
  const layer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    const m = session.view?.currentMap();
    if (m) {
      original.current = cloneMap(m);
      void fetch("/api/admin/map").then(async (r) => {
        if (!r.ok) throw new Error("map unavailable");
        const full = await r.json() as MapData;
        if (cancelled) return;
        draft.current = { ...cloneMap(m), ...full, tile: 16, solid: m.solid };
        saved.current = cloneMap(draft.current); // the loaded draft is the saved state until the first edit
        setReady(true);
      }).catch(() => { if (!cancelled) toast(t("editor.loadError")); });
    }
    return () => {
      cancelled = true;
      session.view?.setHover(null);
      if (original.current) session.view?.previewMap(original.current); // discard unsaved edits
    };
  }, []);

  /** Snapshot before a gesture (one wall drag = one undo step); the first apply() of the
   *  gesture commits it, so a gesture that changes nothing leaves no history entry. */
  const markHistory = () => {
    if (draft.current) pendingSnap.current = cloneMap(draft.current);
  };

  const apply = () => {
    const d = draft.current!;
    if (pendingSnap.current) {
      const snap = pendingSnap.current;
      pendingSnap.current = null;
      setPast((p) => pushCapped(p, snap));
      setFuture((f) => (f.length ? [] : f)); // a new edit invalidates the redo stack
    }
    d.solid = computeSolid(d);
    session.view?.previewMap(d);
    setDirty(true);
  };

  const restore = (m: MapData) => {
    draft.current = m;
    // Mid-gesture undo (Ctrl+Z during a wall drag: the keyboard stays free while the
    // pointer is captured): the ongoing drag's next setWall would mutate the restored
    // map with apply() pushing no history entry — invisible edits. Re-arm the snapshot
    // so the rest of the gesture is one undoable step against the restored state.
    pendingSnap.current = drag.current ? cloneMap(m) : null;
    session.view?.previewMap(m);
    setDirty(!sameMap(m, saved.current));
    setContent(null); // prop indexes may have shifted
    setPending(null);
    setDelRoom(-1);
  };

  const undo = () => {
    const d = draft.current;
    if (!d || past.length === 0) return;
    setFuture((f) => pushCapped(f, cloneMap(d)));
    setPast((p) => p.slice(0, -1));
    restore(past[past.length - 1]);
  };

  const redo = () => {
    const d = draft.current;
    if (!d || future.length === 0) return;
    setPast((p) => pushCapped(p, cloneMap(d)));
    setFuture((f) => f.slice(0, -1));
    restore(future[future.length - 1]);
  };

  // Ctrl/Cmd+Z undoes, +Shift redoes — the same guard style as the minimap's shortcut, so
  // text fields keep their native undo and the game layer never sees the key.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.repeat || e.key.toLowerCase() !== "z") return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [past, future]);

  const pickContent = (index: number) => {
    const p = draft.current?.props[index];
    if (!p || !INTERACTIVE.includes(p.t)) { setContent(null); return; }
    setContent({ index, label: p.label ?? "", data: p.data ?? "", toX: p.to?.x ?? 9, toY: p.to?.y ?? 7 });
  };

  const tileAt = (e: React.PointerEvent) => session.view!.screenToTile(e.clientX, e.clientY);

  const down = (e: React.PointerEvent) => {
    const d = draft.current;
    if (!d || !session.view) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const [x, y] = tileAt(e);
    if (x < 0 || y < 0 || x >= d.w || y >= d.h) return;
    // one history snapshot per gesture: wall strokes, placed objects, erasures, assignments
    if (tool === "wall" || tool === "prop" || tool === "erase" || tool === "desk") markHistory();
    if (tool === "wall") {
      const on = d.walls[y][x] !== "#";
      drag.current = { x, y, paint: on };
      setWall(x, y, on);
    } else if (tool === "prop") {
      if (!d.props.some((p) => p.t === propType && p.x === x && p.y === y)) {
        d.props.push({ t: propType, x, y, ...(propType === "portal" ? { to: { x: portalX, y: portalY } } : {}) });
        apply();
      }
    } else if (tool === "erase") {
      for (let i = d.props.length - 1; i >= 0; i--) {
        const p = d.props[i];
        const [w, h] = propSize(p);
        if (x >= p.x && x < p.x + w && y >= p.y && y < p.y + h) {
          d.props.splice(i, 1);
          apply();
          break;
        }
      }
    } else if (tool === "room") {
      drag.current = { x, y };
      setPending({ x, y, w: 1, h: 1 });
    } else if (tool === "unroom") {
      // destructive: the click only selects the room; the panel confirmation removes it
      const i = d.areas.findIndex((a) => a.kind === "room" && x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h);
      if (i >= 0) {
        setDelRoom(i);
        const a = d.areas[i];
        session.view?.setHover({ x: a.x, y: a.y, w: a.w, h: a.h });
      }
    } else if (tool === "content") {
      const index = d.props.findIndex((p) => {
        const [w, h] = propSize(p);
        return ["note", "embed", "image", "portal", "whiteboard", "spotlight"].includes(p.t) && x >= p.x && x < p.x + w && y >= p.y && y < p.y + h;
      });
      if (index >= 0) pickContent(index);
    } else if (tool === "desk") {
      const p = d.props.find((q) => {
        if (q.t !== "desk") return false;
        const [w, h] = propSize(q);
        return x >= q.x && x < q.x + w && y >= q.y && y < q.y + h;
      });
      // elsewhere inside a private office: assign it (or free it with Nobody); its name shows the owner
      const office = p ? undefined : d.areas.find((a) => a.kind === "room" && a.access.mode === "office" && x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h);
      if (office) {
        const base = office.name.split(" · ")[0];
        office.access = { mode: "office", users: assignTo ? [assignTo] : [] };
        office.name = fitBytes(assignTo ? t("editor.officeOf", { office: base, name: roster.get(assignTo)?.n ?? "" }) : base, 60);
        apply();
        return;
      }
      if (p && assignTo) {
        p.assign = assignTo;
        p.label = t("editor.deskOf", { name: roster.get(assignTo)?.n ?? "" }).slice(0, 40);
        apply();
      }
    }
  };

  const setWall = (x: number, y: number, on: boolean) => {
    const d = draft.current!;
    const row = d.walls[y];
    if (on === (row[x] === "#")) return;
    d.walls[y] = row.slice(0, x) + (on ? "#" : ".") + row.slice(x + 1);
    apply();
  };

  const move = (e: React.PointerEvent) => {
    const d = draft.current;
    if (!d || !session.view) return;
    const [x, y] = tileAt(e);
    if (tool === "prop") {
      const [w, h] = propSize({ t: propType, x, y });
      session.view.setHover({ x, y, w, h });
    } else if (tool === "room" && drag.current) {
      const x0 = Math.min(drag.current.x, x), y0 = Math.min(drag.current.y, y);
      const r = { x: x0, y: y0, w: Math.abs(x - drag.current.x) + 1, h: Math.abs(y - drag.current.y) + 1 };
      setPending(r);
      session.view.setHover(r);
    } else if (!(tool === "unroom" && delRoom >= 0)) {
      // keep the selected room outlined while its deletion is pending confirmation
      session.view.setHover({ x, y, w: 1, h: 1 });
    }
    if (tool === "wall" && drag.current?.paint !== undefined && x >= 0 && y >= 0 && x < d.w && y < d.h) setWall(x, y, drag.current.paint);
  };

  const up = () => {
    if (tool === "wall") drag.current = null;
    if (tool === "room") drag.current = null;
  };

  const createRoom = () => {
    const d = draft.current;
    if (!d || !pending || !roomName.trim()) return;
    const base = roomName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "room";
    let id = base, n = 2;
    while (d.areas.some((a) => a.id === id)) id = `${base}-${n++}`;
    markHistory();
    d.areas.push({ id, name: roomName.trim().slice(0, 60), kind: "room", ...pending, floor: "carpet_teal", access: { mode: access }, capacity: 20 });
    setPending(null);
    setRoomName("");
    session.view?.setHover(null);
    apply();
  };

  const confirmDelete = () => {
    const d = draft.current;
    const i = delRoom;
    setDelRoom(-1);
    session.view?.setHover(null);
    if (!d || i < 0 || !d.areas[i]) return;
    markHistory();
    d.areas.splice(i, 1);
    apply();
  };

  const cancelDelete = () => {
    setDelRoom(-1);
    session.view?.setHover(null);
  };

  const save = async () => {
    const d = draft.current!;
    const r = await fetch("/api/map", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(toWire(d)) });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      toast(`${t("editor.saveError")}: ${j.error ?? r.status}`);
      return;
    }
    original.current = cloneMap(d); // now the saved version
    saved.current = original.current;
    setDirty(false);
    toast(t("editor.saved"));
  };

  const delTarget = delRoom >= 0 ? draft.current?.areas[delRoom] : undefined;

  return (
    <>
      <div className="editor-layer" ref={layer} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => session.view?.setHover(null)} />
      <aside id="office-editor" className={"editor" + (collapsed ? " collapsed" : "")} aria-label={t("editor.title")}>
        <div className="editor-bar">
          <h2>{t("editor.title")}</h2>
          <span className="inline">
            <button className="btn" onClick={undo} disabled={!past.length} aria-keyshortcuts="Control+Z" title={t("editor.undoShortcut")}>{t("editor.undo")}</button>
            <button className="btn" onClick={redo} disabled={!future.length} aria-keyshortcuts="Control+Shift+Z" title={t("editor.redoShortcut")}>{t("editor.redo")}</button>
          </span>
          <button
            className="btn editor-fold"
            aria-expanded={!collapsed}
            aria-controls="editor-body"
            aria-label={collapsed ? t("editor.expandTools") : t("editor.collapseTools")}
            onClick={() => setCollapsed((c) => !c)}
          ><ChevronDownIcon size={16} /></button>
        </div>
        <p className="muted editor-help">{t("editor.help")}</p>
        <div className="editor-body" id="editor-body">
        <div className="chips">
          {(["wall", "prop", "erase", "room", "unroom", "desk", "content"] as Tool[]).map((k) => (
            <button key={k} className={"chip" + (tool === k ? " on" : "")} onClick={() => { setTool(k); setPending(null); setDelRoom(-1); }}>{t(`editor.tool.${k}` as never)}</button>
          ))}
        </div>
        {tool === "prop" && (
          <label className="field"><span>{t("editor.object")}</span>
            <select value={propType} onChange={(e) => setPropType(e.target.value)}>
              {PROP_TYPES.map((p) => <option key={p.t} value={p.t}>{p.label}</option>)}
            </select>
          </label>
        )}
        {tool === "prop" && propType === "portal" && <>
          <label className="field"><span>{t("editor.portalX")}</span><input type="number" value={portalX} min={0} max={(draft.current?.w ?? 60) - 1} onChange={(e) => setPortalX(Number(e.target.value))} /></label>
          <label className="field"><span>{t("editor.portalY")}</span><input type="number" value={portalY} min={0} max={(draft.current?.h ?? 36) - 1} onChange={(e) => setPortalY(Number(e.target.value))} /></label>
        </>}
        {tool === "content" && <div className="field">
          <span>{t("editor.contentHint")}</span>
          {ready && <select aria-label={t("editor.objectPick")} value={content?.index ?? -1} onChange={(e) => pickContent(Number(e.target.value))}>
            <option value={-1}>—</option>
            {draft.current!.props.map((p, i) => INTERACTIVE.includes(p.t) ? <option key={i} value={i}>{(p.label || t(("prop." + p.t) as never)) + " (" + p.x + ", " + p.y + ")"}</option> : null)}
          </select>}
          {content && <>
            <label className="field"><span>{t("editor.objectLabel")}</span><input maxLength={40} value={content.label} onChange={(e) => setContent({ ...content, label: e.target.value })} /></label>
            {["note", "embed", "image"].includes(draft.current!.props[content.index].t) && <label className="field"><span>{t("editor.objectData")}</span><textarea maxLength={draft.current!.props[content.index].t === "note" ? 500 : 300} value={content.data} onChange={(e) => setContent({ ...content, data: e.target.value })} /></label>}
            {draft.current!.props[content.index].t === "portal" && <>
              <label className="field"><span>{t("editor.portalX")}</span><input type="number" value={content.toX} onChange={(e) => setContent({ ...content, toX: Number(e.target.value) })} /></label>
              <label className="field"><span>{t("editor.portalY")}</span><input type="number" value={content.toY} onChange={(e) => setContent({ ...content, toY: Number(e.target.value) })} /></label>
            </>}
            <button className="btn" onClick={() => {
              markHistory();
              const p = draft.current!.props[content.index]; p.label = content.label;
              if (["note", "embed", "image"].includes(p.t)) p.data = content.data;
              if (p.t === "portal") p.to = { x: content.toX, y: content.toY };
              apply();
            }}>{t("editor.applyContent")}</button>
          </>}
        </div>}
        {tool === "desk" && (
          <label className="field"><span>{t("editor.assign")}</span>
            <small className="muted">{t("editor.assignHint")}</small>
            <select value={assignTo} onChange={(e) => setAssignTo(Number(e.target.value))}>
              <option value={0}>{t("editor.nobody")}</option>
              {[...roster.values()].map((p) => <option key={p.id} value={p.id}>{p.n}</option>)}
            </select>
          </label>
        )}
        {tool === "room" && (
          <div className="field">
            <span>{t("editor.roomHint")}</span>
            {pending && (
              <>
                <input placeholder={t("editor.roomName")} maxLength={60} value={roomName} onChange={(e) => setRoomName(e.target.value)} />
                <select value={access} onChange={(e) => setAccess(e.target.value)} aria-label={t("editor.access")}>
                  <option value="open">{t("editor.access.open")}</option>
                  <option value="members">{t("editor.access.members")}</option>
                  <option value="admins">{t("editor.access.admins")}</option>
                </select>
                <button className="btn" onClick={createRoom} disabled={!roomName.trim()}>{t("editor.createRoom")}</button>
              </>
            )}
          </div>
        )}
        {tool === "unroom" && (
          <div className="field">
            {delTarget ? (
              <>
                <span>{t("editor.deleteRoomConfirm", { name: delTarget.name })}</span>
                <span className="inline">
                  <button className="btn danger" onClick={confirmDelete}>{t("editor.tool.unroom")}</button>
                  <button className="btn" onClick={cancelDelete}>{t("media.cancel")}</button>
                </span>
              </>
            ) : <span>{t("editor.unroomHint")}</span>}
          </div>
        )}
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>{t("editor.close")}</button>
          <button className="primary" onClick={save} disabled={!dirty || !ready}>{t("editor.save")}</button>
        </div>
        </div>
      </aside>
    </>
  );
}
