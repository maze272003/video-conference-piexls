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
import { SidebarIcon } from "./Icons";
import { RecordingBanner, RecordingIndicator } from "./Recording";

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
  const activeOrg = useStore((s) => s.activeOrg); // org slug for the office-level invite dialog
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"" | "media" | "settings" | "admin" | "keys">("");
  const [drawer, setDrawer] = useState(false);
  const [nav, setNav] = useState(false); // mobile sidebar drawer (< 700px)
  const [inviting, setInviting] = useState(false); // lifted: must render outside the drawer (display:none when closed)

  useEffect(() => {
    if (!host.current) return;
    void session.start(host.current);
    return () => session.stop();
  }, []);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "?" || (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) || document.querySelector(".scrim, .editor")) return;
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

  return (
    <div className={"office" + (editing ? " editing" : "")}>
      <OfficeSidebar drawer={nav} onCloseDrawer={() => setNav(false)} onOpenSettings={() => setDialog("settings")} onOpenInvite={() => setInviting(true)} />
      {nav && <div className="nav-scrim" onClick={() => setNav(false)} aria-hidden="true" />}
      <main className="office-main">
        <div className="stage" ref={host} role="application" aria-label={t("map.label")} />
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
            <button className="btn" onClick={() => setDialog("keys")} aria-label={t("keys.open")} title={t("keys.open")}>?</button>
            <AdminButton onOpen={() => setDialog("admin")} />
            {(role === "admin" || mapEdit) && !editing && <button className="btn" onClick={() => setEditing(true)}>{t("editor.open")}</button>}
            <StatusMenu />
          </div>
          <button className="btn tb-menu" aria-expanded={drawer} aria-controls="tb-drawer" aria-label={t("menu.open")} onClick={() => setDrawer(!drawer)}>☰</button>
        </header>
        <div id="tb-drawer" className={"tb-drawer" + (drawer ? " open" : "")} role="menu" aria-label={t("menu.open")}>
          <button role="menuitem" className="drawer-row" onClick={() => { setDrawer(false); setDialog("keys"); }}>❓ {t("keys.open")}</button>
          <button role="menuitem" className="drawer-row" onClick={() => { setDrawer(false); setDialog("settings"); }}>⚙ {t("settings.title")}</button>
          <AdminButton drawer onOpen={() => { setDrawer(false); setDialog("admin"); }} />
          {(role === "admin" || mapEdit) && !editing && <button role="menuitem" className="drawer-row" onClick={() => { setDrawer(false); setEditing(true); }}>{t("editor.open")}</button>}
          <div className="drawer-status"><StatusMenu drawer /></div>
        </div>
        {announcement && (
          <div className="announce" role="alert">
            <span aria-hidden="true">📣</span> <b>{announcement.name}</b> <span>{announcement.text}</span>
            <button className="btn" onClick={() => setState({ announcement: null })} aria-label={t("announce.dismiss")} title={t("announce.dismiss")}>×</button>
          </div>
        )}
        <RecordingBanner />
        <SidePanel />
        {!editing && <SocialControls />}
        {!editing && <Minimap />}
        {!editing && <TouchPad />}
        {editing && <MapEditor onClose={() => setEditing(false)} />}
        <MediaBar onEnable={() => setDialog("media")} onSettings={() => setDialog("settings")} />
        {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
        {debug && <DebugHud />}
      </main>
      {/* Meeting video layer (docs/decisions/0020): a SIBLING of the office viewport, never a
          child of it. It shares .office-main's grid cell, so its box is the office viewport's
          box by construction — no coordinate or clipping coupling with the tilemap renderer. */}
      <div className="meeting-layer">
        <VideoDock />
        <SpotlightDock />
      </div>
      {dialog === "media" && <MediaDialog onClose={() => setDialog("")} />}
      {inviting && activeOrg && <InviteMembersDialog orgSlug={activeOrg.slug} onClose={() => setInviting(false)} />}
      {dialog === "settings" && <SettingsDialog onClose={() => setDialog("")} />}
      {dialog === "admin" && <AdminDialog onClose={() => setDialog("")} />}
      {dialog === "keys" && <ShortcutsDialog onClose={() => setDialog("")} />}
      {object && <ObjectDialog object={object} onClose={() => setState({ object: null })} />}
      {boardKey && <WhiteboardDialog onClose={() => { session.board({ bk: boardKey, op: "close" }); setState({ boardKey: "" }); }} />}
    </div>
  );
}
