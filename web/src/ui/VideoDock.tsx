import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { media, spotlightMedia, activeMedia, canShareScreen, type MediaManager, type Tile } from "../media/MediaManager";
import { session } from "../session";
import { savePrefs, setState, useStore } from "../store";
import { t } from "../i18n";
import { MicOffIcon, UsersIcon } from "./Icons";
import { MediaBar } from "./MediaBar";
import { RoomRecordingsDialog } from "./Recording";

function Video({ el, mirror }: { el: HTMLVideoElement | null; mirror?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    if (el) {
      host.replaceChildren(el);
      void el.play().catch(() => {});
    } else host.replaceChildren();
  }, [el]);
  return <div ref={ref} className={"vid" + (mirror ? " mirror" : "")} />;
}


type Norm = { x: number; y: number };

/** Pointer-driven dragging of a video tile inside its parent container. The handle is the
 * tile's name tag (desktop mouse and touch alike — pointer capture keeps the gesture). */
function useDrag(parentRef: React.RefObject<HTMLElement | null>, id: string, pos: Map<string, Norm>, setPos: (m: Map<string, Norm>) => void) {
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    const parent = parentRef.current;
    const el = e.currentTarget as HTMLElement;
    if (!parent) return;
    const pr = parent.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    const cur = pos.get(id) ?? { x: (er.left - pr.left) / pr.width, y: (er.top - pr.top) / pr.height };
    drag.current = { dx: e.clientX / pr.width - cur.x, dy: e.clientY / pr.height - cur.y };
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const parent = parentRef.current;
    if (!drag.current || !parent) return;
    const pr = parent.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, e.clientX / pr.width - drag.current.dx));
    const y = Math.min(1, Math.max(0, e.clientY / pr.height - drag.current.dy));
    const next = new Map(pos);
    next.set(id, { x, y });
    setPos(next);
  };
  const end = () => { drag.current = null; };
  return {
    onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end,
  };
}

export function TileView({ tile, big, mgr = media, drag }: { tile: Tile; big?: boolean; mgr?: MediaManager; drag?: React.HTMLAttributes<HTMLElement> }) {
  const roster = useStore((s) => s.roster);
  const p = roster.get(Number(tile.identity));
  const name = p?.n ?? tile.name;
  const nextVol = tile.vol >= 1 ? 0.5 : tile.vol > 0 ? 0 : 1;
  return (
    <div className={"tile" + (tile.speaking ? " speaking" : "") + (big ? " big" : "")}>
      {big ? <Video el={tile.screen} /> : tile.cam ? <Video el={tile.video} mirror={tile.local} /> : <div className="avatar-fallback">{(p?.n ?? tile.name).slice(0, 1).toUpperCase()}</div>}
      <span className={"tag" + (drag ? " grab" : "")} onPointerDown={drag?.onPointerDown} onPointerMove={drag?.onPointerMove} onPointerUp={drag?.onPointerUp} onPointerCancel={drag?.onPointerCancel} onLostPointerCapture={drag?.onLostPointerCapture} title={drag ? t("media.dragTile") : undefined}>
        {tile.local ? t("media.you") : p?.n ?? tile.name}
        {!tile.mic && !big && <MicOffIcon />}
      </span>
      {!tile.local && !big && (
        <button className="vol" onClick={() => mgr.setVolume(tile.identity, nextVol)} aria-label={t("media.volumeOf", { name, level: Math.round(tile.vol * 100) })} title={t("media.volumeOf", { name, level: Math.round(tile.vol * 100) })}>
          {tile.vol >= 1 ? "🔊" : tile.vol > 0 ? "🔉" : "🔇"}
        </button>
      )}
    </div>
  );
}

export function SpotlightDock() {
  const tiles = useSyncExternalStore(spotlightMedia.subscribe, spotlightMedia.getTiles);
  const spot = useStore((s) => s.spotlight);
  const consent = useStore((s) => s.consent);
  if (!spot) return null;
  return <section className="spotlight-dock" aria-label={t("spot.title")}>
    <p role="status">{spot.me ? t("spot.onAir") : t("spot.speaker", { name: spot.name })}</p>
    {!consent && <p>{t("spot.listen")}</p>}
    {tiles.filter((tile) => Number(tile.identity) === spot.id).map((tile) => <div key={tile.identity}>
      <TileView tile={tile} mgr={spotlightMedia} />
      {tile.screen && <ShareView tile={tile} />}
    </div>)}
  </section>;
}

/** A shared screen with view controls: expand over the map, full screen, picture-in-picture. */
function ShareView({ tile, children }: { tile: Tile; children?: React.ReactNode }) {
  const [focus, setFocus] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const roster = useStore((s) => s.roster);
  const name = tile.local ? t("media.you") : roster.get(Number(tile.identity))?.n ?? tile.name;
  useEffect(() => {
    if (!focus) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setFocus(false); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [focus]);
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void box.current?.requestFullscreen?.().catch(() => {});
  };
  const pip = () => void tile.screen?.requestPictureInPicture?.().catch(() => {});
  return (
    <div ref={box} className={"share" + (focus ? " focus" : "")} role="group" aria-label={t("media.sharing", { name })}>
      <TileView tile={tile} big />
      {children}
      <div className="share-tools">
        <button className="chip" onClick={() => setFocus(!focus)} aria-pressed={focus} aria-label={focus ? t("share.shrink") : t("share.expand")} title={focus ? t("share.shrink") : t("share.expand")}>{focus ? "⤡" : "⤢"}</button>
        <button className="chip" onClick={fullscreen} aria-label={t("share.fullscreen")} title={t("share.fullscreen")}>⛶</button>
        {document.pictureInPictureEnabled && <button className="chip" onClick={pip} aria-label={t("share.pip")} title={t("share.pip")}>⧉</button>}
      </div>
    </div>
  );
}

/** The Teams-style full meeting view: big active speaker (or your pinned pick), a
 * slideable rail of everyone in the call, or a grid — plus call controls, the room
 * recording controls and the live speech-to-text tab (roadmap §2.2/§2.3). Client-only:
 * tiles come from the same conversation the dock renders. */
type Layout = "speaker" | "grid" | "focus";
const layoutKey = "meeting-layout";

interface RecDialog {
  orgSlug: string;
  wsSlug: string;
  roomId: string;
  roomName: string;
  canModerate: boolean;
  canAdmin: boolean;
}

function MeetingGallery({ tiles, conv, onClose }: { tiles: Tile[]; conv: { kind: string; name: string; state: string }; onClose: () => void }) {
  const mic = useStore((s) => s.mic);
  const cam = useStore((s) => s.cam);
  const sharing = useStore((s) => s.sharing);
  const live = conv.state === "live";
  const err = useStore((s) => s.deviceError);
  const transcript = useStore((s) => s.transcript);
  const [tab, setTab] = useState<"call" | "transcript">("call");
  const [layout, setLayout] = useState<Layout>(() => {
    const v = localStorage.getItem(layoutKey);
    return v === "grid" || v === "focus" ? v : "speaker";
  });
  const [pinned, setPinned] = useState<number | null>(null);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [backfill, setBackfill] = useState<{ u: number; n: string; x: string; ts: number }[] | null>(null);
  const [recDialog, setRecDialog] = useState<RecDialog | null>(null);
  const [recErr, setRecErr] = useState("");
  const railRef = useRef<HTMLDivElement>(null);
  const recRef = useRef<{ stop: () => void } | null>(null);
  const supported = typeof window !== "undefined" && !!((window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition || (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition);
  const activeIds = new Set(tiles.filter((x) => x.speaking).map((x) => Number(x.identity)));

  useEffect(() => { localStorage.setItem(layoutKey, layout); }, [layout]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !recDialog) onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, recDialog]);
  useEffect(() => {
    return () => { try { recRef.current?.stop(); } catch { /* already ended */ } };
  }, []);

  const backfillKey = conv.kind === "r" ? conv.name : "";
  useEffect(() => {
    if (tab !== "transcript" || !backfillKey) return;
    const me = fetch("/api/me").then((r) => r.json());
    void me.then(async (meJ: { activeOrg?: { slug?: string } }) => {
      const org = meJ.activeOrg?.slug;
      if (!org) return;
      const list = await fetch("/api/orgs/" + org + "/workspaces").then((r) => r.json());
      const first = Array.isArray(list) ? list[0] : (list.workspaces ?? [])[0];
      const wsSlug = first?.slug ?? first?.[0]?.slug;
      if (!wsSlug) return;
      const rooms = await fetch("/api/orgs/" + org + "/workspaces/" + wsSlug + "/rooms").then((r) => r.json());
      const arr = Array.isArray(rooms) ? rooms : (rooms.rooms ?? []);
      const room = arr.find((x: { name?: string }) => x.name === backfillKey);
      if (!room?.id) return;
      const lines = await fetch("/api/orgs/" + org + "/workspaces/" + wsSlug + "/rooms/" + room.id + "/transcripts").then((r) => r.json());
      if (Array.isArray(lines?.lines)) setBackfill(lines.lines as { u: number; n: string; x: string; ts: number }[]);
    }).catch(() => {});
  }, [tab, backfillKey]);

  const toggleMic = () => {
    savePrefs({ micOn: !mic });
    if (live) void activeMedia().setMic(!mic);
  };
  const toggleCam = () => {
    savePrefs({ camOn: !cam });
    if (live) void activeMedia().setCam(!cam);
  };
  const toggleShare = () => {
    if (!canShareScreen()) setState({ deviceError: t("share.unsupported") });
    else if (!live) setState({ deviceError: t("share.needCall") });
    else setState({ sharing: true });
  };

  const toggleSTT = () => {
    if (listening) {
      try { recRef.current?.stop(); } catch { /* already ended */ }
      setListening(false);
      setInterim("");
      return;
    }
    const w = window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) return;
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language;
    rec.onresult = (e: { resultIndex: number; results: { length: number; isFinal: boolean; 0: { transcript: string } }[] }) => {
      let interimText = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) {
          const line = (res[0]?.transcript ?? "").trim();
          if (line) session.socket?.send({ t: "tr", text: line }); // the socket serializes; send takes the object
        } else interimText += res[0]?.transcript ?? "";
      }
      setInterim(interimText);
    };
    rec.onend = () => setListening(false);
    rec.start();
    recRef.current = rec;
    setListening(true);
  };

  const openRecordings = async () => {
    const meJ = await fetch("/api/me").then((r) => r.json());
    const org = meJ.activeOrg?.slug;
    if (!org) return;
    const list = await fetch("/api/orgs/" + org + "/workspaces").then((r) => r.json());
    const first = Array.isArray(list) ? list[0] : (list.workspaces ?? [])[0];
    const wsSlug = first?.slug ?? first?.[0]?.slug;
    if (!wsSlug) { setRecErr(t("rec.none")); return; }
    const rooms = await fetch("/api/orgs/" + org + "/workspaces/" + wsSlug + "/rooms").then((r) => r.json());
    const arr = Array.isArray(rooms) ? rooms : (rooms.rooms ?? []);
    const room = arr.find((x: { name?: string }) => x.name === conv.name);
    if (!room?.id) { setRecErr(t("rec.none")); return; }
    const role = meJ.activeOrg?.myRole ?? "";
    setRecDialog({ orgSlug: org, wsSlug, roomId: String(room.id), roomName: conv.name, canModerate: !!room.myPerms?.moderate, canAdmin: role === "owner" || role === "admin" });
  };

  const active = tiles.find((x) => x.speaking);
  const big = (layout === "focus" && pinned !== null ? tiles.find((x) => Number(x.identity) === pinned) : undefined) ?? (layout === "speaker" ? active : undefined) ?? tiles[0];
  const rail = tiles.filter((x) => x !== big);
  const page = (dir: number) => railRef.current?.scrollBy({ left: dir * railRef.current.clientWidth, behavior: "smooth" });
  const label = conv.name;
  const pin = (id: number) => setPinned((p) => (p === id ? null : id));
  const liveLines = transcript.filter((l) => !backfill || !backfill.some((b) => b.ts === l.ts));
  const lines = [...(backfill ?? []), ...liveLines];

  return (
    <div className="meeting" role="dialog" aria-modal="true" aria-label={t("media.meeting")}>
      <header className="meeting-head">
        <span className="meeting-live" role="status"><span className="rec-dot" aria-hidden="true" /> {label}</span>
        <button className={"chip" + (mic ? " on" : "")} aria-pressed={mic} onClick={toggleMic} aria-label={t("media.mute")} title={mic ? t("media.mute") : t("media.unmute")}>{mic ? "🎙" : "🔇"}</button>
        <button className={"chip" + (cam ? " on" : "")} aria-pressed={cam} onClick={toggleCam} aria-label={t("media.camOff")} title={cam ? t("media.camOff") : t("media.camOn")}>🎥</button>
        <button className={"chip" + (sharing ? " on" : "")} aria-pressed={sharing} onClick={toggleShare} aria-label={t("share.expand")} title={t("share.expand")}>🖥</button>
        <button className="chip" onClick={() => void openRecordings()} aria-label={t("rec.open", { room: label })} title={t("rec.open", { room: label })}>⏺</button>
        <div className="meeting-tabs" role="group" aria-label={t("media.meeting")}>
          <button className={"chip" + (tab === "call" ? " on" : "")} aria-pressed={tab === "call"} onClick={() => setTab("call")}>{t("meeting.tab.call")}</button>
          <button className={"chip" + (tab === "transcript" ? " on" : "")} aria-pressed={tab === "transcript"} onClick={() => setTab("transcript")}>{t("meeting.tab.transcript")}</button>
        </div>
        <div className="meeting-layouts" role="group" aria-label={t("media.layout")}>
          {(["media.layout.speaker", "media.layout.grid", "media.layout.focus"] as const).map((key) => (
            <button key={key} className={"chip" + (layout === key.slice(14) ? " on" : "")} aria-pressed={layout === key.slice(14)} onClick={() => setLayout(key.slice(14) as Layout)} aria-label={t(key)} title={t(key)}>{t(key)}</button>
          ))}
        </div>
        <button className="chip" onClick={onClose} aria-label={t("media.closeMeeting")} title={t("media.closeMeeting")}>✕</button>
      </header>
      {err && <p className="bar-error" role="alert">{err}</p>}
      {recErr && <p className="bar-error" role="alert">{recErr}</p>}
      {tab === "transcript" ? (
        <div className="tr-panel">
          <div className="tr-tools">
            <button className={"chip" + (listening ? " on" : "")} onClick={toggleSTT} aria-pressed={listening} disabled={!supported}
              aria-label={listening ? t("media.transcribeStop") : t("media.transcribe")}
              title={supported ? (listening ? t("media.transcribeStop") : t("media.transcribe")) : t("media.transcribeUnsupported")}>
              {listening ? "⏹ " + t("media.transcribeStop") : "🎙 " + t("media.transcribe")}
            </button>
            {!supported && <span className="muted">{t("media.transcribeUnsupported")}</span>}
          </div>
          <ul className="tr-list" aria-label={t("meeting.tab.transcript")}>
            {lines.map((l, i) => (
              <li key={l.ts + "-" + i + "-" + l.u} className={"tr-line" + (activeIds.has(l.u) ? " on" : "") + (l.u === Number(tiles[0]?.identity) && false ? "" : "")}>
                <span className="tr-ava">{(l.n || "?").slice(0, 1).toUpperCase()}</span>
                <span className="tr-body"><b>{l.n}</b> {l.x}</span>
              </li>
            ))}
            {interim && <li className="tr-line interim"><span className="tr-ava">{(tiles[0]?.name ?? "?").slice(0, 1).toUpperCase()}</span><span className="tr-body"><i>{interim}…</i></span></li>}
            {lines.length === 0 && !interim && <li className="muted">{t("meeting.transcriptEmpty")}</li>}
          </ul>
        </div>
      ) : (
        <div className="meeting-stage">
          {layout === "grid" ? (
            <div className="meeting-grid">
              {tiles.map((x) => (
                <div className="gtile" key={x.identity}>
                  <TileView tile={x} />
                  <button className="pin" aria-pressed={pinned === Number(x.identity)} onClick={() => pin(Number(x.identity))} aria-label={t("media.pin")} title={t("media.pin")}>📍</button>
                </div>
              ))}
            </div>
          ) : (
            <div className="meeting-speaker">
              <div className="meeting-big">{big && <TileView tile={big} big={!!big.screen} />}</div>
              <div className="rail-wrap">
                <button className="chip" onClick={() => page(-1)} aria-label={t("media.prevPage")}>‹</button>
                <div className="rail" ref={railRef}>
                  {rail.map((x) => (
                    <div className="gtile" key={x.identity}>
                      <TileView tile={x} />
                      <button className="pin" aria-pressed={layout === "focus" && pinned === Number(x.identity)} onClick={() => pin(Number(x.identity))} aria-label={t("media.pin")} title={t("media.pin")}>📍</button>
                    </div>
                  ))}
                </div>
                <button className="chip" onClick={() => page(1)} aria-label={t("media.nextPage")}>›</button>
              </div>
            </div>
          )}
          <footer className="meeting-foot">
            <MediaBar onEnable={() => { /* consent stays on the office screen */ }} onSettings={onClose} />
          </footer>
        </div>
      )}
      {recDialog && (
        <RoomRecordingsDialog orgSlug={recDialog.orgSlug} wsSlug={recDialog.wsSlug} roomId={recDialog.roomId} roomName={recDialog.roomName}
          canModerate={recDialog.canModerate} canAdmin={recDialog.canAdmin} onClose={() => setRecDialog(null)} />
      )}
    </div>
  );
}

export function VideoDock() {
  const tiles = useSyncExternalStore(media.subscribe, media.getTiles);
  const conv = useStore((s) => s.conv);
  const meetingOpen = useStore((s) => s.meetingOpen);
  const eco = useStore((s) => s.settings.eco);
  const [camPos, setCamPos] = useState<Map<string, Norm>>(new Map());
  const [minimized, setMinimized] = useState(false);
  const [pill, setPill] = useState<{ x: number; y: number } | null>(null);
  // The full meeting view renders as a sibling of the dock inside .meeting-layer (the
  // office viewport never contains meeting video). While it is open, its tile hosts adopt
  // the media-manager video elements (one element, one DOM home), which empties the dock.
  // When it closes, the dock must re-adopt them: bumping this key remounts the dock's tile
  // hosts so their adoption effects run again. Opening does NOT remount, so the meeting
  // view always wins the element while it is open. (Hooks stay above the early return.)
  const [readopt, setReadopt] = useState(0);
  const galleryWasOpen = useRef(false);
  useEffect(() => {
    if (galleryWasOpen.current && !meetingOpen) setReadopt((n) => n + 1);
    galleryWasOpen.current = meetingOpen;
  }, [meetingOpen]);
  const pillDrag = useRef<{ px: number; py: number; x: number; y: number; moved: boolean } | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const drag = useDrag(dockRef, "me", camPos, setCamPos);
  if (!conv || tiles.length === 0) return null;
  const shares = tiles.filter((x) => x.screen);
  const myShare = shares.find((x) => x.local);
  const myCam = tiles.find((x) => x.local && x.cam);
  // my camera rides the shared screen when I share; otherwise it lives in the grid
  const others = tiles.filter((x) => !(myShare && myCam && x.local && x.cam));
  const posStyle = (() => {
    const pos = camPos.get("me") ?? { x: 0.5, y: 0.94 };
    return { left: pos.x * 100 + "%", top: pos.y * 100 + "%", transform: "translate(-50%, -50%)" };
  })();
  const pillPointer = (e: React.PointerEvent) => {
    if (e.type === "pointerdown") {
      pillDrag.current = { px: e.clientX, py: e.clientY, x: pill?.x ?? 16, y: pill?.y ?? window.innerHeight - 120, moved: false };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    const d = pillDrag.current;
    if (!d) return;
    if (e.type === "pointermove") {
      const dx = e.clientX - d.px;
      const dy = e.clientY - d.py;
      if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
      const nx = Math.min(window.innerWidth - 72, Math.max(4, d.x + dx));
      const ny = Math.min(window.innerHeight - 56, Math.max(4, d.y + dy));
      setPill({ x: nx, y: ny });
    } else if (e.type === "pointerup" && !d.moved) {
      setMinimized(false); // a tap (not a drag) restores the grid
      pillDrag.current = null;
    } else if (e.type === "pointercancel" || e.type === "pointerup") {
      pillDrag.current = null;
    }
  };
  return (
    <>
      {meetingOpen && (
        <MeetingGallery tiles={tiles} conv={conv} onClose={() => setState({ meetingOpen: false, meetingSuppress: "r:" + conv.name })} />
      )}
      <section key={readopt} ref={dockRef} className={"dock" + (eco ? " eco" : "")} aria-label={t("chat.conversation")}>
      {shares.map((s) => (
        <ShareView key={"s" + s.identity} tile={s}>
          {myShare && myCam && (
            <div className="cam-dock" style={posStyle}>
              <TileView tile={myCam} drag={drag} />
            </div>
          )}
        </ShareView>
      ))}
      {minimized ? (
        <>
          <button className="chip dock-meet" aria-label={t("media.meeting")} title={t("media.meeting")}
            onClick={() => setState({ meetingOpen: true })}>⛶</button>
          <button
            className="dock-pill"
            style={pill ? { left: pill.x, top: pill.y } : undefined}
            onPointerDown={pillPointer}
            onPointerMove={pillPointer}
            onPointerUp={pillPointer}
            onPointerCancel={pillPointer}
            aria-label={t("media.restore")}
            title={t("media.restore")}
          >
            <UsersIcon /> {others.length}
          </button>
        </>
      ) : (
        <>
          <div className="dock-head">
            <button className="chip dock-meet" aria-label={t("media.meeting")} title={t("media.meeting")}
              onClick={() => setState({ meetingOpen: true })}>⛶ {t("media.meeting")}</button>
            <button className="chip dock-toggle" aria-label={t("media.minimize")} title={t("media.minimize")}
              onClick={() => { setPill(null); setMinimized(true); }}>—</button>
          </div>
          <div className="grid">
            {others.map((x) => (
              <TileView key={x.identity} tile={x} />
            ))}
          </div>
        </>
      )}
    </section>
    </>
  );
}
