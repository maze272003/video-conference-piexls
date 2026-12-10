import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { media, spotlightMedia, activeMedia, canShareScreen, type MediaManager, type Tile } from "../media/MediaManager";
import { session } from "../session";
import { savePrefs, setState, toast, useStore } from "../store";
import { t } from "../i18n";
import { ArrowLeftIcon, ArrowRightIcon, CamIcon, CamOffIcon, ChatIcon, ExpandIcon, LeaveIcon, MaximizeIcon, MicIcon, MicLinesIcon, MicOffIcon, MinimizeIcon, Pin2Icon, PipIcon, RecIcon, ScreenIcon, ShrinkIcon, StopIcon, UsersIcon, VolumeHighIcon, VolumeLowIcon, VolumeOffIcon, XIcon } from "./Icons";
import { AvatarCanvas } from "./AvatarEditor";
import { RoomRecordingsDialog } from "./Recording";
import { fetchRoomTranscript, resolveRoom } from "./roomLookup";

function Video({ el, mirror }: { el: HTMLVideoElement | null; mirror?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Adoption must be SYNCHRONOUS with the commit (useLayoutEffect, not useEffect): the
  // media element lives in exactly one host at a time, so between a host unmount and its
  // effect re-parenting the element there is a window where the element is detached from
  // the document — with a passive effect that window is one task long and a busy main
  // thread (or a paint) can land inside it: the dock rendered with zero videos for a
  // frame or more exactly when the meeting view closes (the readopt remount deletes the
  // old dock section with the videos inside its hosts; found red under CPU load by the
  // meeting-layer scenario, e2e/scenarios/meeting-layer.mjs step 10). A layout effect
  // closes it: the move happens in the same synchronous commit block, before any paint
  // or interleaved task can observe the empty hosts.
  useLayoutEffect(() => {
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

export function TileView({ tile, big, mgr = media, drag, avatarSize = 1.5 }: { tile: Tile; big?: boolean; mgr?: MediaManager; drag?: React.HTMLAttributes<HTMLElement>; avatarSize?: number }) {
  const roster = useStore((s) => s.roster);
  const myAvatar = useStore((s) => s.myAvatar);
  // the control bar and the participants list read the store's mic (it mirrors LiveKit's
  // isMicrophoneEnabled); the local tile's flag must use the same source or it disagrees
  // with the bar while the publication's isMuted catches up
  const storeMic = useStore((s) => s.mic);
  const p = roster.get(Number(tile.identity));
  const name = p?.n ?? tile.name;
  const av = tile.local ? myAvatar : p?.av;
  const micLive = tile.local ? storeMic : tile.mic;
  const nextVol = tile.vol >= 1 ? 0.5 : tile.vol > 0 ? 0 : 1;
  return (
    <div className={"tile" + (tile.speaking ? " speaking" : "") + (big ? " big" : "")}>
      {big ? <Video el={tile.screen} /> : tile.cam ? <Video el={tile.video} mirror={tile.local} /> : (
        <div className="avatar-fallback">
          {av ? <AvatarCanvas av={av} dir={0} size={avatarSize} /> : name.slice(0, 1).toUpperCase()}
          <span className="cam-note">{t("meeting.cameraOff")}</span>
        </div>
      )}
      <span className={"tag" + (drag ? " grab" : "")} onPointerDown={drag?.onPointerDown} onPointerMove={drag?.onPointerMove} onPointerUp={drag?.onPointerUp} onPointerCancel={drag?.onPointerCancel} onLostPointerCapture={drag?.onLostPointerCapture} title={drag ? t("media.dragTile") : undefined}>
        {tile.local ? t("media.you") : p?.n ?? tile.name}
        {!micLive && !big && <MicOffIcon />}
      </span>
      {!tile.local && !big && (
        <button className="vol" onClick={() => mgr.setVolume(tile.identity, nextVol)} aria-label={t("media.volumeOf", { name, level: Math.round(tile.vol * 100) })} title={t("media.volumeOf", { name, level: Math.round(tile.vol * 100) })}>
          {tile.vol >= 1 ? <VolumeHighIcon size={16} /> : tile.vol > 0 ? <VolumeLowIcon size={16} /> : <VolumeOffIcon size={16} />}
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
        <button className="chip" onClick={() => setFocus(!focus)} aria-pressed={focus} aria-label={focus ? t("share.shrink") : t("share.expand")} title={focus ? t("share.shrink") : t("share.expand")}>{focus ? <ShrinkIcon size={16} /> : <ExpandIcon size={16} />}</button>
        <button className="chip" onClick={fullscreen} aria-label={t("share.fullscreen")} title={t("share.fullscreen")}><MaximizeIcon size={16} /></button>
        {document.pictureInPictureEnabled && <button className="chip" onClick={pip} aria-label={t("share.pip")} title={t("share.pip")}><PipIcon size={16} /></button>}
      </div>
    </div>
  );
}

/** The Teams-style meeting workspace (docs/decisions/0021, roadmap §2.3): a header
 * (live badge, conversation name, call-state pill, layout switcher, back-to-office),
 * a body (stage variants + a participant panel) and a control bar whose buttons perform
 * the real LiveKit operations — mic, camera and screen track toggles, panel switches and
 * an explicit leave (consent withdrawn, server closes the group). Client-only: tiles come
 * from the same conversation the dock renders. */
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

function MeetingWorkspace({ tiles, conv, onClose }: { tiles: Tile[]; conv: { kind: string; name: string; state: string }; onClose: () => void }) {
  const mic = useStore((s) => s.mic);
  const cam = useStore((s) => s.cam);
  const sharing = useStore((s) => s.sharing);
  const roster = useStore((s) => s.roster);
  const live = conv.state === "live";
  const err = useStore((s) => s.deviceError);
  // the server said at join time whether recording exists at all (hello cfg.rec): an
  // unconfigured server never offers the chip — the sidebar entry is gated the same way
  const recAvailable = useStore((s) => s.recAvailable);
  const transcript = useStore((s) => s.transcript);
  // which second surface the body shows next to the stage: the participant panel (default),
  // the live transcript, or neither. The control bar toggles both.
  const [panel, setPanel] = useState<"people" | "transcript" | "none">("people");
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
  // the ‹ › pager only makes sense when the rail actually overflows its box; with a single
  // page (or an empty solo stage) the buttons floated with nothing to page
  const [railPages, setRailPages] = useState(false);
  const railRef = useRef<HTMLDivElement>(null);
  const recRef = useRef<{ stop: () => void } | null>(null);
  const supported = typeof window !== "undefined" && !!((window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition || (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition);
  const activeIds = new Set(tiles.filter((x) => x.speaking).map((x) => Number(x.identity)));

  useEffect(() => { localStorage.setItem(layoutKey, layout); }, [layout]);
  useEffect(() => {
    // Escape closes the meeting workspace only when no dialog owns the layer: Modal
    // overlays render .scrim, and this window listener is registered BEFORE any dialog's
    // (the meeting mounts first), so stopImmediatePropagation in the topmost modal cannot
    // reach it — the .scrim check here is the actual guard (stabilize & secure, task 10).
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !recDialog && !document.querySelector(".scrim")) onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, recDialog]);
  useEffect(() => {
    return () => { try { recRef.current?.stop(); } catch { /* already ended */ } };
  }, []);

  const backfillKey = conv.kind === "r" ? conv.name : "";
  // Transcript backfill (spec: stabilize & secure): the resolution chain — every
  // workspace searched, every r.ok checked, cancellation on panel switch/unmount —
  // lives in roomLookup.ts and is unit-tested there. A failed or late backfill never
  // blocks the live transcript: null keeps rendering live lines only.
  useEffect(() => {
    if (panel !== "transcript" || !backfillKey) return;
    const ctl = new AbortController();
    void fetchRoomTranscript(backfillKey, fetch, ctl.signal)
      .then((lines) => { if (lines) setBackfill(lines); })
      .catch(() => {});
    return () => ctl.abort();
  }, [panel, backfillKey]);
  // a room switch must not keep the previous room's lines on screen while (or after)
  // the new room's backfill resolves — the same late-response class the abort closes
  useEffect(() => { setBackfill(null); }, [backfillKey]);

  const toggleMic = () => {
    savePrefs({ micOn: !mic });
    if (live) void activeMedia().setMic(!mic);
  };
  const toggleCam = () => {
    savePrefs({ camOn: !cam });
    if (live) void activeMedia().setCam(!cam);
  };
  // The share button must perform the real capture (MediaManager.setShare), not just flip
  // a UI flag: the store's `sharing` mirrors what LiveKit reports, it never drives it.
  const toggleShare = () => {
    if (!canShareScreen()) setState({ deviceError: t("share.unsupported") });
    else if (!live) setState({ deviceError: t("share.needCall") });
    else { setState({ shareEnded: false }); void activeMedia().setShare(!sharing); }
  };
  // Leave ends the call for real: consent off tells the server to drop us from the group
  // (which stops every local track via the conv-leave path) and the workspace closes.
  const leave = () => {
    session.setConsent(false);
    toast(t("meeting.left"));
    onClose();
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
    // same hardened resolution as the transcript backfill (roomLookup.ts): every
    // workspace searched, r.ok checked — an org whose room lives outside the first
    // workspace used to be told "no recordings" here
    const ref = await resolveRoom(conv.name, fetch).catch(() => null);
    if (!ref) { setRecErr(t("rec.none")); return; }
    setRecDialog({ orgSlug: ref.orgSlug, wsSlug: ref.wsSlug, roomId: ref.roomId, roomName: ref.roomName,
      canModerate: !!ref.myPerms?.moderate, canAdmin: ref.myRole === "owner" || ref.myRole === "admin" });
  };

  const active = tiles.find((x) => x.speaking);
  const pinnedTile = layout === "focus" && pinned !== null ? tiles.find((x) => Number(x.identity) === pinned) : undefined;
  const sharer = tiles.find((x) => x.screen);
  // a solo meeting (only the local participant, nobody presenting) gets a waiting state
  // instead of one huge camera-off initial on an empty stage
  const solo = tiles.length === 1 && tiles[0].local && !sharer;
  // A live screen share promotes itself to the stage (speaker layout) unless the user has
  // explicitly pinned someone: the share is the meeting's primary content (docs/decisions/
  // 0021, state C). When it ends the previous layout resumes by itself.
  const big = pinnedTile ?? (sharer && pinned === null ? sharer : undefined) ?? (layout === "speaker" ? active : undefined) ?? tiles[0];
  const sharingStage = !!sharer && pinned === null && !pinnedTile;
  // While the share is on stage, the rail keeps every participant — the sharer's tile
  // renders their camera there, so the presenter never loses sight of their own camera.
  const rail = sharingStage ? tiles : tiles.filter((x) => x !== big);
  const gridMode = layout === "grid" && !sharingStage;
  // What the screen actually shows right now: a live share promotes itself to the speaker
  // stage, so the switcher's pressed state must describe the rendering, not a stored wish.
  const renderedLayout: Layout = gridMode ? "grid" : pinnedTile ? "focus" : "speaker";
  const page = (dir: number) => railRef.current?.scrollBy({ left: dir * railRef.current.clientWidth, behavior: "smooth" });
  const label = conv.name;
  const pin = (id: number) => setPinned((p) => (p === id ? null : id));
  const liveLines = transcript.filter((l) => !backfill || !backfill.some((b) => b.ts === l.ts));
  const lines = [...(backfill ?? []), ...liveLines];
  const stateKey = live ? "meeting.live"
    : conv.state === "connecting" ? "meeting.state.connecting"
    : conv.state === "reconnecting" ? "meeting.state.reconnecting"
    : "meeting.state.failed";
  const showPeople = panel === "people";
  const showTranscript = panel === "transcript";
  const shareTitle = !canShareScreen() ? t("share.unsupported") : !live ? t("share.needCall") : sharing ? t("media.stopShare") : t("media.share");

  // rail overflow is measured, not guessed: the pager renders only when scrollWidth exceeds
  // the visible width (a ResizeObserver catches container resizes, the deps remounts)
  useEffect(() => {
    const el = railRef.current;
    if (!el) { setRailPages(false); return; }
    const check = () => setRailPages(el.scrollWidth - el.clientWidth > 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showTranscript, gridMode, rail.length]);

  return (
    // "room" scopes the header-pill suppression and the solo hint: a room conversation
    // repeats the room name in the office header, a proximity conversation does not
    <section className={"meeting" + (conv.kind === "r" ? " room" : "")} role="region" aria-label={t("media.meeting")}>
      <header className="meeting-head">
        <span className="meeting-live" role="status"><span className="rec-dot" aria-hidden="true" /> {label}</span>
        <span className={"pill meeting-state" + (live ? " ok" : conv.state === "failed" ? " bad" : "")} role="status">{t(stateKey)}</span>
        {recAvailable && <button className="chip" onClick={() => void openRecordings()} aria-label={t("rec.open", { room: label })} title={t("rec.open", { room: label })}><RecIcon /></button>}
        <div className="meeting-layouts" role="group" aria-label={t("media.layout")}>
          {(["media.layout.speaker", "media.layout.grid", "media.layout.focus"] as const).map((key) => (
            <button key={key} className={"chip" + (renderedLayout === key.slice(13) ? " on" : "")} aria-pressed={renderedLayout === key.slice(13)} onClick={() => setLayout(key.slice(13) as Layout)} aria-label={t(key)} title={t(key)}>{t(key)}</button>
          ))}
        </div>
        <button className="chip" onClick={onClose} aria-label={t("media.closeMeeting")} title={t("media.closeMeeting")}><XIcon size={16} /> {t("media.closeMeeting")}</button>
      </header>
      {err && <p className="bar-error" role="alert">{err}</p>}
      {recErr && <p className="bar-error" role="alert">{recErr}</p>}
      <div className={"meeting-body" + (showPeople ? " with-people" : "")}>
        {showTranscript ? (
          <div className="tr-panel">
            <div className="tr-tools">
              <button className={"chip" + (listening ? " on" : "")} onClick={toggleSTT} aria-pressed={listening} disabled={!supported}
                aria-label={listening ? t("media.transcribeStop") : t("media.transcribe")}
                title={supported ? (listening ? t("media.transcribeStop") : t("media.transcribe")) : t("media.transcribeUnsupported")}>
                {listening ? <><StopIcon size={16} /> {t("media.transcribeStop")}</> : <><MicLinesIcon size={16} /> {t("media.transcribe")}</>}
              </button>
              {!supported && <span className="muted">{t("media.transcribeUnsupported")}</span>}
            </div>
            <ul className="tr-list" aria-label={t("meeting.tab.transcript")}>
              {lines.map((l, i) => (
                <li key={l.ts + "-" + i + "-" + l.u} className={"tr-line" + (activeIds.has(l.u) ? " on" : "")}>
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
            {solo ? (
              <div className="meeting-solo">
                <div className="solo-tile"><TileView tile={tiles[0]} avatarSize={2} /></div>
                <p className="solo-title" role="status">{t("meeting.waiting")}</p>
                {conv.kind === "r" && <p className="solo-hint">{t("meeting.soloHint", { room: label })}</p>}
              </div>
            ) : gridMode ? (
              <div className="meeting-grid">
                {tiles.map((x) => (
                  <div className="gtile" key={x.identity}>
                    <TileView tile={x} />
                    <button className="pin" aria-pressed={pinned === Number(x.identity)} onClick={() => pin(Number(x.identity))} aria-label={t("media.pin")} title={t("media.pin")}><Pin2Icon size={16} /></button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="meeting-speaker">
                <div className="meeting-big">{big && <TileView tile={big} big={!!big.screen} avatarSize={2.5} />}</div>
                {rail.length > 0 && (
                <div className="rail-wrap">
                  {railPages && <button className="chip" onClick={() => page(-1)} aria-label={t("media.prevPage")} title={t("media.prevPage")}><ArrowLeftIcon size={16} /></button>}
                  <div className="rail" ref={railRef}>
                    {rail.map((x) => (
                      <div className="gtile" key={x.identity}>
                        <TileView tile={x} avatarSize={1} />
                        <button className="pin" aria-pressed={layout === "focus" && pinned === Number(x.identity)} onClick={() => pin(Number(x.identity))} aria-label={t("media.pin")} title={t("media.pin")}><Pin2Icon size={16} /></button>
                      </div>
                    ))}
                  </div>
                  {railPages && <button className="chip" onClick={() => page(1)} aria-label={t("media.nextPage")} title={t("media.nextPage")}><ArrowRightIcon size={16} /></button>}
                </div>
                )}
              </div>
            )}
          </div>
        )}
        {showPeople && (
          <aside className="meeting-people" aria-label={t("meeting.participants", { n: tiles.length })}>
            <h3>{t("meeting.participants", { n: tiles.length })}</h3>
            <ul>
              {tiles.map((tile) => {
                const name = roster.get(Number(tile.identity))?.n ?? tile.name;
                return (
                  <li key={tile.identity} className={"mp-row" + (tile.speaking ? " speaking" : "")}>
                    <span className="mp-ava" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
                    <span className="mp-name">{name}{tile.local && <em>{t("media.you")}</em>}</span>
                    <span className="mp-flags">
                      {tile.screen && <span className="screen" title={t("media.sharing", { name })}><ScreenIcon /></span>}
                      {(tile.local ? !mic : !tile.mic) && <span title={t("media.mute")}><MicOffIcon /></span>}
                      {!tile.cam && <span title={t("meeting.cameraOff")}><CamOffIcon /></span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </aside>
        )}
      </div>
      <footer className="meeting-controls">
        <div className="bar-row" role="toolbar" aria-label={t("media.meeting")}>
          <button className={"round" + (mic ? "" : " off")} onClick={toggleMic} aria-pressed={mic} aria-label={mic ? t("media.mute") : t("media.unmute")} title={mic ? t("media.mute") : t("media.unmute")}>{mic ? <MicIcon /> : <MicOffIcon />}</button>
          <button className={"round" + (cam ? "" : " off")} onClick={toggleCam} aria-pressed={cam} aria-label={cam ? t("media.camOff") : t("media.camOn")} title={cam ? t("media.camOff") : t("media.camOn")}>{cam ? <CamIcon /> : <CamOffIcon />}</button>
          {/* aria-disabled keeps the button focusable so it can say why sharing is not possible */}
          <button className={"round" + (sharing ? " on" : "")} aria-disabled={!live || !canShareScreen()} onClick={toggleShare} aria-pressed={sharing} aria-label={sharing ? t("media.stopShare") : t("media.share")} title={shareTitle}><ScreenIcon /></button>
          <button className={"round" + (showPeople ? " on" : "")} onClick={() => setPanel(showPeople ? "none" : "people")} aria-pressed={showPeople} aria-label={t("meeting.participants", { n: tiles.length })} title={t("meeting.participants", { n: tiles.length })}><UsersIcon /></button>
          <button className={"round" + (showTranscript ? " on" : "")} onClick={() => setPanel(showTranscript ? "none" : "transcript")} aria-pressed={showTranscript} aria-label={t("meeting.tab.transcript")} title={t("meeting.tab.transcript")}><ChatIcon /></button>
          <button className="round danger" onClick={leave} aria-label={t("meeting.leave")} title={t("meeting.leave")}><LeaveIcon /></button>
        </div>
      </footer>
      {recDialog && (
        <RoomRecordingsDialog orgSlug={recDialog.orgSlug} wsSlug={recDialog.wsSlug} roomId={recDialog.roomId} roomName={recDialog.roomName}
          canModerate={recDialog.canModerate} canAdmin={recDialog.canAdmin} onClose={() => setRecDialog(null)} />
      )}
    </section>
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
  // The full meeting workspace renders as a sibling of the dock inside .meeting-layer (the
  // office viewport never contains meeting video). While it is open the dock does not
  // render at all: the workspace owns the one media element per track, so a newly
  // published track (a screen share, a republished camera) can never be adopted out of the
  // stage by a hidden host mounting later — the dock's ShareView used to steal exactly
  // that element (found red by the meeting-layer scenario). When the workspace closes, the
  // dock mounts and its adoption effects run again; bumping the key on close keeps that
  // re-adoption explicit. (Hooks stay above the early return.)
  const [readopt, setReadopt] = useState(0);
  const galleryWasOpen = useRef(false);
  useEffect(() => {
    if (galleryWasOpen.current && !meetingOpen) setReadopt((n) => n + 1);
    galleryWasOpen.current = meetingOpen;
  }, [meetingOpen]);
  const pillDrag = useRef<{ px: number; py: number; x: number; y: number; moved: boolean } | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const dockRo = useRef<ResizeObserver | null>(null);
  const drag = useDrag(dockRef, "me", camPos, setCamPos);
  // Publish the dock's live height as --dock-h on the root element: during a conversation the
  // emote tray stacks below the video dock (ui-refresh #11 — .dock-meet ∩ first emote button
  // == 0), and CSS cannot read the dock's dynamic height any other way. The callback fires on
  // every dock remount (the meeting workspace replaces the dock while it is open, and
  // key={readopt} re-keys the section on close); unmount clears the variable again.
  const setDockEl = useCallback((el: HTMLDivElement | null) => {
    dockRef.current = el;
    dockRo.current?.disconnect();
    dockRo.current = null;
    document.documentElement.style.removeProperty("--dock-h");
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      document.documentElement.style.setProperty("--dock-h", Math.round(el.getBoundingClientRect().height) + "px");
    });
    ro.observe(el);
    dockRo.current = ro;
  }, []);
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
        <MeetingWorkspace tiles={tiles} conv={conv} onClose={() => setState({ meetingOpen: false, meetingSuppress: "r:" + conv.name })} />
      )}
      {!meetingOpen && (
        <section key={readopt} ref={setDockEl} className={"dock" + (eco ? " eco" : "")} aria-label={t("chat.conversation")}>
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
              onClick={() => setState({ meetingOpen: true })}><MaximizeIcon size={16} /></button>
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
                onClick={() => setState({ meetingOpen: true })}><MaximizeIcon size={16} /> {t("media.meeting")}</button>
              <button className="chip dock-toggle" aria-label={t("media.minimize")} title={t("media.minimize")}
                onClick={() => { setPill(null); setMinimized(true); }}><MinimizeIcon size={16} /></button>
            </div>
            <div className="grid">
              {others.map((x) => (
                <TileView key={x.identity} tile={x} avatarSize={1} />
              ))}
            </div>
          </>
        )}
        </section>
      )}
    </>
  );
}
