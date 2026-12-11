import { useEffect, useRef, useState } from "react";
import type { Area, MapData } from "../net/protocol";
import { clearDashNav, getState, saveSettings, setDashNav, setNavExpanded, setState, toast, useStore, type TeamSummary, type WorkspaceSummary } from "../store";
import { session } from "../session";
import { t, type Key } from "../i18n";
import { OrgSwitcher } from "./OrgSwitcher";
import { loadRooms, loadTeamMembers, useOrgDirectory } from "./useOrgDirectory";
import { MemberDirectory } from "./MemberDirectory";
import { ArrowLeftIcon, ArrowRightIcon, BuildingIcon, CamIcon, DoorIcon, GearIcon, LockIcon, MailIcon, RecIcon, UsersIcon } from "./Icons";
import { RoomRecordingsDialog } from "./Recording";
import type { DirRoom } from "../store";

/** Walk-to target: the area's center tile, falling back to a spiral (first inside the area,
 *  then a bounded map-wide scan — spec §2.3). The server still path-finds and rejects
 *  unreachable or locked targets. */
function walkTarget(map: MapData, a: Area): { x: number; y: number } {
  const cx = a.x + (a.w >> 1);
  const cy = a.y + (a.h >> 1);
  const solidAt = (x: number, y: number) => map.solid[y]?.[x] === "1";
  if (!solidAt(cx, cy)) return { x: cx, y: cy };
  for (let r = 1; r <= Math.max(a.w, a.h, 20); r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        const inArea = x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h;
        const inMap = x >= 0 && x < map.w && y >= 0 && y < map.h;
        if (!inArea && (r > Math.max(a.w, a.h) ? !inMap : true)) continue;
        if (!solidAt(x, y)) return { x, y };
      }
    }
  }
  return { x: cx, y: cy };
}

function Section(props: { id: string; title: React.ReactNode; icon?: React.ReactNode; expanded?: boolean; onToggle?: () => void; children: React.ReactNode }) {
  const bodyId = "sec-" + props.id;
  const head = props.onToggle ? (
    <button className="sb-sec-btn" aria-expanded={props.expanded} aria-controls={bodyId} onClick={props.onToggle}>
      <span className="sb-chev" aria-hidden="true">{props.expanded ? "▾" : "▸"}</span>
      {props.icon}
      <span className="sb-sec-title">{props.title}</span>
    </button>
  ) : (
    <span className="sb-sec-btn static">
      {props.icon}
      <span className="sb-sec-title">{props.title}</span>
    </span>
  );
  return (
    <div className="sb-section">
      <div className="sb-sec-head">{head}</div>
      {(props.onToggle ? props.expanded : true) && (
        <div className="sb-sec-body" id={bodyId}>
          {props.children}
        </div>
      )}
    </div>
  );
}

/** Live rooms of the workspace the session is in. Owns the movement-driven subscriptions
 *  (areaCounts ticks on every crossing) so the rest of the tree does not re-render for it. */
function CurrentOffice({ onDone }: { onDone: () => void }) {
  const office = useStore((s) => s.office);
  const area = useStore((s) => s.currentArea);
  const areaCounts = useStore((s) => s.areaCounts);
  const areaCallCounts = useStore((s) => s.areaCallCounts);
  const lockedIds = useStore((s) => s.locked);
  const map = session.view?.currentMap();
  const liveRooms = (map?.areas ?? []).map((a: Area, index: number) => ({ a, index })).filter(({ a }) => a.kind === "room");
  return (
    <Section id="current" title={office || t("nav.currentOffice")} icon={<DoorIcon />}>
      <ul className="sb-list">
        {liveRooms.map(({ a, index }) => {
          const locked = lockedIds.includes(index);
          const count = areaCounts[index] ?? 0;
          const live = (areaCallCounts[index] ?? 0) > 0;
          const current = a.name === area;
          return (
            <li key={index}>
              <button
                className={"sb-item" + (current ? " on" : "")}
                aria-current={current || undefined}
                aria-label={(locked || live)
                  ? `${a.name} — ${locked ? t("room.locked") : ""}${locked && live ? " — " : ""}${live ? t("room.live") : ""}`.replace(/ — $/, "")
                  : a.name}
                onClick={() => {
                  if (map) {
                    const tt = walkTarget(map, a);
                    session.walkTo(tt.x, tt.y);
                  }
                  onDone();
                }}
              >
                <DoorIcon />
                <span className="sb-label">
                  <span className="mb-name">{a.name}</span>
                  <span className="mb-meta">
                    {count > 0 ? t("room.occupancy", { n: count }) : t("sidebar.empty")}
                    {live ? <>{" · "}<span className="live-flag"><CamIcon /></span><span className="sr-only">{t("room.live")}</span></> : null}
                    {locked ? <>{" · "}<LockIcon size={16} /></> : null}
                  </span>
                </span>
                {current && <span className="sb-tag">{t("nav.currentTag")}</span>}
              </button>
            </li>
          );
        })}
        {liveRooms.length === 0 && <li><span className="sb-note muted">{t("nav.emptyRooms")}</span></li>}
      </ul>
    </Section>
  );
}

/** A workspace row in the tree: expands into its room directory (lazy, point-in-time),
 *  with an explicit Enter affordance — expanding never enters, clicking a row never enters. */
function WorkspaceBlock(props: { orgSlug: string; ws: WorkspaceSummary; isCurrent: boolean; onEnter: (slug: string) => void }) {
  const rooms = useStore((s) => s.dir?.rooms[props.ws.id] ?? null);
  const failed = useStore((s) => !!s.dir?.roomFailed[props.ws.id]);
  const [open, setOpen] = useState(false);
  const [recRoom, setRecRoom] = useState<DirRoom | null>(null);
  const recAvailable = useStore((s) => s.recAvailable);
  const canAdmin = useStore((s) => s.activeOrg?.myRole === "owner" || s.activeOrg?.myRole === "admin");
  const bodyId = "ws-" + props.ws.id;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) loadRooms(props.orgSlug, props.ws.slug, props.ws.id);
  };
  return (
    <div className="sb-ws">
      <button className="sb-item" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
        <span className="sb-chev" aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span className="sb-label">
          <span className="mb-name">{props.ws.name}</span>
          <span className="mb-meta">
            {props.isCurrent && <span className="sb-tag">{t("nav.currentTag")}</span>}
            {props.ws.archived && <span className="sb-tag">{t("room.archived")}</span>}
          </span>
        </span>
      </button>
      {open && (
        <div className="sb-rooms" id={bodyId}>
          {rooms === null && <p className="sb-note muted">{t("admin.loading")}</p>}
          {rooms !== null && rooms.length === 0 && !failed && <p className="sb-note muted">{t("nav.emptyRooms")}</p>}
          {failed && (
            <button className="sb-note sb-retry" role="alert" onClick={() => loadRooms(props.orgSlug, props.ws.slug, props.ws.id)}>
              {t("nav.loadError")} · {t("nav.retry")}
            </button>
          )}
          <ul className="sb-list">
            {(rooms ?? []).map((r) => (
              <li key={r.id}>
                <span className={"sb-item static" + (r.archived ? " archived" : "")}>
                  <DoorIcon />
                  <span className="sb-label">
                    <span className="mb-name">{r.name}</span>
                    <span className="mb-meta">
                      {typeof r.occupancy === "number" ? (r.occupancy > 0 ? t("room.occupancy", { n: r.occupancy }) : t("sidebar.empty")) : ""}
                      {r.myPerms && !r.myPerms.view && <span role="img" aria-label={t("room.locked")}><LockIcon size={16} /></span>}
                      {r.myPerms?.moderate ? ` · ${t("room.moderatorBadge")}` : ""}
                    </span>
                  </span>
                  {recAvailable && (r.myPerms?.view || canAdmin) && !r.archived && (
                    <button className="sb-act" aria-label={t("rec.open", { room: r.name })} title={t("rec.open", { room: r.name })} onClick={() => setRecRoom(r)}>
                      <RecIcon />
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {recRoom && (
            <RoomRecordingsDialog orgSlug={props.orgSlug} wsSlug={props.ws.slug} roomId={recRoom.id} roomName={recRoom.name}
              canModerate={!!recRoom.myPerms?.moderate} canAdmin={canAdmin} onClose={() => setRecRoom(null)} />
          )}
          {props.isCurrent ? (
            <span className="sb-note muted">{t("nav.here")}</span>
          ) : (
            <button className="sb-item sb-enter" onClick={() => props.onEnter(props.ws.slug)}>{t("nav.enterWs")}</button>
          )}
        </div>
      )}
    </div>
  );
}

function TeamMembers({ orgSlug, teamSlug }: { orgSlug: string; teamSlug: string }) {
  const members = useStore((s) => s.dir?.teamMembers[teamSlug] ?? null);
  const failed = useStore((s) => !!s.dir?.teamMembersFailed[teamSlug]);
  const known = useStore((s) => !!s.dir && s.dir.orgSlug === orgSlug && teamSlug in s.dir.teamMembers);
  useEffect(() => {
    if (!known) loadTeamMembers(orgSlug, teamSlug); // persisted-expanded rows load on mount too
  }, [known]);
  const roleKey = (r: string): Key => (r === "owner" ? "team.role.owner" : r === "admin" ? "team.role.admin" : "team.role.member");
  if (members === null) return <p className="sb-note muted">{t("admin.loading")}</p>;
  if (failed) return (
    <button className="sb-note sb-retry" role="alert" onClick={() => loadTeamMembers(orgSlug, teamSlug)}>
      {t("nav.loadError")} · {t("nav.retry")}
    </button>
  );
  if (members !== null && members.length === 0) return <p className="sb-note muted">{t("team.noMembers")}</p>;
  return (
    <ul className="sb-list">
      {(members ?? []).map((m) => (
        <li key={m.userId}>
          <span className="sb-item static">
            <span className="mb-ava" aria-hidden="true">{m.name.slice(0, 1).toUpperCase()}</span>
            <span className="sb-label">
              <span className="mb-name">{m.name}</span>
              <span className="mb-meta">{t(roleKey(m.role))}</span>
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The left office sidebar: org switcher, CURRENT OFFICE, organization nav, teams,
 *  org-wide workspaces, member directory, invite/profile actions. */
export function OfficeSidebar(props: { drawer: boolean; onCloseDrawer: () => void; onOpenSettings: () => void; onOpenInvite: () => void }) {
  const activeOrg = useStore((s) => s.activeOrg);
  const rail = useStore((s) => s.settings.sidebarRail);
  const navExpanded = useStore((s) => s.navExpanded);
  // narrow selectors (spec §8): each section subscribes to the slice it renders, guarded
  // by org slug so a stale directory from another org/account can never paint
  const teams = useStore((s) => (s.dir && s.dir.orgSlug === s.activeOrg?.slug ? s.dir.teams : null));
  const teamsFailed = useStore((s) => !!(s.dir && s.dir.orgSlug === s.activeOrg?.slug && s.dir.teamsFailed));
  const workspaces = useStore((s) => (s.dir && s.dir.orgSlug === s.activeOrg?.slug ? s.dir.workspaces : null));
  const wsFailed = useStore((s) => !!(s.dir && s.dir.orgSlug === s.activeOrg?.slug && s.dir.wsFailed));
  const presence = useStore((s) => (s.dir && s.dir.orgSlug === s.activeOrg?.slug ? s.dir.presence : null));
  const ref = useRef<HTMLElement>(null);
  const [attempt, setAttempt] = useState(0);

  const slug = activeOrg?.slug ?? "";
  const role = activeOrg?.myRole ?? "member";
  const guest = !activeOrg || role === "guest";
  const canManage = role === "owner" || role === "admin";
  useOrgDirectory(slug, guest ? "guest" : role, attempt);

  // Mobile drawer: dialog semantics — focus in, trap Tab, Escape closes, focus restored.
  useEffect(() => {
    if (!props.drawer) return;
    const aside = ref.current;
    const prev = document.activeElement as HTMLElement | null;
    aside?.querySelector<HTMLElement>("button")?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        props.onCloseDrawer();
        return;
      }
      if (e.key !== "Tab" || !aside) return;
      const items = [...aside.querySelectorAll<HTMLElement>("button:not([disabled]), input")];
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !aside.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !aside.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", k);
    return () => {
      window.removeEventListener("keydown", k);
      prev?.focus?.();
    };
    // the drawer's lifecycle is the effect's scope; onCloseDrawer is stable per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.drawer]);

  const expanded = Object.prototype.hasOwnProperty.call(navExpanded, slug)
    ? (navExpanded[slug] ?? [])
    : ["org", "teams", "ows", "members"]; // first visit: every section starts open
  const isOpen = (id: string) => expanded.includes(id);
  const toggle = (id: string) => {
    setNavExpanded(slug, isOpen(id) ? expanded.filter((x) => x !== id) : [...expanded, id]);
  };

  const navTo = (url: string) => {
    const go = () => {
      if (location.pathname + location.hash !== url) history.pushState(null, "", url); // no duplicate history entries
      setDashNav(true);
      setState({ phase: "org" });
      props.onCloseDrawer();
    };
    if (getState().conv && !window.confirm(t("nav.leaveConfirm"))) return;
    go();
  };

  const enterBusy = useRef(false);
  const enterWs = (wsSlug: string) => {
    if (enterBusy.current) return;
    if (getState().conv && !window.confirm(t("nav.enterConfirm"))) return;
    enterBusy.current = true;
    void (async () => {
      const r = await fetch(`/api/orgs/${slug}/workspaces/${wsSlug}/enter`, { method: "POST" }).catch(() => null);
      if (r && r.ok) {
        clearDashNav();
        location.reload(); // full reset: no stale world state across workspaces (existing behavior)
      } else {
        enterBusy.current = false;
        toast(t("org.enterError"));
      }
    })();
    props.onCloseDrawer();
  };

  const teamsAll = teams ?? [];
  const orgWide = (workspaces ?? []).filter((w) => w.access === "org" || !w.teamId);
  const teamWorkspaces = (tm: TeamSummary) => (workspaces ?? []).filter((w) => !(w.access === "org" || !w.teamId) && w.teamId === tm.id);
  // "Current" marking in the tree: name match, marked only when unambiguous (§2.3).
  const nameMatches = officeName() ? (workspaces ?? []).filter((w) => w.name === officeName()).length : 0;
  const isCurrentRow = (w: WorkspaceSummary) => nameMatches === 1 && w.name === officeName();
  const onlineCount = (presence ?? []).filter((p) => p.status === "available" || p.status === "busy").length;
  const retry = () => setAttempt((a) => a + 1);

  return (
    <aside
      ref={ref}
      id="office-sidebar"
      className={"office-sidebar" + (rail ? " rail" : "") + (props.drawer ? " open" : "")}
      aria-label={t("nav.landmark")}
      role={props.drawer ? "dialog" : undefined}
      aria-modal={props.drawer || undefined}
    >
      <div className="sb-head">
        <h1 className="vh">{officeName() || t("app.name")}</h1>
        <OrgSwitcher />
      </div>
      <div className="sb-scroll">
        <CurrentOffice onDone={props.onCloseDrawer} />

        {!guest && (
          <Section id="org" title={t("nav.organization")} icon={<BuildingIcon />} expanded={isOpen("org")} onToggle={() => toggle("org")}>
            <ul className="sb-list">
              <li><button className="sb-item" onClick={() => navTo(`/organizations/${slug}`)}><BuildingIcon /><span className="sb-label">{t("nav.dashboard")}</span></button></li>
              {canManage && <li><button className="sb-item" onClick={() => navTo(`/organizations/${slug}#invitations`)}><MailIcon /><span className="sb-label">{t("nav.invitations")}</span></button></li>}
            </ul>
          </Section>
        )}

        {!guest && (
          <Section id="teams" title={t("nav.teams")} icon={<UsersIcon />} expanded={isOpen("teams")} onToggle={() => toggle("teams")}>
            {teams === null && <p className="sb-note muted">{t("admin.loading")}</p>}
            {teams !== null && teams.length === 0 && !teamsFailed && <p className="sb-note muted">{t("nav.emptyTeams")}</p>}
            {teamsFailed && (
              <button className="sb-note sb-retry" role="alert" onClick={retry}>{t("nav.loadError")} · {t("nav.retry")}</button>
            )}
            <div className="sb-teams">
              {teamsAll.filter((tm) => tm.status !== "archived").map((tm) => (
                <div key={tm.id} className="sb-team">
                  <div className="sb-sec-head">
                    <button className="sb-sec-btn" aria-expanded={isOpen("team:" + tm.slug)} aria-controls={"sec-team:" + tm.slug}
                      onClick={() => toggle("team:" + tm.slug)}>
                      <span className="sb-chev" aria-hidden="true">{isOpen("team:" + tm.slug) ? "▾" : "▸"}</span>
                      <span className="sb-sec-title">{tm.name}</span>
                      {typeof tm.members === "number" && <small className="sb-muted">{tm.members}</small>}
                    </button>
                    {canManage && (
                      <button className="sb-act" title={t("nav.manageTeam")} aria-label={`${t("nav.manageTeam")} ${tm.name}`}
                        onClick={() => navTo(`/organizations/${slug}/teams/${tm.slug}`)}>
                        <GearIcon />
                      </button>
                    )}
                  </div>
                  {isOpen("team:" + tm.slug) && (
                    <div className="sb-sec-body" id={"sec-team:" + tm.slug}>
                      {teamWorkspaces(tm).length === 0 && <p className="sb-note muted">{t("nav.emptyWorkspaces")}</p>}
                      {teamWorkspaces(tm).map((w) => (
                        <WorkspaceBlock key={w.id} orgSlug={slug} ws={w} isCurrent={isCurrentRow(w)} onEnter={enterWs} />
                      ))}
                      <div className="sb-ws">
                        <button className="sb-item" aria-expanded={isOpen("tmem:" + tm.slug)} aria-controls={"sec-tmem:" + tm.slug}
                          onClick={() => toggle("tmem:" + tm.slug)}>
                          <span className="sb-chev" aria-hidden="true">{isOpen("tmem:" + tm.slug) ? "▾" : "▸"}</span>
                          <span className="sb-label">{t("nav.members")}</span>
                        </button>
                        {isOpen("tmem:" + tm.slug) && (
                          <div className="sb-sec-body" id={"sec-tmem:" + tm.slug}>
                            <TeamMembers orgSlug={slug} teamSlug={tm.slug} />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Section>
        )}

        {!guest && (
          <Section id="ows" title={t("nav.orgWorkspaces")} icon={<BuildingIcon />} expanded={isOpen("ows")} onToggle={() => toggle("ows")}>
            {workspaces === null && <p className="sb-note muted">{t("admin.loading")}</p>}
            {workspaces !== null && orgWide.length === 0 && !wsFailed && <p className="sb-note muted">{t("nav.emptyWorkspaces")}</p>}
            {wsFailed && (
              <button className="sb-note sb-retry" role="alert" onClick={retry}>{t("nav.loadError")} · {t("nav.retry")}</button>
            )}
            {orgWide.map((w) => (
              <WorkspaceBlock key={w.id} orgSlug={slug} ws={w} isCurrent={isCurrentRow(w)} onEnter={enterWs} />
            ))}
          </Section>
        )}

        {!guest && (
          <Section id="members" title={onlineCount > 0 ? `${t("nav.members")} — ${t("nav.online", { n: onlineCount })}` : t("nav.members")} icon={<UsersIcon />} expanded={isOpen("members")} onToggle={() => toggle("members")}>
            <MemberDirectory orgSlug={slug} onRetry={retry} />
          </Section>
        )}
      </div>
      <div className="sb-footer">
        {canManage && (
          <button className="sb-item" onClick={() => { props.onOpenInvite(); props.onCloseDrawer(); }}>
            <MailIcon />
            <span className="sb-label">{t("nav.inviteMembers")}</span>
          </button>
        )}
        <button className="sb-item" onClick={() => { props.onOpenSettings(); props.onCloseDrawer(); }}>
          <GearIcon />
          <span className="sb-label">{t("nav.profile")}</span>
        </button>
        <button
          className="sb-item rail-toggle"
          onClick={() => { saveSettings({ sidebarRail: !rail }); props.onCloseDrawer(); }}
          aria-label={rail ? t("nav.expand") : t("nav.collapse")}
        >
          {rail ? <ArrowRightIcon size={16} /> : <ArrowLeftIcon size={16} />}
          <span className="sb-label">{rail ? t("nav.expand") : t("nav.collapse")}</span>
        </button>
      </div>
    </aside>
  );
}

/** The sidebar reads the live office name only through CurrentOffice; the tree's
 *  "current" marking needs it too, so it goes through the same session view. */
function officeName(): string {
  return getState().office;
}
