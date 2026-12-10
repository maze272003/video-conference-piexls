// Room lookup for the meeting workspace: which org workspace holds a named room, and
// that room's transcript backfill. Extracted from MeetingWorkspace's inline effect chain
// (VideoDock.ts) so the resolution rules are unit-tested (web/test/roomLookup.test.ts).
// The inline version searched only the FIRST workspace, never checked r.ok and could not
// be cancelled; the tests were red against a faithful port of that logic before this
// module was hardened. fetch is injectable for node --test, mirroring invite.ts. The
// meeting-layer e2e scenario covers the panel swap only: the suite's server has no
// recording/egress configured, so there is no transcript history to backfill in a real
// browser run.

export interface TrLine { u: number; n: string; x: string; ts: number; }

/** Minimal structural type of fetch, so the chain runs under node --test. */
export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** A resolved room: enough context for the transcript backfill and the recordings dialog. */
export interface RoomRef {
  orgSlug: string;
  wsSlug: string;
  roomId: string;
  roomName: string;
  /** the room row's permission block (the recordings dialog gates moderation actions) */
  myPerms?: { moderate?: boolean } | null;
  /** activeOrg.myRole from /api/me (owner/admin gate in the recordings dialog) */
  myRole?: string;
}

/** Resolve the org's active workspace list and find the room by name.
 * Every hop checks r.ok (an error body that happens to parse as valid JSON must never
 * be followed into the org tree), every workspace is searched in order (a room may live
 * in any of them, and one broken workspace must not hide the room in the next), and an
 * aborted signal stops the chain — the caller went away and a late response must not
 * clobber fresh state. */
export async function resolveRoom(roomName: string, fetchImpl: FetchLike = fetch, signal?: AbortSignal): Promise<RoomRef | null> {
  const gone = () => signal?.aborted === true;
  const meR = await fetchImpl("/api/me", { signal });
  if (!meR.ok || gone()) return null;
  const meJ = await meR.json() as { activeOrg?: { slug?: string; myRole?: string } };
  const org = meJ?.activeOrg?.slug;
  if (!org || gone()) return null;
  const wsR = await fetchImpl("/api/orgs/" + org + "/workspaces", { signal });
  if (!wsR.ok || gone()) return null;
  const wss = await wsR.json() as { workspaces?: { slug?: string }[] };
  for (const w of wss?.workspaces ?? []) {
    const wsSlug = w?.slug;
    if (!wsSlug || gone()) continue;
    const roomsR = await fetchImpl("/api/orgs/" + org + "/workspaces/" + wsSlug + "/rooms", { signal });
    if (!roomsR.ok || gone()) continue; // one broken workspace must not end the search
    const rooms = await roomsR.json() as { rooms?: { name?: string; id?: number | string; myPerms?: { moderate?: boolean } }[] };
    const room = (rooms?.rooms ?? []).find((x) => x?.name === roomName);
    if (room?.id != null && !gone()) {
      return { orgSlug: org, wsSlug, roomId: String(room.id), roomName, myPerms: room.myPerms ?? null, myRole: meJ?.activeOrg?.myRole };
    }
  }
  return null;
}

/** Full backfill chain: resolve the room, then fetch its transcript lines. Returns null
 * on any failure or abort — the live transcript keeps rendering either way. */
export async function fetchRoomTranscript(roomName: string, fetchImpl: FetchLike = fetch, signal?: AbortSignal): Promise<TrLine[] | null> {
  const ref = await resolveRoom(roomName, fetchImpl, signal);
  if (!ref || signal?.aborted) return null;
  const linesR = await fetchImpl("/api/orgs/" + ref.orgSlug + "/workspaces/" + ref.wsSlug + "/rooms/" + ref.roomId + "/transcripts", { signal });
  if (!linesR.ok || signal?.aborted) return null;
  const lines = await linesR.json() as { lines?: TrLine[] };
  return Array.isArray(lines?.lines) ? lines.lines : null;
}
