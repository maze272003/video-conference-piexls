import { useEffect, useRef, useState } from "react";
import { session } from "../session";
import { setState, useStore } from "../store";
import { OrgSwitcher } from "./OrgSwitcher";
import { NotificationBell } from "./Notifications";
import { t } from "../i18n";
import { SidePanel } from "./SidePanel";
import { MediaBar } from "./MediaBar";
import { VideoDock, SpotlightDock } from "./VideoDock";
import { MediaDialog } from "./MediaDialog";
import { SettingsDialog } from "./SettingsDialog";
import { DebugHud } from "./DebugHud";
import { StatusMenu } from "./StatusMenu";
import { MapEditor } from "./MapEditor";
import { AdminButton, AdminDialog } from "./AdminDialog";
import { SocialControls } from "./SocialControls";
import { ObjectDialog } from "./ObjectDialog";
import { WhiteboardDialog } from "./WhiteboardDialog";
import { Minimap } from "./Minimap";
import { TouchPad } from "./TouchPad";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { OfficeSidebar } from "./OfficeSidebar";
import { InviteMembersDialog } from "./InviteMembersDialog";
import { SidebarIcon, MenuIcon, HelpIcon, SettingsIcon, BellIcon, XIcon } from "./Icons";
import { RecordingBanner, RecordingIndicator } from "./Recording";
import { CrashProbe } from "./CrashProbe";
import { ErrorBoundary } from "./ErrorBoundary";

export function OfficeScreen() {
  const host = useRef<HTMLDivElement>(null);
  const conn = useStore((s) => s.conn);
  const office = useStore((s) => s.office);
  const area = useStore((s) => s.currentArea);
  const toastMsg = useStore((s) => s.toast);
  const debug = useStore((s) => s.settings.debug);
  const role = useStore((s) => s.role);
  const mapEdit = useStore((s) => s.mapEdit);
  const object = useStore((s) => s.object);
  const boardKey = useStore((s) => s.boardKey);
  const demo = useStore((s) => s.demo);
  const announcement = useStore((s) => s.announcement);
  const updateAvailable = useStore((s) => s.updateAvailable);
  const activeOrg = useStore((s) => s.activeOrg); // org slug for the office-level invite dialog
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"" | "media" | "settings" | "admin" | "keys">("");
  const [drawer, setDrawer] = useState(false);
  const [nav, setNav] = useState(false); // mobile sidebar drawer (< 700px)
  const [inviting, setInviting] = useState(false); // lifted: must render outside the drawer (display:none when closed)
  const menuBtn = useRef<HTMLButtonElement>(null); // the ☰ toggle: Escape returns focus to it

  useEffect(() => {
    if (!host.current) return;
    void session.start(host.current);
    return () => session.stop();
  }, []);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "?" || (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) || document.querySelector(".scrim, .editor, .meeting")) return;
      setDialog("keys");
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  useEffect(() => {
    if (!announcement) return;
    const timer = window.setTimeout(() => setState({ announcement: null }), 60000);
    return () => clearTimeout(timer);
  }, [announcement]);

  useEffect(() => {
    if (!drawer) return;
    // the header drawer follows the same dismissal contract as the status menu (ui-refresh #5):
    // a pointerdown outside it (the ☰ toggle counts as inside, so its own click still toggles),
    // Escape wherever focus is, and any dialog taking the layer (tilework:modal-open)
    const down = (e: PointerEvent) => {
      const el = document.getElementById("tb-drawer");
      if (el?.contains(e.target as Node) || menuBtn.current?.contains(e.target as Node)) return;
      setDrawer(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setDrawer(false);
      menuBtn.current?.focus(); // focus returns to the toggle, wherever it was in the drawer
    };
    const modalOpen = () => setDrawer(false);
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("tilework:modal-open", modalOpen);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
      window.removeEventListener("tilework:modal-open", modalOpen);
    };
  }, [drawer]);

  return (
    <div className={"office" + (editing ? " editing" : "")}>
      <a href="#game-canvas" className="skip-link">{t("aria.skipCanvas")}</a>
      {/* Crash containment (stabilize & secure, task 9): every React-UI region runs inside
          an ErrorBoundary; the Pixi host below stays OUTSIDE them (hard constraint: nothing
          may ever be mounted between React and the host div, and a dialog crash must never
          unmount the running world — invariant 7). ErrorBoundary renders no DOM node, so
          the DOM structure is unchanged. */}
      <ErrorBoundary>
        <OfficeSidebar drawer={nav} onCloseDrawer={() => setNav(false)} onOpenSettings={() => setDialog("settings")} onOpenInvite={() => setInviting(true)} />
        {nav && <div className="nav-scrim" onClick={() => setNav(false)} aria-hidden="true" />}
        {/* The office header is an in-flow grid row above the viewport (docs/decisions/0021):
            room name, connection, status and office actions live here in every state, so the
            meeting workspace can never paint over or interleave with them. */}
        <header className="topbar">
        <button className="btn tb-nav" aria-label={t("nav.openMenu")} aria-expanded={nav} aria-controls="office-sidebar" onClick={() => setNav(!nav)}>
          <SidebarIcon />
        </button>
        <OrgSwitcher />
        <NotificationBell />
        <strong className="brand">{office || t("app.name")}</strong>
        {area && <span className="pill">{area}</span>}
        <RecordingIndicator />
        {demo && <span className="pill" title={t("demo.reset", { time: new Date(demo.nextReset * 1000).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" }) })}>{t("demo.pill")}</span>}
        {conn !== "open" && conn !== "connecting" && <span className="pill warn" role="status">{conn === "replaced" ? t("conn.replaced") : t("conn.reconnecting")}</span>}
        <span className="spacer" />
        <div className="tb-actions">
          <button className="btn" onClick={() => setDialog("keys")} aria-label={t("keys.open")} title={t("keys.open")}><HelpIcon size={18} /></button>
          <AdminButton onOpen={() => setDialog("admin")} />
          {(role === "admin" || mapEdit) && !editing && <button className="btn" onClick={() => setEditing(true)}>{t("editor.open")}</button>}
          <StatusMenu />
        </div>
        <button ref={menuBtn} className="btn tb-menu" aria-expanded={drawer} aria-controls="tb-drawer" aria-label={t("menu.open")} onClick={() => setDrawer(!drawer)}><MenuIcon /></button>
        {/* The phone drawer lives INSIDE the header: position:absolute top:100% anchors it
            below the header (correct however tall the wrapping header renders) and keeps it
            in the header's stacking context, painting above the meeting workspace. As a
            child of .office it resolved top:100% against the whole office and landed off-screen. */}
        <div id="tb-drawer" className={"tb-drawer" + (drawer ? " open" : "")} role="menu" aria-label={t("menu.open")}>
          <button role="menuitem" className="drawer-row" onClick={() => { setDrawer(false); setDialog("keys"); }}><HelpIcon size={18} /> {t("keys.open")}</button>
          <button role="menuitem" className="drawer-row" onClick={() => { setDrawer(false); setDialog("settings"); }}><SettingsIcon size={18} /> {t("settings.title")}</button>
          <AdminButton drawer onOpen={() => { setDrawer(false); setDialog("admin"); }} />
          {(role === "admin" || mapEdit) && !editing && <button role="menuitem" className="drawer-row" onClick={() => { setDrawer(false); setEditing(true); }}>{t("editor.open")}</button>}
          <div className="drawer-status"><StatusMenu drawer /></div>
        </div>
        </header>
      </ErrorBoundary>
      <main className="office-main">
        {/* The one unwrapped element in this file: Pixi owns it (session.start mounts the
            world here). A crash in any sibling region must never tear it down. */}
        <div className="stage" id="game-canvas" ref={host} role="application" aria-label={t("map.label")} />
        <ErrorBoundary>
          <SidePanel />
          {!editing && <SocialControls />}
          {!editing && <Minimap />}
          {!editing && <TouchPad />}
          {editing && <MapEditor onClose={() => setEditing(false)} />}
          <MediaBar onEnable={() => setDialog("media")} onSettings={() => setDialog("settings")} />
          {debug && <DebugHud />}
        </ErrorBoundary>
      </main>
      <ErrorBoundary>
        {/* Meeting video layer (docs/decisions/0020 + 0021): a SIBLING of the office viewport,
            never a child of it. It shares the viewport's grid cell (row 2, strictly below the
            in-flow header), so its box is the office viewport's box by construction — no
            coordinate or clipping coupling with the tilemap renderer and no overlap with the
            office header's controls. */}
        <div className="meeting-layer">
          <VideoDock />
          <SpotlightDock />
        </div>
        {/* Transient notifications (admin announcements, recording state, toasts): a third
            sibling in the viewport's grid cell, painted above both workspaces (z 32 < header
            41 / drawer 40) so an open call never hides them — the same sibling-layer pattern
            as the meeting layer, no coupling with the tilemap renderer. */}
        <div className="office-overlays">
          {updateAvailable && (
            <div className="update-banner" role="status">
              <span>{t("update.available")}</span>
              <button className="primary" onClick={() => location.reload()}>{t("update.refresh")}</button>
              <button className="btn" aria-label={t("update.dismiss")} title={t("update.dismiss")} onClick={() => session.dismissUpdate()}><XIcon size={18} /></button>
            </div>
          )}
          {announcement && (
            <div className="announce" role="alert">
              <span aria-hidden="true"><BellIcon size={16} /></span> <b>{announcement.name}</b> <span>{announcement.text}</span>
              <button className="btn" onClick={() => setState({ announcement: null })} aria-label={t("announce.dismiss")} title={t("announce.dismiss")}><XIcon size={18} /></button>
            </div>
          )}
          <RecordingBanner />
          {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
        </div>
        {new URLSearchParams(location.search).get("crash") === "1" && <CrashProbe />}
        {dialog === "media" && <MediaDialog onClose={() => setDialog("")} />}
        {inviting && activeOrg && <InviteMembersDialog orgSlug={activeOrg.slug} onClose={() => setInviting(false)} />}
        {dialog === "settings" && <SettingsDialog onClose={() => setDialog("")} />}
        {dialog === "admin" && <AdminDialog onClose={() => setDialog("")} />}
        {dialog === "keys" && <ShortcutsDialog onClose={() => setDialog("")} />}
        {object && <ObjectDialog object={object} onClose={() => setState({ object: null })} />}
        {boardKey && <WhiteboardDialog onClose={() => { session.board({ bk: boardKey, op: "close" }); setState({ boardKey: "" }); }} />}
      </ErrorBoundary>
    </div>
  );
}
