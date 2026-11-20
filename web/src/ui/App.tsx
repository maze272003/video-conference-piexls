import { useEffect } from "react";
import type { ActiveOrg, OrgSummary } from "../store";
import { AuthScreen } from "./AuthScreen";
import { Onboarding } from "./Onboarding";
import { OrgPage } from "./OrgHome";
import { TeamPage, WorkspacePage } from "./TeamPage";
import { JoinScreen } from "./JoinScreen";
import { PlatformConsole } from "./PlatformConsole";
import { OfficeScreen } from "./OfficeScreen";
import { setState, useStore } from "../store";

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
  setState({ authed: false, myName: "", activeOrg: null, orgs: [], phase: "auth" });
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
export function routeMe(j: Me) {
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
    setState({ authed: true, myName: j.name ?? "", authMethods: j.auth ?? null, guestJoin,
      orgs, activeOrg, phase, demo: j.demo ?? null, platformAdmin: !!j.platformAdmin });
    return;
  }
  setState({ authed: false, myName: "", authMethods: j.auth ?? null, guestJoin,
    orgs: [], activeOrg: null, phase: guestJoin || invite ? "join" : "auth", demo: j.demo ?? null });
}

export function App() {
  const phase = useStore((s) => s.phase);
  const activeOrg = useStore((s) => s.activeOrg);
  const platformAdmin = useStore((s) => s.platformAdmin);
  useEffect(() => {
    fetch("/api/me")
      .then((r) => r.json())
      .then((j: Me) => routeMe(j))
      .catch(() => setState({ phase: "join" }));
  }, []);
  if (phase === "boot") return <div className="boot" />;
  if (phase === "auth") return <AuthScreen />;
		if (location.hash === "#platform" && platformAdmin) return <PlatformConsole />;
  if (phase === "onboarding") return <Onboarding />;
  if (phase === "org") {
    const m = location.pathname.match(/^\/organizations\/([^/]+)(?:\/teams\/([^/]+))?\/workspaces\/([^/]+)/);
    if (m && m[3]) return <WorkspacePage orgSlug={m[1]} teamSlug={m[2] ?? ""} wsSlug={m[3]} />;
    const t2 = location.pathname.match(/^\/organizations\/([^/]+)\/teams\/([^/]+)/);
    if (t2) return <TeamPage orgSlug={t2[1]} teamSlug={t2[2]} />;
    if (m && m[1]) return <OrgPage orgSlug={m[1]} />;
    return <OrgPage orgSlug={activeOrg?.slug ?? ""} />;
  }
  if (phase === "join") return <JoinScreen />;
  return <OfficeScreen />;
}
