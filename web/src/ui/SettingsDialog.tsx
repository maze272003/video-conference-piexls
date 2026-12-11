import { useState } from "react";
import { activeMedia, media, spotlightMedia } from "../media/MediaManager";
import { session } from "../session";
import { signOut } from "./App";
import { saveAvatar, saveSettings, toast, useStore } from "../store";
import type { AvatarSpec } from "../net/protocol";
import { AvatarEditor } from "./AvatarEditor";
import { askNotifyPermission } from "../notify";
import { t } from "../i18n";
import { Modal } from "./Modal";
import { XIcon } from "./Icons";

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const s = useStore((x) => x.settings);
  const meId = useStore((x) => x.meId);
  const myName = useStore((x) => x.roster.get(x.meId)?.n ?? "");
  const myAvatar = useStore((x) => x.myAvatar);
  const [name, setName] = useState(myName);
  const [avatar, setAvatar] = useState<AvatarSpec>(useStore((x) => x.roster.get(x.meId)?.av) ?? myAvatar);
  // two-step confirmation for sign out, the pattern AdminDialog uses for member removal
  const [confirmOut, setConfirmOut] = useState(false);
  const saveProfile = async () => {
    const r = await fetch("/api/profile", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim(), avatar }) });
    if (!r.ok) return toast(t("settings.profileError"));
    saveAvatar(avatar);
    localStorage.setItem("tilework.name", name.trim());
    toast(t("settings.profileSaved"));
  };
  return (
    <Modal title={t("settings.title")} onClose={onClose} variant="system">
      <button type="button" className="modal-x" aria-label={t("win.close")} onClick={onClose}><XIcon size={16} /></button>
      <div className="modal-body">
        {meId > 0 && (
          <section className="settings-sec">
            <h3>{t("settings.profile")}</h3>
            <div className="field">
              <span>{t("join.name")}</span>
              <input maxLength={24} value={name} onChange={(e) => setName(e.target.value)} aria-label={t("join.name")} />
              <AvatarEditor value={avatar} onChange={setAvatar} />
            </div>
          </section>
        )}
        <section className="settings-sec">
          <h3>{t("settings.sec.av")}</h3>
          <label className="check">
            <input type="checkbox" checked={s.audioOnly} onChange={(e) => { saveSettings({ audioOnly: e.target.checked }); if (e.target.checked) void activeMedia().setCam(false); media.applySubscriptions(); spotlightMedia.applySubscriptions(); }} />
            <span>{t("media.audioOnly")}</span>
          </label>
          <label className="field">
            <span>{t("settings.videoLimit")}: {s.maxVideos}</span>
            <input type="range" min={1} max={12} value={s.maxVideos} onChange={(e) => { saveSettings({ maxVideos: Number(e.target.value) }); media.applySubscriptions(); }} />
          </label>
        </section>
        <section className="settings-sec">
          <h3>{t("settings.sec.perf")}</h3>
          <label className="check">
            <input type="checkbox" checked={s.eco} onChange={(e) => { saveSettings({ eco: e.target.checked, maxVideos: e.target.checked ? Math.min(s.maxVideos, 3) : s.maxVideos }); session.setEco(e.target.checked); media.applySubscriptions(); }} />
            <span>{t("settings.eco")}<small className="muted"> — {t("settings.ecoHint")}</small></span>
          </label>
          <label className="check">
            <input type="checkbox" checked={s.shareSmooth !== false} onChange={(e) => { saveSettings({ shareSmooth: e.target.checked }); }} />
            <span>{t("settings.shareSmooth")}<small className="muted"> — {t("settings.shareSmoothHint")}</small></span>
          </label>
          <label className="check">
            <input type="checkbox" checked={s.minimap} onChange={(e) => saveSettings({ minimap: e.target.checked })} />
            <span>{t("settings.minimap")}</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={s.debug} onChange={(e) => saveSettings({ debug: e.target.checked })} />
            <span>{t("settings.debug")}</span>
          </label>
        </section>
        <section className="settings-sec">
          <h3>{t("settings.sec.notifications")}</h3>
          <label className="check">
            <input type="checkbox" checked={s.sounds} onChange={(e) => saveSettings({ sounds: e.target.checked })} />
            <span>{t("settings.sounds")}</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={s.notify} onChange={async (e) => {
              const on = e.target.checked;
              if (on && !(await askNotifyPermission())) return toast(t("settings.notifyDenied"));
              saveSettings({ notify: on });
            }} />
            <span>{t("settings.notify")}</span>
          </label>
        </section>
        <section className="settings-sec">
          <h3>{t("settings.sec.access")}</h3>
          <label className="field" htmlFor="motion-select">
            <span>{t("settings.motion")}</span>
            <select id="motion-select" value={s.reducedMotion ?? "auto"}
              onChange={(e) => saveSettings({ reducedMotion: e.target.value as "auto" | "on" | "off" })}>
              <option value="auto">{t("settings.motionAuto")}</option>
              <option value="on">{t("settings.motionOn")}</option>
              <option value="off">{t("settings.motionOff")}</option>
            </select>
          </label>
        </section>
        {meId > 0 && (
          <section className="settings-sec">
            <h3>{t("settings.sec.account")}</h3>
            <div className="settings-danger">
              <p className="muted">{t("settings.signoutHint")}</p>
              <div className="inline">
                {confirmOut ? (
                  <>
                    <button className="btn danger" onClick={() => { void signOut(); }}>{t("settings.signoutConfirm")}</button>
                    <button className="btn" onClick={() => setConfirmOut(false)}>{t("media.cancel")}</button>
                  </>
                ) : (
                  <button className="btn danger" onClick={() => setConfirmOut(true)}>{t("auth.signout")}</button>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
      <div className="modal-foot">
        <div className="modal-actions">
          {meId > 0 && <button className="primary" onClick={() => { void saveProfile(); }} disabled={!name.trim()}>{t("settings.saveProfile")}</button>}
          <button className="btn" onClick={onClose}>{t("settings.close")}</button>
        </div>
      </div>
    </Modal>
  );
}
