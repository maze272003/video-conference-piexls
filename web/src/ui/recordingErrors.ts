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
  return REC_ERRORS[error] ?? null;
}
