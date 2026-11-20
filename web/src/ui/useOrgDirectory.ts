import { useEffect } from "react";
import { getState, setState, type Directory, type DirRoom, type OrgMemberEntry, type PresenceEntry, type TeamMemberEntry } from "../store";

const PRESENCE_MS = 30000;

function patch(orgSlug: string, p: Partial<Directory>) {
  const d = getState().dir;
  if (!d || d.orgSlug !== orgSlug) return; // stale guard: a previous org never overwrites the new one
  setState({ dir: { ...d, ...p } });
}

/** fetch + json that treats HTTP 4xx/5xx as failures (fetch only rejects on network errors). */
async function j(r: Response) {
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

/** Directory data for the office sidebar: teams, workspaces, members and presence (30 s +
 *  focus), with lazy per-workspace rooms and per-team members. Guests fetch nothing (the
 *  server 403s every directory endpoint for them). */
export function useOrgDirectory(orgSlug: string, role: string, attempt = 0) {
  const guest = !orgSlug || role === "guest";
  useEffect(() => {
    if (guest) {
      // no gated fetches — and never leave another org's directory in the store
      if (getState().dir !== null) setState({ dir: null });
      return;
    }
    setState({ dir: { orgSlug, teams: null, teamsFailed: false, workspaces: null, wsFailed: false, rooms: {}, roomFailed: {}, teamMembers: {}, teamMembersFailed: {}, members: null, membersFailed: false, presence: null, loadError: false } });
    let live = true;
    const ok = () => live && getState().dir?.orgSlug === orgSlug;
    fetch(`/api/orgs/${orgSlug}/teams`).then(j).then((x: { teams?: Directory["teams"] }) => ok() && patch(orgSlug, { teams: x.teams ?? [], teamsFailed: false })).catch(() => ok() && patch(orgSlug, { teams: [], teamsFailed: true, loadError: true }));
    fetch(`/api/orgs/${orgSlug}/workspaces`).then(j).then((x: { workspaces?: Directory["workspaces"] }) => ok() && patch(orgSlug, { workspaces: x.workspaces ?? [], wsFailed: false })).catch(() => ok() && patch(orgSlug, { workspaces: [], wsFailed: true, loadError: true }));
    fetch(`/api/orgs/${orgSlug}/members`).then(j).then((x: { members?: OrgMemberEntry[] }) => ok() && patch(orgSlug, { members: x.members ?? [], membersFailed: false })).catch(() => ok() && patch(orgSlug, { members: [], membersFailed: true, loadError: true }));
    const loadPresence = () => {
      fetch(`/api/orgs/${orgSlug}/presence`).then(j).then((x: { online?: PresenceEntry[] }) => ok() && patch(orgSlug, { presence: x.online ?? [] })).catch(() => { /* keep the last good list */ });
    };
    loadPresence();
    const iv = setInterval(loadPresence, PRESENCE_MS);
    window.addEventListener("focus", loadPresence);
    return () => {
      live = false;
      clearInterval(iv);
      window.removeEventListener("focus", loadPresence);
      if (getState().dir?.orgSlug === orgSlug) setState({ dir: null }); // unmount: never leave a directory behind
    };
  }, [orgSlug, guest, attempt]);
}

/** Rooms of one workspace: re-fetched on every expand (occupancy is point-in-time). */
export function loadRooms(orgSlug: string, wsSlug: string, wsId: number) {
  const d = getState().dir;
  if (!d || d.orgSlug !== orgSlug) return;
  patch(orgSlug, { rooms: { ...d.rooms, [wsId]: null }, roomFailed: { ...d.roomFailed, [wsId]: false } });
  fetch(`/api/orgs/${orgSlug}/workspaces/${wsSlug}/rooms`).then(j).then((x: { rooms?: DirRoom[] }) => {
    const cur = getState().dir;
    if (!cur || cur.orgSlug !== orgSlug) return;
    patch(orgSlug, { rooms: { ...cur.rooms, [wsId]: x.rooms ?? [] } });
  }).catch(() => {
    const cur = getState().dir;
    if (!cur || cur.orgSlug !== orgSlug) return;
    patch(orgSlug, { rooms: { ...cur.rooms, [wsId]: [] }, roomFailed: { ...cur.roomFailed, [wsId]: true } });
  });
}

/** Members of one team, loaded when the team's Members item expands. */
export function loadTeamMembers(orgSlug: string, teamSlug: string) {
  const d = getState().dir;
  if (!d || d.orgSlug !== orgSlug) return;
  patch(orgSlug, { teamMembers: { ...d.teamMembers, [teamSlug]: null }, teamMembersFailed: { ...d.teamMembersFailed, [teamSlug]: false } });
  fetch(`/api/orgs/${orgSlug}/teams/${teamSlug}/members`).then(j).then((x: { members?: TeamMemberEntry[] }) => {
    const cur = getState().dir;
    if (!cur || cur.orgSlug !== orgSlug) return;
    patch(orgSlug, { teamMembers: { ...cur.teamMembers, [teamSlug]: x.members ?? [] } });
  }).catch(() => {
    const cur = getState().dir;
    if (!cur || cur.orgSlug !== orgSlug) return;
    patch(orgSlug, { teamMembers: { ...cur.teamMembers, [teamSlug]: [] }, teamMembersFailed: { ...cur.teamMembersFailed, [teamSlug]: true } });
  });
}
