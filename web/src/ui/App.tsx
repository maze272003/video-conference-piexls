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
export async function refreshMe() {
  const j = await fetch("/api/me").then((r) => r.json()).catch(() => null);
  if (j) routeMe(j as Me);
  else setState({ phase: "org" });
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
