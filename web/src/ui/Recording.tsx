import { useCallback, useEffect, useState } from "react";
import { setState, useStore } from "../store";
import { t } from "../i18n";
import { recordingErrorKey } from "./recordingErrors";
import { Modal } from "./Modal";
import { XIcon } from "./Icons";

/** Recording awareness UI (roadmap §2.1): consent banner, live indicator and the
 *  per-room recordings dialog. Server truth arrives as {t:"rec"} frames and the conv
 *  join payload; this file only renders and acts on it. */

export interface RecordingRow {
  id: number;
  status: "running" | "completed" | "failed" | "ended" | "deleted" | string;
  startedBy: number;
  startedAt: number;
  endedAt: number;
  sizeBytes: number;
  areaId?: string;
  error?: string;
}

function mmss(ms: number): string {
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function recStatusKey(status: string): keyof typeof recStatuses {
  return status in recStatuses ? (status as keyof typeof recStatuses) : "rec.status.ended";
}

const recStatuses = {
  "rec.status.running": true,
  "rec.status.completed": true,
  "rec.status.failed": true,
  "rec.status.ended": true,
} as const;

/** Small red timer pill for the topbar. The live region carries a STATIC label (a
 *  mutating role=status would re-announce every second); the ticking text is hidden. */
export function RecordingIndicator() {
  const rec = useStore((s) => s.rec);
  const [, force] = useState(0);
  useEffect(() => {
    if (!rec) return;
    const id = window.setInterval(() => force((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [rec]);
  if (!rec) return null;
  return (
    <span className="pill rec-pill" title={t("rec.liveTitle")}>
      <span className="rec-dot" aria-hidden="true" />
      <span aria-hidden="true">REC</span>
      <span className="rec-timer" aria-hidden="true">{mmss(Date.now() - rec.since)}</span>
      <span className="vh" role="status">{t("rec.liveTitle")}</span>
    </span>
  );
}

/** The consent banner shown while the room group you are in is being recorded. */
export function RecordingBanner() {
  const rec = useStore((s) => s.rec);
  const dismissed = useStore((s) => s.recDismissed);
  const roster = useStore((s) => s.roster);
  if (!rec || dismissed === rec.id) return null;
  const name = roster.get(rec.by)?.n || rec.name || t("rec.someone");
  return (
    <div className="rec-banner" role="status">
      <span className="rec-dot big" aria-hidden="true" />
      <span className="rec-banner-text">
        <b>{t("rec.bannerTitle", { name })}</b>
        <span>{t("rec.bannerBody")}</span>
      </span>
      <button className="btn" onClick={() => { try { localStorage.setItem("rec-dismissed", String(rec.id)); } catch { /* private mode */ } setState({ recDismissed: rec.id }); }} aria-label={t("rec.dismiss")} title={t("rec.dismiss")}><XIcon size={16} /></button>
    </div>
  );
}

/** Recordings of one room: start/stop for moderators, playback, admin delete. */
export function RoomRecordingsDialog(props: { orgSlug: string; wsSlug: string; roomId: string; roomName: string; canModerate: boolean; canAdmin: boolean; onClose: () => void }) {
  const { orgSlug, wsSlug, roomId } = props;
  const [rows, setRows] = useState<RecordingRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(""); // "" | "start" | "stop" | "delete:<id>"
  const [err, setErr] = useState("");
  const base = `/api/orgs/${orgSlug}/workspaces/${wsSlug}/rooms/${roomId}/recordings`;
  const reload = useCallback(async () => {
    try {
      const r = await fetch(base, { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { recordings?: RecordingRow[] };
      setRows(j.recordings ?? []);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [base]);
  useEffect(() => { void reload(); }, [reload]);

  // while something is recording (or finalizing) the list refreshes itself
  const live = rows?.some((r) => r.status === "running") ?? false;
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => void reload(), 5000);
    return () => window.clearInterval(id);
  }, [live, reload]);

  const act = async (kind: "start" | "stop" | "delete", id?: number) => {
    if (busy) return;
    setBusy(kind === "delete" ? `delete:${id}` : kind);
    setErr("");
    try {
      let r: Response;
      if (kind === "start") r = await fetch(base, { method: "POST" });
      else if (kind === "stop") r = await fetch(`${base}/${id}/stop`, { method: "POST" });
      else r = await fetch(`/api/orgs/${orgSlug}/recordings/${id}`, { method: "DELETE" });
      if (!r.ok) {
        // the server sends its reason as {"error": "..."} — show it instead of one
        // generic sentence; unmapped bodies and parse failures keep the generic text
        const body: unknown = await r.json().catch(() => null);
        setErr(t(recordingErrorKey(body) ?? "rec.actionFailed"));
      }
    } catch {
      setErr(t("rec.actionFailed"));
    }
    setBusy("");
    void reload();
  };

  const running = rows?.find((r) => r.status === "running");
  return (
    <Modal title={t("rec.dialogTitle", { room: props.roomName })} onClose={props.onClose} wide variant="system">
      {props.canModerate && (
        <div className="rec-actions">
          {running
            ? <button className="primary" disabled={busy !== ""} onClick={() => void act("stop", running.id)}>{busy === "stop" ? t("rec.stopping") : t("rec.stop")}</button>
            : <button className="primary" disabled={busy !== ""} onClick={() => void act("start")}>{busy === "start" ? t("rec.starting") : t("rec.start")}</button>}
          <span className="muted rec-hint">{t("rec.hint")}</span>
        </div>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      {failed && (
        <button className="sb-note sb-retry" role="alert" onClick={() => void reload()}>
          {t("nav.loadError")} · {t("nav.retry")}
        </button>
      )}
      {rows === null && !failed && <p className="muted">{t("admin.loading")}</p>}
      {rows !== null && rows.length === 0 && !failed && <p className="muted">{t("rec.empty")}</p>}
      <ul className="rec-list">
        {(rows ?? []).map((r) => (
          <li key={r.id} className="rec-row">
            <span className={"rec-status st-" + r.status}>{t(recStatusKey(r.status))}</span>
            <span className="rec-meta">
              <span>{new Date(r.startedAt * 1000).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })}</span>
              <span>{r.status === "running" ? t("rec.ongoing") : r.endedAt > 0 ? mmss((r.endedAt - r.startedAt) * 1000) : ""}</span>
              {r.sizeBytes > 0 && <span>{(r.sizeBytes / 1024).toFixed(0)} kB</span>}
            </span>
            {r.status === "completed" && (
              <audio controls preload="none" src={`${base}/${r.id}/media`} aria-label={t("rec.play", { room: props.roomName })} />
            )}
            {r.status === "failed" && r.error && <span className="rec-error" role="alert">{r.error}</span>}
            {props.canAdmin && (
              <button className="btn" disabled={busy !== ""} onClick={() => { if (window.confirm(t("rec.deleteConfirm"))) void act("delete", r.id); }}>
                {busy === `delete:${r.id}` ? t("rec.deleting") : t("rec.delete")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
