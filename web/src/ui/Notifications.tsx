import { useEffect, useState } from "react";
import { useStore } from "../store";
import { t } from "../i18n";
import { BellIcon } from "./Icons";

interface Notif { id: number; orgId?: number; kind: string; payload?: string; readAt?: number; createdAt: number }
interface JoinReq { id: number; orgSlug?: string; orgName?: string; userId?: number; name?: string; email?: string; status: string; message?: string; createdAt: number }

const kindLabel = (kind: string) =>
  kind === "join.request" ? t("nt.kind.joinRequest") :
  kind === "join.approved" ? t("nt.kind.approved") :
  kind === "join.rejected" ? t("nt.kind.rejected") :
  kind === "invitation.accepted" ? t("nt.kind.inviteAccepted") : kind;

/** Notification bell: badge + dropdown list, durable refetch (poll + focus). */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<Notif[] | null>(null);
  const [err, setErr] = useState("");

  const refresh = async () => {
    try {
      const r = await fetch("/api/notifications/unread");
      if (r.ok) setUnread((await r.json()).count ?? 0);
    } catch { /* transient */ }
  };
  const load = async () => {
    setErr("");
    try {
      const r = await fetch("/api/notifications?limit=20");
      if (!r.ok) { setErr(t("nt.error")); setItems([]); return; }
      const j = await r.json();
      setItems(j.notifications ?? []);
      setUnread(j.unread ?? 0);
    } catch { setErr(t("nt.error")); setItems([]); }
  };

  useEffect(() => {
    void refresh();
    const iv = setInterval(() => void refresh(), 30000);
    const on = () => void refresh();
    window.addEventListener("focus", on);
    return () => { clearInterval(iv); window.removeEventListener("focus", on); };
  }, []);

  const markOne = async (n: Notif) => {
    await fetch("/api/notifications/" + n.id + "/read", { method: "POST" }).catch(() => {});
    await load();
  };
  const markAll = async () => {
    await fetch("/api/notifications/read-all", { method: "POST" }).catch(() => {});
    await load();
  };

  return (
    <div className="nt-bell">
      <button className="btn" aria-label={t("nt.title")} onClick={() => { setOpen(!open); if (!open) void load(); }}>
        <BellIcon />
        {unread > 0 && <span className="nt-badge" aria-label={t("nt.unread", { n: unread })}>{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="nt-panel" role="dialog" aria-label={t("nt.title")}>
          <div className="dept-head">
            <strong>{t("nt.title")}</strong>
            <button className="btn" onClick={() => void markAll()}>{t("nt.markAll")}</button>
          </div>
          {err && <p className="error" role="alert">{err}</p>}
          {items === null && <p className="muted">{t("admin.loading")}</p>}
          {items !== null && items.length === 0 && <p className="muted">{t("nt.empty")}</p>}
          <ul className="nt-list">
            {(items ?? []).map((n) => (
              <li key={n.id} className={"nt-row" + (n.readAt ? "" : " unread")}>
                <button className="nt-open" onClick={() => void markOne(n)}>
                  <strong>{kindLabel(n.kind)}</strong>
                  <small className="muted">{new Date(n.createdAt * 1000).toLocaleString("en")}</small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Join-an-organization panel + my requests (for any signed-in user). */
export function JoinPanel() {
  const orgs = useStore((s) => s.orgs);
  const [slug, setSlug] = useState("");
  const [info, setInfo] = useState<{ name: string; allowJoinRequests: boolean } | null>(null);
  const [mine, setMine] = useState<JoinReq[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [okMsg, setOkMsg] = useState("");

  const loadMine = async () => {
    const r = await fetch("/api/me/join-requests").catch(() => null);
    if (!r || !r.ok) { setMine([]); return; }
    setMine((await r.json()).requests ?? []);
  };
  useEffect(() => { void loadMine(); }, []);

  const lookup = async () => {
    setErr(""); setOkMsg(""); setInfo(null);
    if (!slug.trim()) return;
    const r = await fetch("/api/orgs/" + encodeURIComponent(slug.trim()) + "/join-info").catch(() => null);
    if (!r || !r.ok) { setErr(t("join.noSuchOrg")); return; }
    setInfo(await r.json());
  };
  const request = async () => {
    if (busy || !info) return;
    setBusy(true); setErr("");
    const r = await fetch("/api/orgs/" + encodeURIComponent(slug.trim()) + "/join-requests", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) { setErr((j as { error?: string }).error ?? t("on.error")); setBusy(false); return; }
    setBusy(false); setInfo(null); setSlug(""); setOkMsg(t("join.sent"));
    await loadMine();
  };
  const cancel = async (id: number) => {
    await fetch("/api/join-requests/" + id + "/cancel", { method: "POST" }).catch(() => {});
    await loadMine();
  };

  return (
    <section className="dept-section" aria-label={t("join.title")}>
      <h2>{t("join.title")}</h2>
      <form className="field row" onSubmit={(e) => { e.preventDefault(); void lookup(); }}>
        <input placeholder={t("join.slugHint")} value={slug} onChange={(e) => setSlug(e.target.value)} aria-label={t("join.slugHint")} />
        <button className="primary">{t("join.lookup")}</button>
      </form>
      {info && (
        <div className="invite-banner" role="status">
          <strong>{info.name}</strong>
          {info.allowJoinRequests
            ? <button className="primary" disabled={busy} onClick={() => void request()}>{t("join.request")}</button>
            : <span className="muted">{t("join.closed")}</span>}
        </div>
      )}
      {okMsg && <p className="muted" role="status">{okMsg}</p>}
      {err && <p className="error" role="alert">{err}</p>}
      {mine !== null && mine.length > 0 && (
        <ul className="dept-list">{mine.map((jr) => (
          <li key={jr.id} className="dept-row">
            <span>{jr.orgName} <small className="muted">/{jr.orgSlug}</small></span>
            <span className="pill">{jr.status === "pending" ? t("invite.status.pending") : jr.status === "approved" ? t("join.status.approved") : jr.status === "rejected" ? t("join.status.rejected") : jr.status === "cancelled" ? t("join.status.cancelled") : t("invite.status.expired")}</span>
            {jr.status === "pending" && <button className="btn" onClick={() => void cancel(jr.id)}>{t("join.cancel")}</button>}
          </li>
        ))}</ul>
      )}
      {orgs.length === 0 && mine !== null && mine.length === 0 && <p className="muted">{t("join.hint")}</p>}
    </section>
  );
}

/** Admin review of the organization's join requests. */
export function JoinRequestsAdmin({ orgSlug, canManage }: { orgSlug: string; canManage: boolean }) {
  const [reqs, setReqs] = useState<JoinReq[] | null>(null);
  const [err, setErr] = useState("");
  const load = async () => {
    const r = await fetch("/api/orgs/" + orgSlug + "/join-requests").catch(() => null);
    if (!r || !r.ok) { setReqs([]); return; }
    setReqs((await r.json()).requests ?? []);
  };
  useEffect(() => { if (canManage) void load(); }, [orgSlug, canManage]);
  const decide = async (id: number, verb: "approve" | "reject") => {
    setErr("");
    const r = await fetch(`/api/orgs/${orgSlug}/join-requests/${id}/${verb}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
    }).catch(() => null);
    if (!r || !r.ok) { const j = r ? await r.json().catch(() => ({})) : {}; setErr((j as { error?: string }).error ?? t("on.error")); return; }
    await load();
  };
  if (!canManage) return null;
  return (
    <section className="dept-section" aria-label={t("join.adminTitle")}>
      <h2>{t("join.adminTitle")}</h2>
      {err && <p className="error" role="alert">{err}</p>}
      {reqs === null && <p className="muted">{t("admin.loading")}</p>}
      {reqs !== null && reqs.length === 0 && <p className="muted">{t("nt.empty")}</p>}
      <ul className="dept-list">{(reqs ?? []).map((jr) => (
        <li key={jr.id} className="dept-row">
          <span>{jr.name} <small className="muted">{jr.email}</small>
            {jr.message ? <small className="muted"> · {jr.message}</small> : null}</span>
          <span className="pill">{jr.status === "pending" ? t("invite.status.pending") : jr.status === "approved" ? t("join.status.approved") : jr.status === "rejected" ? t("join.status.rejected") : jr.status === "cancelled" ? t("join.status.cancelled") : t("invite.status.expired")}</span>
          {jr.status === "pending" && (
            <>
              <button className="primary" onClick={() => void decide(jr.id, "approve")}>{t("join.approve")}</button>
              <button className="btn" onClick={() => void decide(jr.id, "reject")}>{t("join.reject")}</button>
            </>
          )}
        </li>
      ))}</ul>
    </section>
  );
}
