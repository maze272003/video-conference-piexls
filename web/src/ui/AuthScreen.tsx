import { useEffect, useState } from "react";
import { setState, useStore } from "../store";
import { t, type Key } from "../i18n";
import { routeMe } from "./App";

type Mode = "login" | "register" | "recover";

const oauthErrorKey: Record<string, Key> = {
  denied: "auth.oauth.denied",
  state: "auth.oauth.state",
  exchange: "auth.oauth.exchange",
  email: "auth.oauth.email",
  registered: "auth.oauth.registered",
};

/** Account screen: password sign-in/registration, GitHub and Google, password recovery. */
export function AuthScreen() {
  const methods = useStore((s) => s.authMethods);
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const guestAllowed = useStore((s) => s.guestJoin);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const e = params.get("authError");
    if (e) {
      setErr(t(oauthErrorKey[e] ?? "auth.error.default"));
      params.delete("authError");
      const q = params.size ? "?" + params.toString() : "";
      history.replaceState(null, "", location.pathname + q);
    }
  }, []);

  const finish = async () => {
    const r = await fetch("/api/me").then((r) => r.json()).catch(() => null);
    if (r) routeMe(r);
    else setState({ phase: "join" });
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    const path = mode === "login" ? "/api/auth/login" : mode === "register" ? "/api/auth/register" : "/api/auth/recover";
    const body = mode === "login"
      ? { email, password }
      : mode === "register"
        ? { email, password, name: name || email.split("@")[0] }
        : { email, code, newPassword: password };
    try {
      const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json().catch(() => ({}))) as { recoveryCodes?: string[]; error?: string };
      if (!r.ok) {
        const key: Record<string, Key> = {
          "invalid email or password": "auth.error.credentials",
          "email already registered": "auth.error.exists",
          "password must have 10 to 128 characters": "auth.error.weak",
          "invalid email": "auth.error.email",
          "rate limited": "auth.error.rate",
        };
        setErr(t(key[j.error ?? ""] ?? "auth.error.default"));
        setBusy(false);
        return;
      }
      if (j.recoveryCodes?.length) {
        setRecoveryCodes(j.recoveryCodes);
        setBusy(false);
        return; // codes are shown exactly once before moving on
      }
      await finish();
    } catch {
      setErr(t("auth.error.default"));
      setBusy(false);
    }
  };

  if (recoveryCodes) {
    return (
      <main className="join">
        <form className="join-card" onSubmit={(e) => { e.preventDefault(); void finish(); }}>
          <h1>{t("auth.codes.title")}</h1>
          <p className="muted">{t("auth.codes.hint")}</p>
          <ul className="recovery-codes">
            {recoveryCodes.map((c) => <li key={c}><code>{c}</code></li>)}
          </ul>
          <button className="primary" disabled={busy}>{t("auth.codes.continue")}</button>
        </form>
      </main>
    );
  }

  const social = (
    <div className="auth-social">
      {methods?.github && <a className="btn" href="/api/auth/oauth/github/start">{t("auth.github")}</a>}
      {methods?.google && <a className="btn" href="/api/auth/oauth/google/start">{t("auth.google")}</a>}
    </div>
  );

  return (
    <main className="join">
      <form className="join-card" onSubmit={submit}>
        <h1>{mode === "recover" ? t("auth.recover.title") : t("auth.title")}</h1>
        <p className="muted">{mode === "recover" ? t("auth.recover.hint") : t("auth.subtitle")}</p>
        {mode !== "recover" && (
          <div className="chips" role="tablist" aria-label={t("auth.title")}>
            {(["login", "register"] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m} className={"chip" + (mode === m ? " on" : "")} onClick={() => { setMode(m); setErr(""); }}>{t(m === "login" ? "auth.tab.login" : "auth.tab.register")}</button>
            ))}
          </div>
        )}
        {mode !== "recover" && social}
        {mode !== "recover" && <p className="muted or">{t("auth.or")}</p>}
        <label className="field">
          <span>{t("auth.email")}</span>
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {mode === "register" && (
          <label className="field">
            <span>{t("auth.name")}</span>
            <input maxLength={24} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        {mode !== "recover" && (
          <label className="field">
            <span>{t("auth.password")}</span>
            <input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "register" ? 10 : 1} value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        {mode === "recover" && (
          <>
            <label className="field">
              <span>{t("auth.recoveryCode")}</span>
              <input required value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <label className="field">
              <span>{t("auth.newPassword")}</span>
              <input type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
          </>
        )}
        {err && <p className="error" role="alert">{err}</p>}
        <button className="primary" disabled={busy}>
          {t(mode === "login" ? "auth.submit.loginEmail" : mode === "register" ? "auth.submit.register" : "auth.submit.recover")}
        </button>
        <div className="auth-links">
          {mode === "login" && (
            <button type="button" className="link" onClick={() => { setMode("recover"); setErr(""); }}>{t("auth.forgot")}</button>
          )}
          {mode !== "login" && (
            <button type="button" className="link" onClick={() => { setMode("login"); setErr(""); }}>{t("auth.back")}</button>
          )}
          {guestAllowed && (
            <button type="button" className="link" onClick={() => setState({ phase: "join" })}>{t("auth.guest")}</button>
          )}
        </div>
      </form>
    </main>
  );
}
