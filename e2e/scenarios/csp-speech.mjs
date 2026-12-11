// CSP derivation probe (stabilize & secure, T1 follow-up): the served
// Content-Security-Policy comes from configuration only — the LiveKit host in all
// four schemes (ws/wss for the socket, http/https for the SDK's signal-error
// validation probe), and Chrome's speech endpoint strictly behind
// TILEWORK_ALLOW_SPEECH=1. Run in
// BOTH variants, same built client, real browser:
//   TILEWORK_ALLOW_SPEECH=1 node run.mjs csp-speech   (speech-on CSP)
//   node run.mjs csp-speech                            (default CSP, no speech endpoint)
// Not in the default suite: every full meeting-layer run already loads the built client
// under the default CSP and fails its "no console errors" gate on any CSP violation —
// this probe isolates the header CONTENT plus one clean real-browser boot (SFU socket,
// consent, camera flow) so both config variants are verified, not just asserted in
// headers_test.go. Consent is granted through the session shortcut (setup, not the
// subject): the real-controls consent path is meeting-layer's job in the same suite.
import { check, summary, resetChecks, waitFor, launch, joinAs, walkTo } from "../lib.mjs";

const T = 16; // tile size, world pixels

export async function run() {
  resetChecks();
  const browser = await launch();
  try {
    const speech = process.env.TILEWORK_ALLOW_SPEECH === "1";
    const host = `127.0.0.1:${process.env.LIVEKIT_PORT || "7880"}`;
    const a = await joinAs(browser, "CspProbe" + String(Date.now() % 10000));

    // --- 1. the header the browser actually received (same-origin responses expose it)
    const csp = await a.page.evaluate(() => fetch("/").then((r) => r.headers.get("content-security-policy")));
    const connect = /connect-src ([^;]+)/.exec(csp ?? "")?.[1] ?? "";
    check("the served CSP allows exactly the configured SFU host in all four schemes and no wildcard",
      connect.includes(`ws://${host}`) && connect.includes(`wss://${host}`) && connect.includes(`http://${host}`) && connect.includes(`https://${host}`) && !connect.includes("*") && (csp ?? "").includes("default-src 'self'"),
      JSON.stringify({ csp }));
    check("the speech endpoint is in connect-src only behind TILEWORK_ALLOW_SPEECH=1",
      connect.includes("https://www.google.com/speech-api/") === speech,
      JSON.stringify({ speech, connect }));

    // --- 2. one clean boot under THAT CSP: consent, walk into Aurora, turn the camera on
    // through the meeting control bar, and the SFU socket plus the camera must flow (a
    // wrong connect-src would refuse the LiveKit websocket; any violation lands in the
    // console-error gate). The consent shortcut grants consent only — the camera stays
    // off until its own control turns it on, which is the real publish path.
    await a.page.evaluate(() => window.__tilework.session.setConsent(true));
    await waitFor(() => a.page.evaluate(() => window.__tilework?.state?.consent === true), { timeout: 10000, what: "consent" });
    await walkTo(a, 47 * T + 8, 3 * T + 8);
    await waitFor(() => a.page.evaluate(() => window.__tilework?.state?.conv?.state === "live"), { timeout: 20000, what: "conversation live" });
    await waitFor(() => a.page.$(".meeting"), { timeout: 15000, what: "meeting view open" });
    await a.page.click('.meeting-controls button[aria-label="Turn camera on"]');
    await waitFor(() => a.page.evaluate(() => window.__tilework?.state?.cam === true), { timeout: 15000, what: "camera on" });
    const flowed = await waitFor(() => a.page.evaluate(() => {
      const v = document.querySelector(".meeting video, .dock video");
      return !!v && v.videoWidth > 0;
    }), {
      timeout: 30000, what: "camera video flowing under the served CSP",
      diag: () => a.page.evaluate(() => JSON.stringify({
        meeting: !!document.querySelector(".meeting"), dock: !!document.querySelector(".dock"),
        solo: !!document.querySelector(".meeting-solo"), videos: document.querySelectorAll("video").length,
        tiles: window.__tilework?.media?.tiles?.length, tileCam: window.__tilework?.media?.tiles?.[0]?.cam,
        cam: window.__tilework?.state?.cam, room: window.__tilework?.media?.room?.state,
        conv: window.__tilework?.state?.conv?.state,
      })),
    });
    check("the camera flows through the SFU under the served CSP", !!flowed);
    check("no console errors (CSP violations included)", a.logs.length === 0, a.logs.slice(0, 2).join(" | "));

    await a.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
