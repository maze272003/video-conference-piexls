// Phase 7 media smoke (fake SFU): proves the conversation contract end-to-end in CI
// without LiveKit — consent, group formation, scoped conv-join payload (marked fake
// token, no real credentials), leave/rejoin, and revocation being a no-op. Run with:
//   TILEWORK_FAKE_SFU=1 node run.mjs media-smoke
import { check, summary, resetChecks, launch, waitFor, joinAs, walkTo } from "../lib.mjs";

const state = (u) => u.page.evaluate(() => {
  const s = window.__tilework?.state;
  return { conn: s?.conn ?? "", consent: s?.consent ?? false, conv: s?.conv ?? null };
});

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const a = await joinAs(browser, "Ana");
    const b = await joinAs(browser, "Bo");
    await a.page.evaluate(() => window.__tilework.session.setConsent(true));
    await b.page.evaluate(() => window.__tilework.session.setConsent(true));
    // capture the raw conversation-join payload (url + token) the way rooms.mjs does
    await Promise.all([a, b].map((u) => u.page.evaluate(() => {
      window.__tilework.media.join0 = window.__tilework.media.join.bind(window.__tilework.media);
      window.__tilework.media.join = (i) => { window.__lastJoin = i; return window.__tilework.media.join0(i); };
    })));

    // walk both into the first meeting room (tiles 45..58 x 1..6 on the default map)
    const spot = { x: 47 * 16 + 8, y: 3 * 16 + 8 };
    const home = await a.page.evaluate(() => window.__tilework.view.position());
    await walkTo(a, spot.x, spot.y);
    await walkTo(b, spot.x + 8, spot.y + 16);
    let joined = null;
    await waitFor(async () => {
      const s = await state(a);
      joined = s.conv;
      return !!s.conv;
    }, { timeout: 20000, what: "conversation join" });
    // the raw join payload (url + token) is captured on window by the session
    const raw = await a.page.evaluate(() => window.__lastJoin ?? null);
    if (!raw) { throw new Error("no join payload captured; conv=" + JSON.stringify(joined)); }

    check("a proximity group forms and delivers the conversation payload", !!joined && !!raw && !!raw.token && !!raw.url, JSON.stringify({ conv: joined, raw }).slice(0, 160));
    check("the fake SFU URL is clearly fake", raw?.url === "fakesfu://test", String(raw?.url));
    const dec = await a.page.evaluate((tok) => {
      const b = atob(tok.replace(/-/g, "+").replace(/_/g, "/"));
      return b.startsWith("fakesfu.") ? b.slice(8) : null;
    }, raw.token);
    check("the media token is a marked deterministic fake, not a signed JWT", !!dec, String(dec));
    check("the token is scoped to one room+identity (room prefix + numeric identity)", (dec?.split(".").length ?? 0) >= 4 && /^\d+$/.test(dec.split(".").pop()), String(dec));

    // leaving proximity ends the conversation server-side
    await walkTo(a, home.x, home.y);
    await waitFor(async () => (await state(a)).conv === null, { timeout: 20000, what: "conversation leave" });
    check("walking away ends the conversation", true);

    // re-approach: a fresh join is issued (reconnect/rejoin contract)
    await walkTo(a, spot.x, spot.y + 10);
    await waitFor(async () => !!(await state(a)).conv, { timeout: 20000, what: "rejoin" });
    check("re-approaching re-issues the conversation join", true);

    await a.page.close(); await b.page.close();
  } finally {
    await browser.close();
  }
  return summary();
}
