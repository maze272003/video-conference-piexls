import { useState } from "react";
import { t } from "../i18n";
import { Modal } from "./Modal";

type Invite = { id: number; invitedEmail?: string; type: string; role: string; status: string; uses: number; maxUses: number };

/** Create-invitation dialog (owner/admin). Uses the existing organization invitation
 *  endpoints — the same flow OrgHome has always used, in a modal shell. */
export function InviteMembersDialog({ orgSlug, onClose, onCreated }: { orgSlug: string; onClose: () => void; onCreated?: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [uses, setUses] = useState(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    setCopied(false);
    try {
      const r = await fetch(`/api/orgs/${orgSlug}/invitations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "org", email: email.trim() || undefined, role, maxUses: uses }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string; url?: string };
      if (!r.ok) {
        setErr(j.error ?? t("on.error"));
        setBusy(false);
        return;
      }
      setLink(j.url ?? "");
      setEmail("");
      setBusy(false);
      onCreated?.();
    } catch {
      setErr(t("on.error"));
      setBusy(false);
    }
  };

  return (
    <Modal title={t("invite.create")} onClose={onClose} variant="system">
      <form className="dept-form" onSubmit={create}>
        <label className="field"><span>{t("invite.email")}</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="field"><span>{t("invite.role")}</span>
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="member">{t("on.memberRole")}</option>
            <option value="admin">{t("on.adminRole")}</option>
            <option value="guest">{t("on.guestRole")}</option>
          </select></label>
        <label className="field"><span>{t("invite.uses")}</span><input type="number" min={1} value={uses} onChange={(e) => setUses(Number(e.target.value))} /></label>
        {err && <p className="error" role="alert">{err}</p>}
        {link && <p className="slug-preview" role="status">{link} <button type="button" className="btn" onClick={() => { navigator.clipboard?.writeText(link); setCopied(true); }}>{t("invite.copyLink")}</button>{copied ? <span className="muted">{t("invite.copied")}</span> : null}</p>}
        <button className="primary" disabled={busy}>{t("note.save")}</button>
        <button type="button" className="btn" onClick={onClose}>{t("keys.close")}</button>
      </form>
    </Modal>
  );
}

export type { Invite };
