import { useEffect, useState } from "react";
import { useStore } from "../store";
import { refreshMe } from "./App";
import { t, type Key } from "../i18n";

const previewSlug = (name: string, slug: string) => {
  const base = (slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return base.slice(0, 63);
};

/** Onboarding wizard, steps 1–2: create the organization, then confirm the setup. */
export function Onboarding() {
  const orgs = useStore((s) => s.orgs);
  const step = orgs.length === 0 ? 1 : 2;

  return (
    <main className="join">
      <div className="join-card onboarding">
        <div className="onboarding-steps" aria-label={t("on.progress")}>
          <span className={"step" + (step >= 1 ? " on" : "")}>1</span>
          <span className="step-line" aria-hidden="true" />
          <span className={"step" + (step >= 2 ? " on" : "")}>2</span>
        </div>
        {step === 1 ? <Step1 /> : <Step2 />}
      </div>
    </main>
  );
}

function Step1() {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false); // set after a successful create: blocks double submits

  const preview = previewSlug(name, slug);
  useEffect(() => { if (done) void refreshMe(); }, [done]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || done || !name.trim()) return;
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
      setDone(true); // server state now says step 2; refreshMe flips the wizard
    } catch {
      setErr(t("on.error"));
      setBusy(false);
    }
  };

  return (
    <form className="onboarding-form" onSubmit={submit}>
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
      <button className="primary" disabled={busy || done || !name.trim()}>{t("on.create")}</button>
    </form>
  );
}

function Step2() {
  const activeOrg = useStore((s) => s.activeOrg);
  const org = activeOrg ?? useStore((s) => s.orgs)[0];
  const [busy, setBusy] = useState(false);
  if (!org) return null;
  const initials = org.name.slice(0, 2).toUpperCase();

  // both actions leave the wizard: leaving without completing would strand the user here
  // (routeMe re-enters onboarding while onboarding_done is false on the server)
  const finish = async () => {
    if (busy) return;
    setBusy(true);
    await fetch("/api/orgs/" + org.slug + "/onboarding/complete", { method: "POST" }).catch(() => {});
    try {
      await refreshMe();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="onboarding-form">
      <h1>{t("on.created")}</h1>
      <div className="org-card">
        <span className="org-avatar" aria-hidden="true">{initials}</span>
        <div>
          <strong>{org.name}</strong>
          <div className="muted">/{org.slug}</div>
          <span className="pill">{t("on.ownerRole")}</span>
        </div>
      </div>
      <small className="muted slug-preview">{t("on.urlPreview", { url: "/organizations/" + org.slug })}</small>
      <button className="primary" disabled={busy} onClick={() => void finish()}>{t("on.continueSetup")}</button>
      <button className="btn" disabled={busy} onClick={() => void finish()}>{t("on.gotoDashboard")}</button>
    </div>
  );
}
