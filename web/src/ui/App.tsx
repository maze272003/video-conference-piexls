import { useEffect } from "react";
import type { ReactNode } from "react";
import type { ActiveOrg, OrgSummary } from "../store";
import { AuthScreen } from "./AuthScreen";
import { Onboarding } from "./Onboarding";
import { OrgPage } from "./OrgHome";
import { TeamPage, WorkspacePage } from "./TeamPage";
import { JoinScreen } from "./JoinScreen";
import { PlatformConsole } from "./PlatformConsole";
import { OfficeScreen } from "./OfficeScreen";
import { MotionSync } from "./MotionSync";
import { getState, setDashNav, setState, useStore } from "../store";

interface Me {
  platformAdmin?: boolean;
  authenticated?: boolean;
  inOffice?: boolean;
  name?: string;
  auth?: { password: boolean; github: boolean; google: boolean };
  orgs?: OrgSummary[];
  activeOrg?: ActiveOrg | null;
  dev?: boolean;
  demo?: { resetHours: number; nextReset: number } | null;
}

/** Re-fetches /api/me and re-routes (after create/switch/onboarding actions). */
/** Ends the session server-side and resets the client to the signed-out state.
 * Shared by the org switcher, settings dialog, onboarding wizard and the join screen. */
export async function signOut() {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  history.replaceState(null, "", "/");
  setDashNav(false);
  lastMe = null; // a stale payload must not resurrect authenticated UI on Back after sign-out
  try {
    localStorage.removeItem("tilework.nav");
    localStorage.removeItem("tilework.note");
  } catch { /* private mode */ }
  // the directory belongs to the signed-out account: a same-tab sign-in as another
  // account must never see it (even for one frame, per the security review)
  setState({ authed: false, myName: "", activeOrg: null, orgs: [], phase: "auth", navExpanded: {}, dir: null });
}

export async function refreshMe() {
  // A failed or error-status refresh must never mutate the current phase: an offline
  // refocus in the office or mid-onboarding keeps its state; only an authoritative
  // (2xx) response may re-route.
  try {
    const r = await fetch("/api/me");
    if (!r.ok) return;
    const j = await r.json();
    if (j) routeMe(j as Me);
  } catch {
    // transient network failure: keep the current UI state
  }
}

// A membership granted while the user is online (join approval, invitation accepted in
// another tab, platform suspension) must surface without a re-login: re-derive account
// state whenever the window regains focus, like the notification bell already does.
if (typeof window !== "undefined") {
  let lastFocusSync = 0;
  window.addEventListener("focus", () => {
    const now = Date.now();
    if (now - lastFocusSync < 5000) return; // rapid tab switches must not spam /api/me
    lastFocusSync = now;
    void refreshMe();
  });
}

/** Applies /api/me to the store and picks the first screen. Server state decides onboarding. */
let lastMe: Me | null = null; // popstate re-routes from the last payload; no refetch on Back/Forward
export function routeMe(j: Me) {  lastMe = j;
  const guestJoin = !!(j.dev || j.demo);
  const orgs = j.orgs ?? [];
  const activeOrg = j.activeOrg ?? null;
  const invite = new URLSearchParams(location.search).get("invite");
  if (j.authenticated) {
    // A: no organization yet -> wizard step 1. B: org created, wizard not finished -> step 2.
    // C/D: existing members go to their office or the organization dashboard. An office invite
    // link always wins: joining the invited office must not be hijacked by the wizard.
    let phase: "onboarding" | "play" | "org" | "join" = "org";
    if (invite) phase = "join";
    else if (new URLSearchParams(location.search).get("join")) phase = "org"; // the join-an-organization escape
    else if (!orgs.length && !j.inOffice) phase = "onboarding";
    else if (activeOrg && activeOrg.onboardingDone === false && !j.inOffice) phase = "onboarding";
    else if (j.inOffice) phase = "play";
    // Sidebar dash navigation (§2.6): a pushed /organizations/… URL shows the dashboard even
    // though the session is still office-bound; the focus refresher must not yank it back.
    if (phase === "play" && getState().dashNav && location.pathname.startsWith("/organizations/")) phase = "org";
    // empty-slug guard (plan §3.1 1C): a dashboard phase without an active org routes to
    // the first membership's dashboard URL — replaceState only (no popstate ping-pong),
    // skipped for the ?join=1 escape whose empty-slug OrgPage is deliberate
    if (phase === "org" && !activeOrg?.slug && orgs.length > 0 &&
        !new URLSearchParams(location.search).get("join") &&
        !location.pathname.startsWith("/organizations/")) {
      history.replaceState(null, "", "/organizations/" + orgs[0].slug);
    }
    setState({ authed: true, myName: j.name ?? "", authMethods: j.auth ?? null, guestJoin,
      orgs, activeOrg, phase, demo: j.demo ?? null, platformAdmin: !!j.platformAdmin });
    return;
  }
  setState({ authed: false, myName: "", authMethods: j.auth ?? null, guestJoin,
    orgs: [], activeOrg: null, phase: guestJoin || invite ? "join" : "auth", demo: j.demo ?? null });
}

// Popstate: re-derive dashNav from the popped-to URL and re-route from the last /api/me
// payload. isTrusted ignores JoinScreen's synthetic dispatch (the invite flow re-routes
// itself right after); genuine Back/Forward get the office ⇄ dashboard round trip.
if (typeof window !== "undefined") {
  window.addEventListener("popstate", (e: PopStateEvent) => {
    if (!e.isTrusted || !lastMe) return;
    const onDash = location.pathname.startsWith("/organizations/") && !!lastMe.authenticated;
    if (getState().dashNav !== onDash) setDashNav(onDash);
    routeMe(lastMe);
  });
}

export function App() {
  const phase = useStore((s) => s.phase);
  const activeOrg = useStore((s) => s.activeOrg);
  const orgs = useStore((s) => s.orgs);
  const platformAdmin = useStore((s) => s.platformAdmin);
  useEffect(() => {
    fetch("/api/me")
      .then((r) => r.json())
      .then((j: Me) => routeMe(j))
      .catch(() => setState({ phase: "join" }));
  }, []);
  // MotionSync renders nothing: it owns <html data-motion> for the reduced-motion CSS block
  // and the game-side gates. It must run in every phase, so it wraps the phase router.
  let screen: ReactNode;
  if (phase === "boot") screen = <div className="boot" />;
  else if (phase === "auth") screen = <AuthScreen />;
  else if (location.hash === "#platform" && platformAdmin) screen = <PlatformConsole />;
  else if (phase === "onboarding") screen = <Onboarding />;
  else if (phase === "org") {
    const m = location.pathname.match(/^\/organizations\/([^/]+)(?:\/teams\/([^/]+))?\/workspaces\/([^/]+)/);
    if (m && m[3]) screen = <WorkspacePage orgSlug={m[1]} teamSlug={m[2] ?? ""} wsSlug={m[3]} />;
    else {
      const t2 = location.pathname.match(/^\/organizations\/([^/]+)\/teams\/([^/]+)/);
      if (t2) screen = <TeamPage orgSlug={t2[1]} teamSlug={t2[2]} />;
      else if (m && m[1]) screen = <OrgPage orgSlug={m[1]} />;
      else screen = <OrgPage orgSlug={activeOrg?.slug ?? orgs[0]?.slug ?? ""} />;
    }
  }
  else if (phase === "join") screen = <JoinScreen />;
  else screen = <OfficeScreen />;
  return (
    <>
      <MotionSync />
      {screen}
    </>
  );
}
