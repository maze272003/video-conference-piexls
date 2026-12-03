import { useEffect, useState } from "react";
import { clearDashNav } from "../store";
import { refreshMe } from "./App";
import { t } from "../i18n";
import { LockIcon } from "./Icons";

const roleKey = (role: string) => role === "owner" ? "team.role.owner" : role === "admin" ? "team.role.admin" : "team.role.member";
interface Member { userId: number; name: string; email?: string; role: string; joinedAt?: number; orgRole?: string }
interface Team { id: number; slug: string; name: string; description?: string; status?: string; myRole?: string; deptId?: number; deptName?: string }
interface WS { id: number; slug: string; name: string; access?: string; archived?: boolean }

/** Team page: members and roles (last-owner protected), settings, team workspaces. */
export function TeamPage({ orgSlug, teamSlug }: { orgSlug: string; teamSlug: string }) {
  const [team, setTeam] = useState<Team | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [wss, setWss] = useState<WS[] | null>(null);
  const [err, setErr] = useState("");
  const [addId, setAddId] = useState("");
  const [eligibles, setEligibles] = useState<{ id: number; name: string }[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState("");

  const base = `/api/orgs/${orgSlug}/teams/${teamSlug}`;
  const loadTeam = async () => {
    const r = await fetch(base);
    if (!r.ok) { setErr(t("dept.loadError")); return; }
    setTeam(await r.json());
  };
  const loadMembers = async () => {
    const r = await fetch(base + "/members");
    if (!r.ok) return;
    const j = await r.json();
    setMembers(j.members ?? []);
    setEligibles([]); // refilled below
    fetch("/api/orgs/" + orgSlug + "/members").then((r2) => r2.json()).then((j2: { members?: { id: number; name: string }[] }) => {
      const inTeam = new Set((j.members ?? []).map((m: Member) => m.userId));
      setEligibles((j2.members ?? []).filter((m) => !inTeam.has(m.id)).map((m) => ({ id: m.id, name: m.name })));
    }).catch(() => {});
  };
  const loadWs = async () => {
    const r = await fetch("/api/orgs/" + orgSlug + "/workspaces");
    if (!r.ok) return;
    const j = await r.json();
    setWss((j.workspaces ?? []).filter((w: WS & { teamId?: number }) => team && w.teamId === team.id));
  };
  useEffect(() => { void loadTeam(); void loadMembers(); }, [orgSlug, teamSlug]); // eslint-disable-line
  useEffect(() => { if (team) void loadWs(); }, [team, orgSlug]); // eslint-disable-line

  const canManage = team?.myRole === "owner" || team?.myRole === "admin";

  const act = async (path: string, method: string, body?: unknown, what?: string) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
    if (!r || !r.ok) {
      const j = r ? await r.json().catch(() => ({})) : {};
      const msg = (j as { error?: string }).error ?? "";
      setErr(msg.includes("last owner") ? t("team.lastOwner") : msg || t("on.error"));
      return false;
    }
    if (what === "members") await loadMembers();
    if (what === "team") await loadTeam();
    return true;
  };

  const enter = async (w: WS) => {
    const r = await fetch(`/api/orgs/${orgSlug}/workspaces/${w.slug}/enter`, { method: "POST" }).catch(() => null);
    if (r && r.ok) {
      clearDashNav(); // §2.6: the reload lands in the office
      location.reload();
    }
  };

  return (
    <main className="org-page">
      <nav className="muted" aria-label="Breadcrumb">
        <a href={`/organizations/${orgSlug}`}>{orgSlug}</a> / teams / <strong>{teamSlug}</strong>
      </nav>
      <div className="org-card">
        <div><h1>{team?.name}</h1><div className="muted">/{teamSlug}{team?.deptName ? " · " + team.deptName : ""}</div></div>
        {team?.status === "archived" && <span className="pill">{t("room.archived")}</span>}
        <span className="pill">{t(roleKey(team?.myRole ?? "member"))}</span>
        {canManage && !renaming && <button className="btn" onClick={() => { setRenaming(true); setNewName(team?.name ?? ""); }}>{t("team.edit")}</button>}
        {renaming && canManage && (
          <form className="inline" onSubmit={(e) => { e.preventDefault(); void act("", "PATCH", { name: newName }, "team").then(() => setRenaming(false)); }}>
            <input value={newName} maxLength={60} onChange={(e) => setNewName(e.target.value)} />
            <button className="primary">{t("note.save")}</button>
            <button type="button" className="btn" onClick={() => setRenaming(false)}>{t("keys.close")}</button>
          </form>
        )}
        {canManage && (
          <button className="btn" onClick={() => void act("/status", "POST", { status: team?.status === "archived" ? "active" : "archived" }, "team")}>
            {team?.status === "archived" ? t("team.restore") : t("team.archive")}
          </button>
        )}
      </div>
      {err && <p className="error" role="alert">{err}</p>}

      <section className="dept-section" aria-label={t("team.members")}>
        <h2>{t("team.members")}</h2>
        {members === null && <p className="muted">{t("admin.loading")}</p>}
        <ul className="dept-list">{(members ?? []).map((m) => (
          <li key={m.userId} className="dept-row">
            <span>{m.name} <small className="muted">{m.email}</small></span>
            <span className="pill">{t(roleKey(m.role))}</span>
            {canManage && m.role !== "owner" && <button className="btn" onClick={() => void act("/members/" + m.userId, "DELETE", undefined, "members")}>{t("admin.remove")}</button>}
          </li>
        ))}</ul>
        {members !== null && members.length === 0 && <p className="muted">{t("team.empty")}</p>}
        {canManage && (
          <div className="field row">
            <select value={addId} onChange={(e) => setAddId(e.target.value)} aria-label={t("team.addMember")}>
              <option value="">{t("team.pickMember")}</option>
              {eligibles.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <button className="primary" disabled={!addId} onClick={() => void act("/members", "POST", { userId: Number(addId) }, "members")}>{t("team.addBtn")}</button>
          </div>
        )}
      </section>

      <section className="dept-section" aria-label={t("team.workspaces")}>
        <h2>{t("team.workspaces")}</h2>
        {wss === null && <p className="muted">{t("admin.loading")}</p>}
        <ul className="dept-list">{(wss ?? []).map((w) => (
          <li key={w.id} className="dept-row">
            <span>{w.name} <small className="muted">/{w.slug}</small></span>
            {w.archived ? <span className="pill">{t("room.archived")}</span> : <button className="btn" onClick={() => void enter(w)}>{t("ws.enter")}</button>}
          </li>
        ))}</ul>
        {wss !== null && wss.length === 0 && <p className="muted">{t("ws.empty")}</p>}
      </section>
    </main>
  );
}

/** Workspace page: overview, rooms manager, enter. */
export function WorkspacePage({ orgSlug, teamSlug, wsSlug }: { orgSlug: string; teamSlug: string; wsSlug: string }) {
  const [ws, setWs] = useState<{ id: number; name: string; slug: string; access?: string; myRole?: string } | null>(null);
  const [rooms, setRooms] = useState<{ id: string; name: string; access?: string; capacity?: number; archived?: boolean; occupancy?: number; myPerms?: { enter: boolean; view: boolean; moderate: boolean; manage: boolean; role: string } }[] | null>(null);
  const [roomName, setRoomName] = useState("");
  const [err, setErr] = useState("");
  const [membersRoom, setMembersRoom] = useState<string | null>(null);
  const [members, setMembers] = useState<{ userId: number; userName: string; role: string }[] | null>(null);
  const [myPerms, setMyPerms] = useState<{ enter: boolean; view: boolean; moderate: boolean; manage: boolean; role: string } | null>(null);
  const [addRole, setAddRole] = useState("member");

  const base = `/api/orgs/${orgSlug}/workspaces/${wsSlug}`;
  const load = async () => {
    const r = await fetch(base);
    if (!r.ok) { setErr(t("dept.loadError")); return; }
    setWs(await r.json());
    const rr = await fetch(base + "/rooms");
    if (rr.ok) setRooms((await rr.json()).rooms ?? []);
  };
  useEffect(() => { void load(); }, [orgSlug, wsSlug]);
  const [orgMembers, setOrgMembers] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    fetch(`/api/orgs/${orgSlug}/members`).then((r) => r.json()).then((j: { members?: { id: number; name: string }[] }) => setOrgMembers(j.members ?? [])).catch(() => {});
  }, [orgSlug]);

  const canManage = ws?.myRole === "admin";
  const loadMembers = async (roomId: string) => {
    const r = await fetch(`${base}/rooms/${roomId}/members`).catch(() => null);
    if (!r || !r.ok) { setMembers([]); return; }
    const j = await r.json();
    setMembers(j.members ?? []);
    setMyPerms(j.myPerms ?? null);
  };
  useEffect(() => { if (membersRoom) void loadMembers(membersRoom); }, [membersRoom]); // eslint-disable-line
  const addMember = async (roomId: string) => {
    const sel = document.querySelector<HTMLSelectElement>(".room-member-picker");
    const uid = Number(sel?.value ?? 0);
    if (!uid) return;
    const r = await fetch(`${base}/rooms/${roomId}/members`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: uid, role: addRole }) }).catch(() => null);
    if (!r || !r.ok) { const j = r ? await r.json().catch(() => ({})) : {}; setErr((j as { error?: string }).error ?? t("on.error")); return; }
    await loadMembers(roomId);
  };
  const setRole = async (roomId: string, userId: number, role: string) => {
    const r = await fetch(`${base}/rooms/${roomId}/members/${userId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }) }).catch(() => null);
    if (!r || !r.ok) { const j = r ? await r.json().catch(() => ({})) : {}; setErr((j as { error?: string }).error ?? t("on.error")); return; }
    await loadMembers(roomId);
  };
  const removeMember = async (roomId: string, userId: number) => {
    const r = await fetch(`${base}/rooms/${roomId}/members/${userId}`, { method: "DELETE" }).catch(() => null);
    if (!r || !r.ok) { const j = r ? await r.json().catch(() => ({})) : {}; setErr((j as { error?: string }).error ?? t("on.error")); return; }
    await loadMembers(roomId);
  };
  const enter = async () => {
    const r = await fetch(base + "/enter", { method: "POST" }).catch(() => null);
    if (r && r.ok) {
      clearDashNav(); // §2.6: the reload lands in the office
      location.reload();
    }
  };
  const createRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomName.trim()) return;
    const r = await fetch(base + "/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: roomName.trim() }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); setErr((j as { error?: string }).error ?? t("on.error")); return; }
    setRoomName("");
    await load();
  };
  const archiveRoom = async (id: string) => {
    const r = await fetch(`${base}/rooms/${id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: id }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); setErr((j as { error?: string }).error ?? t("on.error")); return; }
    await load();
  };

  return (
    <main className="org-page">
      <nav className="muted" aria-label="Breadcrumb">
        <a href={`/organizations/${orgSlug}`}>{orgSlug}</a> / <a href={`/organizations/${orgSlug}/teams/${teamSlug}`}>{teamSlug}</a> / <strong>{wsSlug}</strong>
      </nav>
      <div className="org-card">
        <div><h1>{ws?.name}</h1><div className="muted">/{wsSlug}</div></div>
        <span className="pill">{t(ws?.access === "org" ? "ws.access.org" : "ws.access.team")}</span>
        <span className="pill">{t(roleKey2(ws?.myRole))}</span>
        <button className="primary" onClick={() => void enter()}>{t("ws.enter")}</button>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      <section className="dept-section" aria-label={t("ws.rooms")}>
        <h2>{t("ws.rooms")}</h2>
        {rooms === null && <p className="muted">{t("admin.loading")}</p>}
        <ul className="dept-list">{(rooms ?? []).map((rm) => (
          <li key={rm.id} className="dept-row">
            <span>{rm.name} <small className="muted">/{rm.id}{rm.capacity ? ` · ${rm.capacity}` : ""}</small>
              {typeof rm.occupancy === "number" && rm.occupancy > 0 && <span className="pill">{t("room.occupancy", { n: rm.occupancy })}</span>}
              {rm.myPerms && !rm.myPerms.view && <span className="pill" role="img" aria-label={t("room.locked")}><LockIcon size={16} /></span>}
              {rm.myPerms?.moderate && !canManage && <span className="pill">{t("room.moderatorBadge")}</span>}</span>
            {rm.archived && <span className="pill">{t("room.archived")}</span>}
            {!rm.archived && <button className="btn" onClick={() => { setMembersRoom(rm.id); setMembers(null); }}>{t("room.members")}</button>}
            {canManage && !rm.archived && <button className="btn" onClick={() => void archiveRoom(rm.id)}>{t("team.archive")}</button>}
          </li>
        ))}</ul>
        {rooms !== null && rooms.length === 0 && <p className="muted">{t("ws.roomEmpty")}</p>}
        {canManage && (
          <form className="field row" onSubmit={createRoom}>
            <input maxLength={60} placeholder={t("ws.roomName")} value={roomName} onChange={(e) => setRoomName(e.target.value)} />
            <button className="primary" disabled={!roomName.trim()}>{t("ws.roomCreate")}</button>
          </form>
        )}
      </section>

      {membersRoom && (
        <section className="dept-section" aria-label={t("room.members") + " " + membersRoom}>
          <div className="dept-head"><h2>{t("room.members")} · {membersRoom}</h2>
            <button className="btn" onClick={() => setMembersRoom(null)}>{t("keys.close")}</button></div>
          {myPerms && !myPerms.moderate && <p className="muted">{t("room.readOnly")}</p>}
          {members === null && <p className="muted">{t("admin.loading")}</p>}
          <ul className="dept-list">{(members ?? []).map((m) => (
            <li key={m.userId} className="dept-row">
              <span>{m.userName || m.userId} <span className="pill">{m.role}</span></span>
              {myPerms?.manage && (
                <select aria-label={t("room.roleFor", { name: m.userName })} value={m.role} onChange={(e) => void setRole(membersRoom, m.userId, e.target.value)}>
                  <option value="member">member</option>
                  <option value="moderator">moderator</option>
                  <option value="owner">owner</option>
                  <option value="guest">guest</option>
                </select>
              )}
              {myPerms?.moderate && !(m.role === "owner" && (members ?? []).filter((x) => x.role === "owner").length <= 1) && (
                <button className="btn" onClick={() => void removeMember(membersRoom, m.userId)}>{t("admin.remove")}</button>
              )}
            </li>
          ))}</ul>
          {myPerms?.moderate && (
            <div className="field row">
              <select className="room-member-picker" aria-label={t("team.pickMember")}>
                {(orgMembers ?? []).filter((m) => !(members ?? []).some((x) => x.userId === m.id)).map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
              <select value={addRole} onChange={(e) => setAddRole(e.target.value)} aria-label={t("invite.role")}>
                <option value="member">member</option>
                {myPerms.manage && <option value="moderator">moderator</option>}
                {myPerms.manage && <option value="owner">owner</option>}
                <option value="guest">guest</option>
              </select>
              <button className="primary" onClick={() => void addMember(membersRoom)}>{t("room.addMember")}</button>
            </div>
          )}
        </section>
      )}
    </main>
  );
}

const roleKey2 = (role?: string) => role === "admin" ? "on.adminRole" : role === "member" ? "on.memberRole" : role === "guest" ? "on.guestRole" : "on.ownerRole";
export const __refreshMe = refreshMe;
