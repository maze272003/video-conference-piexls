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
}

export interface RoomSummary {
  id: string;
  name: string;
  access?: string;
  capacity?: number;
  archived?: boolean;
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
  status: Status;
  office: string;
  mediaAvailable: boolean;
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
  /** The latest administrator announcement, until dismissed. */
  announcement: { name: string; text: string } | null;
  spotlight: { id: number; name: string; me: boolean; state: ConvState } | null;
  platformAdmin?: boolean;
}

const load = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? { ...d, ...JSON.parse(v) } : d;
  } catch {
    return d;
  }
};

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
  status: "available",
  office: "",
  mediaAvailable: false,
  consent: localStorage.getItem("tilework.consent") === "1",
  roster: new Map(),
  conv: null,
  chat: [],
  unread: 0,
  settings: load<Settings>("tilework.settings", { eco: false, maxVideos: 6, audioOnly: false, debug: false, sounds: true, notify: false, minimap: true }),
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
  announcement: null,
  spotlight: null,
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
