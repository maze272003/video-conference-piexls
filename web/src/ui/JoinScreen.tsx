import { useEffect, useState } from "react";
import { AvatarCanvas, AvatarEditor } from "./AvatarEditor";
import { PET_KINDS } from "../game/art/pets";
import { saveAvatar, setState, useStore } from "../store";
import { t, type Key } from "../i18n";
import { refreshMe } from "./App";
import { acceptInvite } from "./invite";
import { ChevronDownIcon, ChevronRightIcon } from "./Icons";

export function JoinScreen() {
  const av = useStore((s) => s.myAvatar);
  const [name, setName] = useState(() => localStorage.getItem("tilework.name") ?? "");
  const inviteToken = new URLSearchParams(location.search).get("invite") ?? "";
  const [inv, setInv] = useState<{ organization: string; team?: string; role: string; inviter?: string } | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [inviteErr, setInviteErr] = useState("");
  useEffect(() => {
    if (!inviteToken) return;
    fetch("/api/invitations/" + inviteToken).then((r) => r.json()).then((j) => {
      if (j.error) {
        setInv(null);
        // a 429 on the preview is the shared auth bucket, not a bad token
        const mapped: Record<string, Key> = {
          revoked: "invite.state.revoked",
          exhausted: "invite.state.exhausted",
          expired: "invite.state.expired",
          "rate limited": "auth.error.rate",
        };
        setInviteErr(mapped[j.error] ? t(mapped[j.error]) : t("invite.state.invalid"));
      } else {
        setInv(j);
      }
    }).catch(() => setInv(null));
  }, [inviteToken]); // eslint-disable-line
  const accept = async () => {
    if (accepting) return;
    setAccepting(true);
    const r = await acceptInvite(inviteToken);
    if (!r.ok) {
      if (r.status === 401) {
        // not signed in: the account screen keeps the token in the URL
        location.href = "/?invite=" + inviteToken + "&auth=1";
        return;
      }
      // server error strings are never rendered raw: known ones map to i18n keys
      const key: Record<string, Key> = { "rate limited": "auth.error.rate" };
      setInviteErr(t(key[r.error ?? ""] ?? "on.error"));
      setAccepting(false);
      return;
    }
    history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await refreshMe();
  };

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const notice = useStore((s) => s.notice);
  const demo = useStore((s) => s.demo);
  const authed = useStore((s) => s.authed);
  const myName = useStore((s) => s.myName);
  const invite = new URLSearchParams(location.search).get("invite") ?? "";

  const signOutAndNotice = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    history.replaceState(null, "", "/");
    setState({ authed: false, myName: "", activeOrg: null, orgs: [], notice: t("auth.signedOut"), phase: "auth" });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim(), avatar: av, invite }) });
      if (!r.ok) throw new Error(String(r.status));
      if (invite) history.replaceState(null, "", location.pathname); // do not keep the invite token in the address bar
      localStorage.setItem("tilework.name", name.trim());
      setState({ phase: "play" });
    } catch {
      setErr(t("join.error"));
      setBusy(false);
    }
  };

  return (
    <>
    <main className="join">
      {inv && (
        <div className="invite-banner" role="status">
          <strong>{inv.organization}</strong>
          {inv.team ? <span className="muted"> · {inv.team}</span> : null}
          <span className="pill">{inv.role}</span>
          {inv.inviter ? <span className="muted"> · {t("invite.by", { who: inv.inviter })}</span> : null}
          <button className="primary" disabled={accepting}
            onClick={() => void accept()}>
            {accepting ? t("invite.accepting") : t("invite.accept")}
          </button>
        </div>
      )}
      {inviteErr && <p className="error" role="alert">{inviteErr}</p>}
      <form className="join-card join-form" onSubmit={submit}>
        <h1>{t("join.title")}</h1>
        {notice && <p className="error" role="alert">{notice}</p>}
        {authed ? (
          <p className="auth-links">
            {t("auth.joinHint", { name: myName })}{" "}
            <button type="button" className="link" onClick={() => void signOutAndNotice()}>{t("auth.signout")}</button>
          </p>
        ) : (
          <p className="auth-links">
            <button type="button" className="link" onClick={() => setState({ phase: "auth" })}>{t("auth.tab.login")}</button>
          </p>
        )}
        {demo && (
          <div className="demo-note" role="note">
            <strong>{t("demo.title")}</strong>
            <p>{t("demo.join", { hours: demo.resetHours })}</p>
            <p><a href="https://github.com/guhcostan/tilework" target="_blank" rel="noopener noreferrer">{t("demo.repo")}</a></p>
          </div>
        )}
        <p className="muted">{t("join.subtitle")}</p>
        <div className="join-main">
          <div className="join-identity">
            <label className="field">
              <span>{t("join.name")}</span>
              <input autoFocus maxLength={24} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {err && <p className="error" role="alert">{err}</p>}
            <div className="join-enter">
              <button className="primary" disabled={busy || !name.trim()} aria-describedby={!name.trim() ? "join-enter-hint" : undefined}>{t("join.enter")}</button>
              {!name.trim() && <p className="join-hint" id="join-enter-hint">{t("join.nameHint")}</p>}
            </div>
          </div>
          <div className="join-customize">
            <button type="button" className="join-disclosure" aria-expanded={customOpen} aria-controls="join-avatar-panel" onClick={() => setCustomOpen(!customOpen)}>
              <span className="jd-preview" aria-hidden="true">
                <AvatarCanvas av={av} dir={0} size={1} />
              </span>
              <span className="jd-text">
                <span className="jd-title">{t("join.customize")}</span>
                <span className="jd-sub">{t("join.customizePet", { pet: t(`pet.${PET_KINDS[av.pt ?? 0]}` as Key) })}</span>
              </span>
              <span className="jd-arrow" aria-hidden="true">{customOpen ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}</span>
            </button>
            <div id="join-avatar-panel" className="join-editor" hidden={!customOpen}>
              <AvatarEditor value={av} onChange={saveAvatar} />
            </div>
          </div>
        </div>
      </form>
    </main>
    </>
  );
}
