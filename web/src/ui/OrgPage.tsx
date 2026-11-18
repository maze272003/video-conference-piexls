import { useEffect, useState } from "react";
import { useStore } from "../store";
import { refreshMe } from "./App";
import { OrgSwitcher } from "./OrgSwitcher";
import { Departments } from "./Departments";
import { t, type Key } from "../i18n";

/** Organization dashboard: identity, stats, department management, settings for admins. */
export function OrgPage() {
  const activeOrg = useStore((s) => s.activeOrg);
  const myName = useStore((s) => s.myName);
  const guestJoin = useStore((s) => s.guestJoin);
  const [stats, setStats] = useState<{ members?: number; departments?: number; createdAt?: number } | null>(null);
  const [settings, setSettings] = useState(false);
  const [entering, setEntering] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let live = true;
    if (!activeOrg) return;
    fetch("/api/orgs/" + activeOrg.slug)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { members?: number; departments?: number; createdAt?: number } | null) => {
        if (live && j) setStats({ members: j.members, departments: j.departments, createdAt: j.createdAt });
      })
      .catch(() => {});
    return () => { live = false; };
  }, [activeOrg]);

  // the active organization disappeared from the user's memberships: re-sync with the server
  useEffect(() => {
    if (!activeOrg) void refreshMe();
  }, [activeOrg]);

  if (!activeOrg) return <div className="boot" />;

  const enterOffice = async () => {
    if (entering) return;
    setEntering(true);
    const r = await fetch("/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: myName || activeOrg.name }),
    }).catch(() => null);
    if (r && r.ok) await refreshMe();
    else {
      setErr(t("org.enterError"));
      setEntering(false);
    }
  };

  return (
    <main className="org-page">
      <header className="org-nav">
        <OrgSwitcher />
        <span className="spacer" />
      </header>
      <div className="org-card">
        <span className="org-avatar big" aria-hidden="true">{activeOrg.name.slice(0, 2).toUpperCase()}</span>
        <div>
          <h1>{activeOrg.name}</h1>
          <div className="muted">/organizations/{activeOrg.slug}</div>
        </div>
        <div className="org-stats">
          <span className="pill">{t(roleKey(activeOrg.myRole))}</span>
          {stats?.members !== undefined && <span className="pill">{t("org.membersCount", { n: stats.members })}</span>}
          {stats?.departments !== undefined && <span className="pill">{t("org.departmentsCount", { n: stats.departments })}</span>}
          {stats?.createdAt ? <span className="muted">{t("org.createdOn", { date: new Date(stats.createdAt * 1000).toLocaleDateString("en") })}</span> : null}
        </div>
        {(activeOrg.myRole === "owner" || activeOrg.myRole === "admin") && (
          <button className="btn" onClick={() => setSettings(true)}>{t("org.settings")}</button>
        )}
        {guestJoin && (
          <button className="primary" disabled={entering} onClick={() => void enterOffice()}>{t("org.enter")}</button>
        )}
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      <Departments />
      {settings && <OrgSettings slug={activeOrg.slug} onClose={() => setSettings(false)} />}
    </main>
  );
}

function roleKey(role: string): Key {
  return role === "owner" ? "on.ownerRole" : role === "admin" ? "on.adminRole" : role === "guest" ? "on.guestRole" : "on.memberRole";
}

function OrgSettings(props: { slug: string; onClose: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [allowJoinRequests, setAllowJoinRequests] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/orgs/" + props.slug)
      .then((r) => r.json())
      .then((j: { name?: string; slug?: string; description?: string; allowJoinRequests?: boolean }) => {
        setName(j.name ?? "");
        setSlug(j.slug ?? "");
        setDescription(j.description ?? "");
        setAllowJoinRequests(!!j.allowJoinRequests);
        setLoaded(true);
      })
      .catch(() => setErr(t("org.settingsError")));
  }, [props.slug]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    setSaved(false);
    const body: Record<string, unknown> = {};
    if (name.trim()) body.name = name.trim();
    if (slug.trim() && slug.trim() !== props.slug) body.slug = slug.trim();
    body.description = description.trim();
    body.allowJoinRequests = allowJoinRequests;
    const r = await fetch("/api/orgs/" + props.slug, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = (await r.json().catch(() => ({}))) as { slug?: string; error?: string };
    if (!r.ok) {
      const key: Partial<Record<string, Key>> = {
        "slug already in use": "on.slugTaken",
        "invalid slug: use 2-63 lowercase letters, digits and hyphens; it cannot be a reserved word": "on.slugInvalid",
      };
      setErr(j.error && key[j.error] ? t(key[j.error]!) : j.error ?? t("org.settingsError"));
      setBusy(false);
      return;
    }
    setSaved(true);
    setBusy(false);
    if (j.slug && j.slug !== props.slug) history.replaceState(null, "", "/organizations/" + j.slug);
    await refreshMe();
  };

  if (!loaded) return <main className="join"><form className="join-card"><p className="muted">{t("admin.loading")}</p></form></main>;

  return (
    <main className="join">
      <form className="join-card onboarding-form" onSubmit={submit}>
        <h1>{t("org.settings")}</h1>
        <label className="field">
          <span>{t("on.orgName")}</span>
          <input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>{t("on.orgSlug")}</span>
          <input maxLength={63} value={slug} onChange={(e) => setSlug(e.target.value)} />
          <small className="slug-preview">{t("on.urlPreview", { url: "/organizations/" + (slug || "…") })}</small>
        </label>
        <label className="field">
          <span>{t("on.orgDescription")}</span>
          <textarea maxLength={300} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="field row">
          <input type="checkbox" checked={allowJoinRequests} onChange={(e) => setAllowJoinRequests(e.target.checked)} />
          <span>{t("org.joinRequests")}</span>
        </label>
        {err && <p className="error" role="alert">{err}</p>}
        {saved && <p className="muted" role="status">{t("org.settingsSaved")}</p>}
        <button className="primary" disabled={busy}>{t("note.save")}</button>
        <button type="button" className="btn" onClick={props.onClose}>{t("keys.close")}</button>
      </form>
    </main>
  );
}
