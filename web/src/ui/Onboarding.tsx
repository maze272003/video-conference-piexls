import { useEffect, useState } from "react";
import { useStore } from "../store";
import { signOut, refreshMe } from "./App";
import { t, type Key } from "../i18n";

const previewSlug = (name: string, slug: string) => {
  const base = (slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return base.slice(0, 63);
};

/** Onboarding wizard: 1 organization → 2 confirm → 3 first team → 4 first workspace.
 * The server's onboarding_step decides which step renders (refresh-safe, no local flags). */
export function Onboarding() {
  const orgs = useStore((s) => s.orgs);
  const activeOrg = useStore((s) => s.activeOrg);
  // step 2 (confirmation) and step 3 (team form) share the server's "organization created"
  // state; Continue switches locally, the team create advances the server step to 3.
  const [teamForm, setTeamForm] = useState(false);
  const step = orgs.length === 0 ? 1 : activeOrg?.onboardingStep === 3 ? 4 : activeOrg?.onboardingStep !== 2 || teamForm ? 3 : 2;

  return (
    <main className="join">
      <div className="join-card onboarding">
        <button type="button" className="link onboarding-signout" onClick={() => { void signOut(); }}>{t("auth.signout")}</button>
        <div className="onboarding-steps" aria-label={t("on.progress")}>
          {[1, 2, 3, 4].map((n) => (
            <span key={n} className={"step" + (step >= n ? " on" : "")}>{n}</span>
          ))}
        </div>
        {step === 1 ? <Step1 /> : step === 2 ? <Step2 onContinue={() => setTeamForm(true)} /> : step === 3 ? <Step3 /> : <Step4 />}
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
      <button type="button" className="btn" onClick={() => { location.href = "/?join=1"; }}>{t("join.instead")}</button>
    </form>
  );
}

function Step2(props: { onContinue: () => void }) {
  const activeOrg = useStore((s) => s.activeOrg);
  const orgs = useStore((s) => s.orgs);
  const org = activeOrg ?? orgs[0];
  const [busy, setBusy] = useState(false);
  if (!org) return null;
  const initials = org.name.slice(0, 2).toUpperCase();

  // both actions leave the wizard: leaving without completing would strand the user here
  // (routeMe re-enters onboarding while onboarding_done is false on the server)
  const finish = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await refreshMe();
    } finally {
      setBusy(false);
      props.onContinue(); // stay in the wizard: the team form is step 3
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
      <button className="btn" disabled={busy} onClick={() => void finish()}>{t("on.skipForNow")}</button>
    </div>
  );
}


/** Step 3: create the first team. The creator becomes the team owner. */
function Step3() {
  const activeOrg = useStore((s) => s.activeOrg);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const preview = (slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim() || !activeOrg) return;
    setBusy(true);
    setErr("");
    const r = await fetch("/api/orgs/" + activeOrg.slug + "/teams", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), slug: preview || undefined }),
    }).catch(() => null);
    if (!r || !r.ok) {
      const j = r ? await r.json().catch(() => ({})) : {};
      setErr((j as { error?: string }).error ?? t("on.error"));
      setBusy(false);
      return;
    }
    await refreshMe(); // onboardingStep=3 renders step 4
  };

  return (
    <form className="onboarding-form" onSubmit={submit}>
      <h1>{t("on.teamReadyTitle")}</h1>
      <p className="muted">{t("on.teamReadyHint")}</p>
      <label className="field"><span>{t("team.name")}</span>
        <input autoFocus maxLength={60} required value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field"><span>{t("team.slugLabel")}</span>
        <input maxLength={63} placeholder={preview} value={slug} onChange={(e) => setSlug(e.target.value)} />
        <small className="slug-preview">{t("on.urlPreview", { url: "/organizations/" + (activeOrg?.slug ?? "…") + "/teams/" + (preview || "…") })}</small></label>
      {err && <p className="error" role="alert">{err}</p>}
      <button className="primary" disabled={busy || !name.trim()}>{t("on.createTeam")}</button>
    </form>
  );
}

/** Step 4: create the first workspace (starter office template), or skip for now. */
function Step4() {
  const activeOrg = useStore((s) => s.activeOrg);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const preview = (slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);

  const create = async (withOffice: boolean) => {
    if (busy || !activeOrg) return;
    setBusy(true);
    setErr("");
    if (withOffice) {
      const r = await fetch("/api/orgs/" + activeOrg.slug + "/workspaces", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: (name.trim() || "Team Office"), slug: preview || undefined, teamId: undefined, access: "org" }),
      }).catch(() => null);
      if (!r || !r.ok) {
        const j = r ? await r.json().catch(() => ({})) : {};
        setErr((j as { error?: string }).error ?? t("on.error"));
        setBusy(false);
        return;
      }
    } else {
      await fetch("/api/orgs/" + activeOrg.slug + "/onboarding/complete", { method: "POST" }).catch(() => {});
    }
    await refreshMe();
  };

  return (
    <form className="onboarding-form" onSubmit={(e) => { e.preventDefault(); void create(true); }}>
      <h1>{t("on.wsReadyTitle")}</h1>
      <p className="muted">{t("on.wsReadyHint")}</p>
      <label className="field"><span>{t("ws.name")}</span>
        <input maxLength={60} required value={name} onChange={(e) => setName(e.target.value)} placeholder={t("ws.defaultName")} /></label>
      <label className="field"><span>{t("on.orgSlug")}</span>
        <input maxLength={63} placeholder={preview} value={slug} onChange={(e) => setSlug(e.target.value)} />
        <small className="slug-preview">{t("on.urlPreview", { url: "/organizations/" + (activeOrg?.slug ?? "…") + "/workspaces/" + (preview || "…") })}</small></label>
      {err && <p className="error" role="alert">{err}</p>}
      <button className="primary" disabled={busy}>{t("on.createWorkspace")}</button>
      <button type="button" className="btn" disabled={busy} onClick={() => void create(false)}>{t("on.skipForNow")}</button>
    </form>
  );
}
