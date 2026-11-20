import { useEffect, useState } from "react";
import { t } from "../i18n";

interface POrg { id: number; slug: string; name: string; status: string; members: number; workspaces: number; ownerEmail: string; createdAt: number; lastAuditAt: number }
interface PUser { id: number; email: string; name: string; orgs: number; createdAt: number; lastSeen: number }
interface AuditRow { id: number; orgId: number; actorId: number; action: string; targetId: number; detail: string; createdAt: number }

/** Platform operations console — rendered only for allowlisted accounts (App gates on me.platformAdmin). */
export function PlatformConsole() {
  const [tab, setTab] = useState<"orgs" | "users" | "audit" | "health">("orgs");
  const [overview, setOverview] = useState<{ orgsActive: number; orgsSuspended: number; users: number; workspaces: number } | null>(null);
  const [online, setOnline] = useState(0);
  const [orgs, setOrgs] = useState<POrg[] | null>(null);
  const [users, setUsers] = useState<PUser[] | null>(null);
  const [audit, setAudit] = useState<AuditRow[] | null>(null);
  const [health, setHealth] = useState<Record<string, number> | null>(null);
  const [query, setQuery] = useState("");
  const [err, setErr] = useState("");
  const [suspendSlug, setSuspendSlug] = useState("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    fetch("/api/platform/overview").then((r) => r.json()).then((j) => { setOverview(j.overview ?? null); setOnline(j.online ?? 0); }).catch(() => setOverview(null));
    fetch("/api/platform/health").then((r) => r.json()).then((j) => setHealth(j)).catch(() => setHealth(null));
  }, []);
  useEffect(() => {
    setErr("");
    if (tab === "orgs") fetch("/api/platform/orgs?query=" + encodeURIComponent(query)).then((r) => r.json()).then((j) => setOrgs(j.orgs ?? [])).catch(() => setOrgs([]));
    if (tab === "users") fetch("/api/platform/users?query=" + encodeURIComponent(query)).then((r) => r.json()).then((j) => setUsers(j.users ?? [])).catch(() => setUsers([]));
    if (tab === "audit") fetch("/api/platform/audit").then((r) => r.json()).then((j) => setAudit(j.entries ?? [])).catch(() => setAudit([]));
  }, [tab, query]);

  const act = async (slug: string, verb: "suspend" | "reactivate") => {
    if (verb === "suspend" && !(slug === suspendSlug && reason.trim().length >= 3)) {
      setErr(t("platform.confirmSuspend"));
      return;
    }
    setErr("");
    const r = await fetch(`/api/platform/orgs/${slug}/${verb}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason.trim() }),
    }).catch(() => null);
    if (!r || !r.ok) { const j = r ? await r.json().catch(() => ({})) : {}; setErr((j as { error?: string }).error ?? t("on.error")); return; }
    setSuspendSlug(""); setReason("");
    const j = await fetch("/api/platform/orgs?query=" + encodeURIComponent(query)).then((r2) => r2.json()).catch(() => ({ orgs: [] }));
    setOrgs(j.orgs ?? []);
  };

  return (
    <main className="org-page">
      <h1>{t("platform.title")}</h1>
      {overview && (
        <section className="dept-section" aria-label={t("platform.overview")}>
          <div className="dept-head"><h2>{t("platform.overview")}</h2></div>
          <ul className="dept-list">
            <li className="dept-row"><span>{t("platform.orgsActive")}</span><span className="pill">{overview.orgsActive}</span></li>
            <li className="dept-row"><span>{t("platform.orgsSuspended")}</span><span className="pill">{overview.orgsSuspended}</span></li>
            <li className="dept-row"><span>{t("platform.users")}</span><span className="pill">{overview.users}</span></li>
            <li className="dept-row"><span>{t("platform.onlineNow")}</span><span className="pill">{online}</span></li>
          </ul>
        </section>
      )}
      <section className="dept-section" aria-label={t("platform.title")}>
        <div className="dept-head">
          {([["orgs", t("platform.tab.orgs")], ["users", t("platform.tab.users")], ["audit", t("platform.tab.audit")], ["health", t("platform.tab.health")]] as const).map(([k, label]) => (
            <button key={k} className={"chip" + (tab === k ? " on" : "")} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
        {(tab === "orgs" || tab === "users") && (
          <form className="field row" onSubmit={(e) => { e.preventDefault(); }}>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("platform.search")} aria-label={t("platform.search")} />
          </form>
        )}
        {err && <p className="error" role="alert">{err}</p>}
        {tab === "orgs" && (
          <ul className="dept-list">{(orgs ?? []).map((o) => (
            <li key={o.id} className="dept-row">
              <span>{o.name} <small className="muted">/{o.slug} · {o.ownerEmail}</small></span>
              <small className="muted">{t("org.membersCount", { n: o.members })} · {o.workspaces} ws</small>
              <span className="pill">{o.status}</span>
              {o.status === "active" ? (
                <button className="btn" aria-label={t("platform.suspend", { name: o.name })} onClick={() => { setSuspendSlug(o.slug); setReason(""); }}>{t("platform.suspendAction")}</button>
              ) : (
                <button className="btn" aria-label={t("platform.reactivate", { name: o.name })} onClick={() => void act(o.slug, "reactivate")}>{t("platform.reactivateAction")}</button>
              )}
            </li>
          ))}</ul>
        )}
        {tab === "orgs" && suspendSlug && (
          <form className="dept-form" onSubmit={(e) => { e.preventDefault(); void act(suspendSlug, "suspend"); }}>
            <label className="field"><span>{t("platform.suspendReason", { slug: suspendSlug })}</span>
              <input value={reason} onChange={(e) => setReason(e.target.value)} aria-label={t("platform.suspendReason", { slug: suspendSlug })} /></label>
            <button className="primary" disabled={reason.trim().length < 3}>{t("platform.suspendConfirm")}</button>
            <button type="button" className="btn" onClick={() => setSuspendSlug("")}>{t("keys.close")}</button>
          </form>
        )}
        {tab === "users" && (
          <ul className="dept-list">{(users ?? []).map((u) => (
            <li key={u.id} className="dept-row">
              <span>{u.name || u.email} <small className="muted">{u.email}</small></span>
              <small className="muted">{u.orgs} orgs · {u.lastSeen ? new Date(u.lastSeen * 1000).toLocaleDateString("en") : "—"}</small>
            </li>
          ))}</ul>
        )}
        {tab === "audit" && (
          <ul className="dept-list">{(audit ?? []).map((a) => (
            <li key={a.id} className="dept-row">
              <span>{a.action} {a.orgId ? <small className="muted">org {a.orgId}</small> : <small className="muted">platform &rarr; org {a.targetId}</small>} {a.detail ? <small className="muted">&middot; {a.detail}</small> : null}</span>
              <small className="muted">{new Date(a.createdAt * 1000).toLocaleString("en")}</small>
            </li>
          ))}</ul>
        )}
        {tab === "health" && health && (
          <ul className="dept-list">{Object.entries(health).map(([k, v]) => (
            <li key={k} className="dept-row"><span>{k}</span><span className="pill">{v}</span></li>
          ))}</ul>
        )}
      </section>
    </main>
  );
}
