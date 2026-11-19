import { useEffect, useState } from "react";
import { useStore } from "../store";
import { refreshMe } from "./App"; // re-synced after org mutations
void refreshMe;
import { Departments } from "./Departments";
import { OrgSwitcher } from "./OrgSwitcher";
import { JoinPanel, JoinRequestsAdmin, NotificationBell } from "./Notifications";
import { t } from "../i18n";

const slugOf = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
const roleKey = (role: string) => role === "owner" ? "on.ownerRole" : role === "admin" ? "on.adminRole" : role === "guest" ? "on.guestRole" : "on.memberRole";

interface Team { id: number; slug: string; name: string; description?: string; status?: string; deptId?: number; deptName?: string; members?: number; myRole?: string }
interface WS { id: number; slug: string; name: string; access?: string; teamId?: number; teamSlug?: string; archived?: boolean }

/** Organization dashboard: teams grouped by department, workspaces, settings. */
export function OrgPage({ orgSlug }: { orgSlug: string }) {
  const activeOrg = useStore((s) => s.activeOrg);
  const guestJoin = useStore((s) => s.guestJoin);
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [wss, setWss] = useState<WS[] | null>(null);
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [creatingWs, setCreatingWs] = useState(false);
  const [invites, setInvites] = useState<{ id: number; invitedEmail?: string; type: string; role: string; status: string; uses: number; maxUses: number }[] | null>(null);
  const [creatingInv, setCreatingInv] = useState(false);
  const [invEmail, setInvEmail] = useState("");
  const [invRole, setInvRole] = useState("member");
  const [invUses, setInvUses] = useState(1);
  const [invLink, setInvLink] = useState("");
  const [invCopied, setInvCopied] = useState(false);
  const [invBusy, setInvBusy] = useState(false);
  const [invErr, setInvErr] = useState("");
  const canManage = activeOrg?.myRole === "owner" || activeOrg?.myRole === "admin";
  const [allowJoin, setAllowJoin] = useState<boolean | null>(null);
  const [online, setOnline] = useState<{ userId: number; name: string; status: string; workspace: string }[] | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinErr, setJoinErr] = useState("");

  useEffect(() => {
    let live = true;
    if (orgSlug) fetch("/api/orgs/" + orgSlug).then((r) => r.json()).then((j: { allowJoinRequests?: boolean }) => { if (live && typeof j.allowJoinRequests === "boolean") setAllowJoin(j.allowJoinRequests); }).catch(() => {});
    return () => { live = false; };
  }, [orgSlug]);
  // organization presence: online members at workspace granularity, polled + on focus
  useEffect(() => {
    let live = true;
    const load = () => {
      if (!orgSlug) return;
      fetch("/api/orgs/" + orgSlug + "/presence").then((r) => r.json()).then((j: { online?: { userId: number; name: string; status: string; workspace: string }[] }) => { if (live) setOnline(j.online ?? []); }).catch(() => {});
    };
    load();
    const iv = setInterval(load, 30000);
    window.addEventListener("focus", load);
    return () => { live = false; clearInterval(iv); window.removeEventListener("focus", load); };
  }, [orgSlug]);
  useEffect(() => {
    let live = true;
    if (!orgSlug) return; // the ?join=1 escape has no active organization yet
    fetch("/api/orgs/" + orgSlug + "/teams").then((r) => r.json()).then((j: { teams?: Team[] }) => { if (live) setTeams(j.teams ?? []); }).catch(() => setTeams([]));
    fetch("/api/orgs/" + orgSlug + "/workspaces").then((r) => r.json()).then((j: { workspaces?: WS[] }) => { if (live) setWss(j.workspaces ?? []); }).catch(() => setWss([]));
    return () => { live = false; };
  }, [orgSlug, creatingTeam, creatingWs]);
  useEffect(() => {
    let live = true;
    if (!canManage) return;
    fetch("/api/orgs/" + orgSlug + "/invitations").then((r) => r.json()).then((j: { invitations?: typeof invites }) => { if (live) setInvites(j.invitations ?? []); }).catch(() => {});
    return () => { live = false; };
  }, [orgSlug, canManage, creatingInv, invites?.length]);

  const createInv = async () => {
    if (invBusy) return;
    setInvBusy(true); setInvErr(""); setInvCopied(false);
    const r = await fetch("/api/orgs/" + orgSlug + "/invitations", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "org", email: invEmail || undefined, role: invRole, maxUses: invUses }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setInvErr((j as { error?: string }).error ?? t("on.error")); setInvBusy(false); return; }
    setInvLink((j as { url?: string }).url ?? "");
    setInvEmail(""); setInvBusy(false);
    fetch("/api/orgs/" + orgSlug + "/invitations").then((r2) => r2.json()).then((j2: { invitations?: typeof invites }) => setInvites(j2.invitations ?? [])).catch(() => {});
  };
  const revokeInv = async (id: number) => {
    await fetch("/api/orgs/" + orgSlug + "/invitations/" + id, { method: "DELETE" }).catch(() => {});
    fetch("/api/orgs/" + orgSlug + "/invitations").then((r) => r.json()).then((j: { invitations?: typeof invites }) => setInvites(j.invitations ?? [])).catch(() => {});
  };
  const toggleJoin = async (on: boolean) => {
    const before = allowJoin;
    setAllowJoin(on); // optimistic; reverted on failure
    setJoinErr("");
    setJoinBusy(true);
    const r = await fetch("/api/orgs/" + orgSlug, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allowJoinRequests: on }) }).catch(() => null);
    if (!r || !r.ok) {
      const j = r ? await r.json().catch(() => ({})) : {};
      setAllowJoin(before ?? false);
      setJoinErr((j as { error?: string }).error ?? t("on.error"));
    } else {
      const j = await r.json().catch(() => ({}));
      if (typeof (j as { allowJoinRequests?: boolean }).allowJoinRequests === "boolean") setAllowJoin((j as { allowJoinRequests: boolean }).allowJoinRequests);
    }
    setJoinBusy(false);
  };
  const enter = async (ws: WS) => {
    const r = await fetch(`/api/orgs/${orgSlug}/workspaces/${ws.slug}/enter`, { method: "POST" }).catch(() => null);
    if (r && r.ok) location.reload(); // full reset: no stale world state across workspaces
  };

  const groups = new Map<string, Team[]>();
  for (const tm of teams ?? []) {
    const key = tm.deptName || t("team.unassigned");
    groups.set(key, [...(groups.get(key) ?? []), tm]);
  }

  return (
    <main className="org-page">
      <header className="org-nav">
        <OrgSwitcher />
        <strong className="brand">{activeOrg?.name}</strong>
        <span className="muted">/organizations/{orgSlug}</span>
        <NotificationBell />
        <span className="spacer" />
        {guestJoin && (wss?.length ?? 0) > 0 && <button className="primary" onClick={() => void enter(wss![0])}>{t("org.enter")}</button>}
      </header>
      <div className="org-card">
        <span className="org-avatar big" aria-hidden="true">{activeOrg?.name.slice(0, 2).toUpperCase()}</span>
        <div><h1>{activeOrg?.name}</h1><div className="muted">/organizations/{orgSlug}</div></div>
        <span className="pill">{t(roleKey(activeOrg?.myRole ?? "member"))}</span>
      </div>

      <section className="dept-section" aria-label={t("team.title")}>
        <div className="dept-head"><h2>{t("team.title")}</h2>
          {canManage && <button className="primary" onClick={() => setCreatingTeam(true)}>{t("team.create")}</button>}</div>
        {teams === null && <p className="muted">{t("admin.loading")}</p>}
        {teams !== null && teams.length === 0 && <p className="muted">{t("team.empty")}</p>}
        {[...groups.entries()].map(([deptName, list]) => (
          <div key={deptName}>
            <h3 className="muted">{deptName}</h3>
            <ul className="dept-list">{list.map((tm) => (
              <li key={tm.id}><a className="dept-row" href={`/organizations/${orgSlug}/teams/${tm.slug}`}>
                {tm.name} <small className="muted">/{tm.slug} · {t("org.membersCount", { n: tm.members ?? 0 })}</small>
                {tm.status === "archived" && <span className="pill">{t("room.archived")}</span>}
              </a></li>
            ))}</ul>
          </div>
        ))}
      </section>

      <section className="dept-section" aria-label={t("ws.title")}>
        <div className="dept-head"><h2>{t("ws.title")}</h2>
          {canManage && <button className="primary" onClick={() => setCreatingWs(true)}>{t("ws.create")}</button>}</div>
        {wss === null && <p className="muted">{t("admin.loading")}</p>}
        {wss !== null && wss.length === 0 && <p className="muted">{t("ws.empty")}</p>}
        <ul className="dept-list">{(wss ?? []).map((w) => (
          <li key={w.id} className="dept-row">
            <span>{w.name} <small className="muted">/{w.slug} · {t(w.access === "org" ? "ws.access.org" : "ws.access.team")}</small></span>
            <button className="btn" onClick={() => void enter(w)}>{t("ws.enter")}</button>
          </li>
        ))}</ul>
      </section>

      <section className="dept-section" aria-label={t("invite.create")}>
        <div className="dept-head"><h2>{t("invite.create")}</h2>
          {canManage && <button className="primary" onClick={() => setCreatingInv(!creatingInv)}>{t("invite.create")}</button>}</div>
        {creatingInv && (
          <form className="dept-form" onSubmit={(e) => { e.preventDefault(); void createInv(); }}>
            <label className="field"><span>{t("invite.email")}</span><input type="email" value={invEmail} onChange={(e) => setInvEmail(e.target.value)} /></label>
            <label className="field"><span>{t("invite.role")}</span>
              <select value={invRole} onChange={(e) => setInvRole(e.target.value)}>
                <option value="member">{t("on.memberRole")}</option>
                <option value="admin">{t("on.adminRole")}</option>
                <option value="guest">{t("on.guestRole")}</option>
              </select></label>
            <label className="field"><span>{t("invite.uses")}</span><input type="number" min={1} value={invUses} onChange={(e) => setInvUses(Number(e.target.value))} /></label>
            {invErr && <p className="error" role="alert">{invErr}</p>}
            {invLink && <p className="slug-preview" role="status">{invLink} <button type="button" className="btn" onClick={() => { navigator.clipboard?.writeText(invLink); setInvCopied(true); }}>{t("invite.copyLink")}</button>{invCopied ? <span className="muted">{t("invite.copied")}</span> : null}</p>}
            <button className="primary" disabled={invBusy}>{t("note.save")}</button>
            <button type="button" className="btn" onClick={() => setCreatingInv(false)}>{t("keys.close")}</button>
          </form>
        )}
        <ul className="dept-list">{(invites ?? []).map((iv) => (
          <li key={iv.id} className="dept-row">
            <span>{iv.invitedEmail || iv.type + ' invitation'} <small className="muted">{iv.role} · {iv.uses}/{iv.maxUses}</small></span>
            <span className="pill">{iv.status === "pending" ? t("invite.status.pending") : iv.status === "accepted" ? t("invite.status.accepted") : iv.status === "revoked" ? t("invite.status.revoked") : iv.status === "expired" ? t("invite.status.expired") : t("invite.status.exhausted")}</span>
            {iv.status === "pending" && canManage && <button className="btn" onClick={() => void revokeInv(iv.id)}>{t("invite.revoke")}</button>}
          </li>
        ))}</ul>
        {invites !== null && invites.length === 0 && <p className="muted">{t("dept.empty")}</p>}
      </section>

      <section className="dept-section" aria-label={t("org.onlineNow")}>
        <div className="dept-head"><h2>{t("org.onlineNow")}</h2>{online !== null && <span className="pill">{online.length}</span>}</div>
        {online === null && <p className="muted">{t("admin.loading")}</p>}
        {online !== null && online.length === 0 && <p className="muted">{t("org.onlineEmpty")}</p>}
        <ul className="dept-list">{(online ?? []).map((o) => (
          <li key={o.userId} className="dept-row">
            <span><i className="rec" aria-hidden="true" /> {o.name}</span>
            <small className="muted">{o.workspace}</small>
          </li>
        ))}</ul>
      </section>
      {canManage && (
        <section className="dept-section" aria-label={t("org.settings")}>
          <div className="dept-head"><h2>{t("org.settings")}</h2></div>
          <label className="check">
            <input type="checkbox" checked={allowJoin === true} disabled={joinBusy || allowJoin === null} onChange={(e) => void toggleJoin(e.target.checked)} aria-label={t("org.joinRequests")} />
            <span>{t("org.joinRequests")}</span>
          </label>
          {joinErr && <p className="error" role="alert">{joinErr}</p>}
        </section>
      )}
      <JoinRequestsAdmin orgSlug={orgSlug} canManage={canManage} />
      <JoinPanel />
      <Departments />
      {creatingTeam && <TeamForm orgSlug={orgSlug} onClose={() => setCreatingTeam(false)} onSaved={() => { setCreatingTeam(false); }} />}
      {creatingWs && <WorkspaceForm orgSlug={orgSlug} teams={teams ?? []} onClose={() => setCreatingWs(false)} onSaved={() => setCreatingWs(false)} />}
    </main>
  );
}

function TeamForm(props: { orgSlug: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [deptId, setDeptId] = useState("");
  const [depts, setDepts] = useState<{ id: number; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const preview = slugOf(name || slug);
  useEffect(() => { fetch("/api/orgs/" + props.orgSlug + "/departments").then((r) => r.json()).then((j: { departments?: { id: number; name: string }[] }) => setDepts(j.departments ?? [])).catch(() => {}); }, [props.orgSlug]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true); setErr("");
    const r = await fetch("/api/orgs/" + props.orgSlug + "/teams", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), slug: preview || undefined, departmentId: deptId ? Number(deptId) : undefined }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setErr((j as { error?: string }).error ?? t("on.error")); setBusy(false); return; }
    props.onSaved();
  };
  return (
    <form className="dept-form" onSubmit={submit}>
      <h3>{t("team.create")}</h3>
      <label className="field"><span>{t("team.name")}</span><input autoFocus maxLength={60} required value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field"><span>{t("team.slugLabel")}</span><input maxLength={63} placeholder={preview} value={slug} onChange={(e) => setSlug(e.target.value)} />
        <small className="slug-preview">{t("on.urlPreview", { url: "/organizations/" + props.orgSlug + "/teams/" + (preview || "…") })}</small></label>
      <label className="field"><span>{t("dept.title")}</span>
        <select value={deptId} onChange={(e) => setDeptId(e.target.value)}><option value="">—</option>
          {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      {err && <p className="error" role="alert">{err}</p>}
      <button className="primary" disabled={busy || !name.trim()}>{t("note.save")}</button>
      <button type="button" className="btn" onClick={props.onClose}>{t("keys.close")}</button>
    </form>
  );
}

function WorkspaceForm(props: { orgSlug: string; teams: Team[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [teamId, setTeamId] = useState("");
  const [access, setAccess] = useState("team");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const preview = slugOf(name || slug);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true); setErr("");
    const r = await fetch("/api/orgs/" + props.orgSlug + "/workspaces", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), slug: preview || undefined, teamId: teamId ? Number(teamId) : undefined, access }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setErr((j as { error?: string }).error ?? t("on.error")); setBusy(false); return; }
    props.onSaved();
  };
  return (
    <form className="dept-form" onSubmit={submit}>
      <h3>{t("ws.create")}</h3>
      <label className="field"><span>{t("ws.name")}</span><input autoFocus maxLength={60} required value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field"><span>{t("on.orgSlug")}</span><input maxLength={63} placeholder={preview} value={slug} onChange={(e) => setSlug(e.target.value)} /></label>
      <label className="field"><span>{t("team.title")}</span>
        <select value={teamId} onChange={(e) => setTeamId(e.target.value)}><option value="">—</option>
          {props.teams.filter((tm) => tm.status !== "archived").map((tm) => <option key={tm.id} value={tm.id}>{tm.name}</option>)}</select></label>
      <label className="field"><span>{t("ws.access")}</span>
        <select value={access} onChange={(e) => setAccess(e.target.value)}>
          <option value="team">{t("ws.access.team")}</option><option value="org">{t("ws.access.org")}</option></select></label>
      {err && <p className="error" role="alert">{err}</p>}
      <button className="primary" disabled={busy || !name.trim()}>{t("note.save")}</button>
      <button type="button" className="btn" onClick={props.onClose}>{t("keys.close")}</button>
    </form>
  );
}
