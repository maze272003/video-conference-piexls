import { useEffect, useState } from "react";
import { useStore } from "../store";
import { refreshMe } from "./App"; // re-synced after org mutations
void refreshMe;
import { Departments } from "./Departments";
import { OrgSwitcher } from "./OrgSwitcher";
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
  const canManage = activeOrg?.myRole === "owner" || activeOrg?.myRole === "admin";

  useEffect(() => {
    let live = true;
    fetch("/api/orgs/" + orgSlug + "/teams").then((r) => r.json()).then((j: { teams?: Team[] }) => { if (live) setTeams(j.teams ?? []); }).catch(() => setTeams([]));
    fetch("/api/orgs/" + orgSlug + "/workspaces").then((r) => r.json()).then((j: { workspaces?: WS[] }) => { if (live) setWss(j.workspaces ?? []); }).catch(() => setWss([]));
    return () => { live = false; };
  }, [orgSlug, creatingTeam, creatingWs]);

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
