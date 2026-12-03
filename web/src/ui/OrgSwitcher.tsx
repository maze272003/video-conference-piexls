import { useState } from "react";
import { setDashNav, useStore, type OrgSummary } from "../store";
import { refreshMe, signOut } from "./App";
import { t, type Key } from "../i18n";
import { ChevronDownIcon, PlusIcon } from "./Icons";

const previewSlug = (name: string, slug: string) => {
  const base = (slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return base.slice(0, 63);
};

/** Microsoft-Teams-style switcher: active org, all memberships, create action. */
export function OrgSwitcher() {
  const orgs = useStore((s) => s.orgs);
  const activeOrg = useStore((s) => s.activeOrg);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(-1);

  const switchTo = async (slug: string, index: number) => {
    if (busy >= 0) return;
    setBusy(index);
    const r = await fetch("/api/orgs/" + slug + "/switch", { method: "POST" }).catch(() => null);
    setBusy(-1);
    setOpen(false);
    if (r && r.ok) {
      history.pushState(null, "", "/organizations/" + slug);
      setDashNav(false); // the server unbound the office; the flag must not survive the switch
      await refreshMe();
    }
  };

  const roleKey = (role: string): Key | null =>
    role === "owner" ? "on.ownerRole" : role === "admin" ? "on.adminRole" : role === "member" ? "on.memberRole" : role === "guest" ? "on.guestRole" : null;

  return (
    <div className="org-switcher">
      <button className="org-switcher-btn" aria-haspopup="menu" aria-expanded={open}
        aria-label={t("org.switch")} onClick={() => setOpen(!open)}>
        <span className="org-avatar" aria-hidden="true">
          {activeOrg ? activeOrg.name.slice(0, 2).toUpperCase() : <PlusIcon size={16} />}
        </span>
        <span className="org-switcher-name">
          {activeOrg ? activeOrg.name : t("org.none")}
          {activeOrg && <small className="muted">{t(roleKey(activeOrg.myRole) ?? "on.memberRole")}</small>}
        </span>
        <ChevronDownIcon size={16} />
      </button>
      {open && (
        <div className="org-menu" role="menu">
          {orgs.map((o, i) => (
            <OrgRow key={o.id} org={o} active={activeOrg?.id === o.id} busy={busy === i}
              roleKey={roleKey(o.myRole)} onPick={() => void switchTo(o.slug, i)} />
          ))}
          <button role="menuitem" className="org-row create" onClick={() => { setOpen(false); setCreating(true); }}>
            <PlusIcon size={16} /> {t("org.create")}
          </button>
          <button role="menuitem" className="org-row" onClick={() => { setOpen(false); void signOut(); }}>
            {t("auth.signout")}
          </button>
        </div>
      )}
      {creating && <CreateOrgDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function OrgRow(props: { org: OrgSummary; active: boolean; busy: boolean; roleKey: Key | null; onPick: () => void }) {
  return (
    <button role="menuitem" className={"org-row" + (props.active ? " active" : "")} disabled={props.busy} onClick={props.onPick}>
      <span className="org-avatar" aria-hidden="true">{props.org.name.slice(0, 2).toUpperCase()}</span>
      <span className="org-row-name">
        {props.org.name}
        <small className="muted">{t(props.roleKey ?? "on.memberRole")}</small>
      </span>
      {props.active && <span className="vh">{t("org.active")}</span>}
    </button>
  );
}

/** Create-organization dialog used from the switcher and the onboarding wizard. */
export function CreateOrgDialog(props: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const preview = previewSlug(name, slug);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/orgs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), slug: preview || undefined, description: description.trim() }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        const key: Partial<Record<string, Key>> = {
          "slug already in use": "on.slugTaken",
          "name must have 2 to 60 characters": "on.nameRange",
          "description too long": "on.descriptionLong",
        };
        setErr(j.error && key[j.error] ? t(key[j.error]!) : j.error ?? t("on.error"));
        setBusy(false);
        return;
      }
      props.onClose();
      history.pushState(null, "", "/organizations/" + (j as { slug?: string }).slug);
      await refreshMe(); // the server's onboardingDone=false routes to wizard step 2
    } catch {
      setErr(t("on.error"));
      setBusy(false);
    }
  };

  return (
    <div className="onboarding">
      <main className="join">
        <form className="join-card onboarding-form" onSubmit={submit}>
          <h1>{t("on.welcome")}</h1>
          <p className="muted">{t("on.welcomeHint")}</p>
          <label className="field">
            <span>{t("on.orgName")}</span>
            <input autoFocus maxLength={60} required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>{t("on.orgSlug")}</span>
            <input maxLength={63} placeholder={previewSlug(name, "")} value={slug} onChange={(e) => setSlug(e.target.value)} />
            <small className="slug-preview">{t("on.urlPreview", { url: "/organizations/" + (preview || "…") })}</small>
          </label>
          <label className="field">
            <span>{t("on.orgDescription")}</span>
            <textarea maxLength={300} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          {err && <p className="error" role="alert">{err}</p>}
          <button className="primary" disabled={busy || !name.trim()}>{t("on.create")}</button>
          <button type="button" className="btn" onClick={props.onClose}>{t("keys.close")}</button>
        </form>
      </main>
    </div>
  );
}
