import { useSyncExternalStore } from "react";
import type { AvatarSpec, ObjectReply, Person, Prop, Role, Status } from "./net/protocol";

export interface ChatMsg {
  id: number;
  sc: "o" | "g" | "d";
  from: number;
  to?: number;
  text: string;
  ts: number;
  n?: string; // sender name, for history entries whose author is offline
}

export type ConvState = "connecting" | "live" | "reconnecting" | "failed";
export interface Conv {
  kind: "p" | "r";
  name: string;
  members: number[];
  state: ConvState;
}

export interface Settings {
  eco: boolean;
  maxVideos: number;
  audioOnly: boolean;
  debug: boolean;
  sounds: boolean;
  notify: boolean;
  minimap: boolean;
  /** Screen share mode: true = low-latency motion @30fps; false = sharp text @15fps. */
  shareSmooth?: boolean;
  /** Office sidebar collapsed to the icon rail (desktop). */
  sidebarRail?: boolean;
  /** High-contrast theme for low-vision users. */
  highContrast?: boolean;
  /** Reduced motion: "auto" follows prefers-reduced-motion; "on"/"off" override it. */
  reducedMotion?: "auto" | "on" | "off";
}

export interface MediaPrefs {
  micOn: boolean;
  camOn: boolean;
  micId: string;
  camId: string;
  spkId: string;
}

export interface AuthMethods {
  password: boolean;
  github: boolean;
  google: boolean;
}

export interface OrgSummary {
  id: number;
  slug: string;
  name: string;
  myRole: string;
  status?: string;
}

export interface ActiveOrg {
  id: number;
  slug: string;
  name: string;
  myRole: string;
  onboardingDone?: boolean;
  onboardingStep?: number;
  status?: string;
}

export interface TeamSummary {
  id: number;
  slug: string;
  name: string;
  description?: string;
  status?: string;
  deptId?: number;
  deptName?: string;
  members?: number;
  myRole?: string;
}

export interface WorkspaceSummary {
  id: number;
  slug: string;
  name: string;
  access?: string;
  teamId?: number;
  teamName?: string;
  description?: string;
  myRole?: string;
  archived?: boolean;
}

export interface RoomSummary {
  id: string;
  name: string;
  access?: string;
  capacity?: number;
  archived?: boolean;
}

export interface RoomPerms {
  enter: boolean;
  view: boolean;
  moderate: boolean;
  manage: boolean;
  role: string;
}

/** A room row from GET /api/orgs/{org}/workspaces/{ws}/rooms (point-in-time occupancy). */
export interface DirRoom {
  id: string;
  name: string;
  access?: string;
  capacity?: number;
  archived?: boolean;
  occupancy?: number;
  myPerms?: RoomPerms;
}

export interface PresenceEntry {
  userId: number;
  name: string;
  status: string;
  workspace: string;
}

export interface OrgMemberEntry {
  id: number;
  name: string;
  email?: string;
  role?: string;
}

export interface TeamMemberEntry {
  userId: number;
  name: string;
  email?: string;
  role: string;
}

/** Read-mostly directory the office sidebar renders. Null arrays are loading; empty arrays
 *  are empty; the *Failed flags mark fetch failures so sections render alert + retry
 *  instead of a false empty state. */
export interface Directory {
  orgSlug: string;
  teams: TeamSummary[] | null;
  teamsFailed: boolean;
  workspaces: WorkspaceSummary[] | null;
  wsFailed: boolean;
  rooms: Record<number, DirRoom[] | null>;
  roomFailed: Record<number, boolean>;
  teamMembers: Record<string, TeamMemberEntry[] | null>;
  teamMembersFailed: Record<string, boolean>;
  members: OrgMemberEntry[] | null;
  membersFailed: boolean;
  presence: PresenceEntry[] | null;
  loadError: boolean;
}

export interface State {
  phase: "boot" | "auth" | "onboarding" | "join" | "play" | "org";
  /** The session is signed in to an account (email/password or a provider). */
  authed: boolean;
  authMethods: AuthMethods | null;
  myName: string;
  /** The server allows a name-only join without an account (dev or public demo). */
  guestJoin: boolean;
  orgs: OrgSummary[];
  activeOrg: ActiveOrg | null;
  conn: "connecting" | "open" | "reconnecting" | "replaced";
  meId: number;
  role: Role;
  /** per-member office map-editor grant / org role (server truth from hello) */
  mapEdit: boolean;
  status: Status;
  statusUntil: number | null; // own busy-timer end (epoch ms), display only — the server decides
  office: string;
  mediaAvailable: boolean;
  /** Meeting recording is configured on this server (hello cfg.rec). */
  recAvailable: boolean;
  consent: boolean;
  roster: Map<number, Person>;
  conv: Conv | null;
  chat: ChatMsg[];
  unread: number;
  settings: Settings;
  prefs: MediaPrefs;
  mic: boolean;
  cam: boolean;
  sharing: boolean;
  deviceError: string;
  shareEnded?: boolean;
  currentArea: string;
  toast: string;
  myAvatar: AvatarSpec;
  /** One-off message shown on the join screen (for example after being removed). */
  notice: string;
  /** Set when this server is a public demo: content resets periodically. */
  demo: { resetHours: number; nextReset: number } | null;
  nearby: Prop | null;
  object: ObjectReply | null;
  following: { id: number; name: string } | null;
  leadRequest: { id: number; name: string } | null;
  locked: number[];
  knock: { id: number; name: string; area: string } | null;
  boardKey: string;
  /** The local player runs (Shift held, or "always run" on). */
  running: boolean;
  /** Somebody waved at me (shown until dismissed). */
  wave: { id: number; name: string } | null;
  /** Visible people per map area (index), for the minimap. */
  areaCounts: number[];
  /** Live-call count per map area (index, same order as areaCounts): people in that area's room-group call. */
  areaCallCounts: number[];
  /** The latest administrator announcement, until dismissed. */
  announcement: { name: string; text: string } | null;
  /** A new server build was deployed (hello cfg.ver differs from the acknowledged one). */
  updateAvailable: boolean;
  spotlight: { id: number; name: string; me: boolean; state: ConvState } | null;
  /** Active recording of the room group we are in (banner + indicator state). */
  rec: { id: number; by: number; name: string; since: number } | null;
  /** Recording row ids whose banner was dismissed (only the latest is kept). */
  recDismissed: number | null;
  meetingOpen: boolean;
  meetingSuppress: string | null;
  transcript: { u: number; n: string; x: string; ts: number }[];
  platformAdmin?: boolean;
  /** Sidebar navigation into a dashboard while the session stays office-bound (§2.6). */
  dashNav: boolean;
  /** Expanded sidebar section ids, per organization slug. */
  navExpanded: Record<string, string[]>;
  /** Org directory cache for the sidebar (teams, workspaces, rooms, members, presence). */
  dir: Directory | null;
}

const load = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? { ...d, ...JSON.parse(v) } : d;
  } catch {
    return d;
  }
};

let highContrast = false;
try {
  const stored = localStorage.getItem('tilework.highContrast');
  if (stored === '1') highContrast = true;
} catch { /* private mode: keep default false */ }

const initial: State = {
  phase: "boot",
  authed: false,
  authMethods: null,
  myName: "",
  guestJoin: false,
  orgs: [],
  activeOrg: null,
  conn: "connecting",
  meId: 0,
  role: "member",
  mapEdit: false,
  status: "available",
  statusUntil: null,
  office: "",
  mediaAvailable: false,
  recAvailable: false,
  consent: localStorage.getItem("tilework.consent") === "1",
  roster: new Map(),
  conv: null,
  chat: [],
  unread: 0,
  settings: load<Settings>("tilework.settings", { eco: false, maxVideos: 6, audioOnly: false, debug: false, sounds: true, notify: false, minimap: true, sidebarRail: false, highContrast, reducedMotion: "auto" }),
  prefs: load<MediaPrefs>("tilework.prefs", { micOn: true, camOn: false, micId: "", camId: "", spkId: "" }),
  mic: false,
  cam: false,
  sharing: false,
  deviceError: "",
  currentArea: "",
  toast: "",
  myAvatar: load<AvatarSpec>("tilework.avatar", { sk: 1, hs: 0, hc: 1, sh: 4, pa: 1 }),
  notice: "",
  demo: null,
  nearby: null,
  object: null,
  following: null,
  leadRequest: null,
  locked: [],
  knock: null,
  boardKey: "",
  running: false,
  wave: null,
  areaCounts: [],
  areaCallCounts: [],
  announcement: null,
  updateAvailable: false,
  spotlight: null,
  rec: null,
  recDismissed: null,
  meetingOpen: false,
  meetingSuppress: null,
  transcript: [],
  dashNav: (() => {
    try { return sessionStorage.getItem("tilework.dashNav") === "1"; } catch { return false; }
  })(),
  navExpanded: load<Record<string, string[]>>("tilework.nav", {}),
  dir: null,
};

let state = initial;
const subs = new Set<() => void>();

export const getState = () => state;
export function setState(p: Partial<State>) {
  state = { ...state, ...p };
  subs.forEach((f) => f());
}
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => sel(state),
  );
}

export function saveSettings(s: Partial<Settings>) {
  const settings = { ...state.settings, ...s };
  localStorage.setItem("tilework.settings", JSON.stringify(settings));
  setState({ settings });
}
export function setHighContrast(on: boolean) {
  setState({ settings: { ...state.settings, highContrast: on } });
  try {
    localStorage.setItem('tilework.highContrast', on ? '1' : '0');
  } catch { /* private mode: ignore */ }
}
export function savePrefs(p: Partial<MediaPrefs>) {
  const prefs = { ...state.prefs, ...p };
  localStorage.setItem("tilework.prefs", JSON.stringify(prefs));
  setState({ prefs });
}
export function saveAvatar(a: AvatarSpec) {
  localStorage.setItem("tilework.avatar", JSON.stringify(a));
  setState({ myAvatar: a });
}

let toastTimer = 0;
export function toast(msg: string, ms = 4000) {
  setState({ toast: msg });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => setState({ toast: "" }), ms);
}

const DASH_KEY = "tilework.dashNav";

/** Sidebar dashboard navigation (§2.6 of docs/virtual-office-sidebar-redesign.md):
 *  persists in sessionStorage so F5 on a dashboard stays a dashboard, never crosses
 *  tabs, and is removed by enter / sign-out / org switch / a popstate off the URL. */
export function setDashNav(v: boolean) {
  try {
    if (v) sessionStorage.setItem(DASH_KEY, "1");
    else sessionStorage.removeItem(DASH_KEY);
  } catch { /* private mode */ }
  setState({ dashNav: v });
}

export function clearDashNav() {
  setDashNav(false);
}

export function setNavExpanded(slug: string, ids: string[]) {
  const next = { ...state.navExpanded, [slug]: ids };
  try { localStorage.setItem("tilework.nav", JSON.stringify(next)); } catch { /* private mode */ }
  setState({ navExpanded: next });
}
