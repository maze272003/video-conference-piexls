import type { Key } from "../i18n";

// The server's stable error strings (server/internal/httpapi/recording.go) mapped to
// dialog messages. Anything else — including the org-level delete route's errors such
// as "admin only" — intentionally falls back to the generic rec.actionFailed text.
const REC_ERRORS: Record<string, Key> = {
  "recording is not configured on this server": "rec.err.notConfigured",
  "recording backend unavailable": "rec.err.backend",
  "no live meeting in this room": "rec.err.noMeeting",
  "already recording": "rec.err.already",
  "moderator only": "rec.err.moderator",
};

/** Maps one failed recording action's parsed JSON body to its message key, or null. */
export function recordingErrorKey(body: unknown): Key | null {
  const error = (body as { error?: unknown } | null | undefined)?.error;
  if (typeof error !== "string") return null;
  // own keys only: a plain-object lookup would also resolve prototype names
  // ("__proto__", "constructor") to inherited members, which are not message keys
  return Object.hasOwn(REC_ERRORS, error) ? REC_ERRORS[error] : null;
}

// The server's raw recording statuses (store/recordings.go: "running" | "completed" |
// "failed" | "ended") mapped to their label keys. Keyed by the RAW status and returning
// the i18n key — the plan's test pins recStatusKey("running") === "rec.status.running".
const REC_STATUSES: Record<string, Key> = {
  running: "rec.status.running",
  completed: "rec.status.completed",
  failed: "rec.status.failed",
  ended: "rec.status.ended",
};

/** Maps a recording status to its label key; own keys only — `in` would also resolve
 *  prototype names ("constructor") to inherited members, and a raw status must become an
 *  i18n key, never render as raw text. Unknown statuses fall back to "ended". */
export function recStatusKey(status: string): Key {
  return Object.hasOwn(REC_STATUSES, status) ? REC_STATUSES[status] : "rec.status.ended";
}
