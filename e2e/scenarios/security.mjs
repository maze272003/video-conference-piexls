// Media isolation attacks against the real SFU: replayed, tampered and expired tokens.
import fs from "node:fs";
import path from "node:path";
import { check, summary, resetChecks, launch, joinAs, waitFor, walkTo, st, sleep, lkParticipants, metrics } from "../lib.mjs";

const prefixOf = (room) => room.split(".").slice(0, 2).join(".");
const TTL = Number(process.env.TILEWORK_MEDIA_TOKEN_TTL_SECONDS ?? 20);

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const t = String(Date.now() % 10000);
    const a = await joinAs(browser, "Xa" + t);
    const b = await joinAs(browser, "Xb" + t);
    await a.page.evaluate(() => {
      const m = window.__tilework.media;
      const j = m.join.bind(m);
      m.join = (i) => { window.__stale = i; window.__RoomCtor = null; return j(i).then(() => { window.__RoomCtor = m.room.constructor; }); };
    });
    await walkTo(a, 12 * 16 + 8, 30 * 16 + 8);
    await walkTo(b, 12 * 16 + 40, 30 * 16 + 8);
    await Promise.all([a, b].map((u) => u.page.evaluate(() => window.__tilework.session.setConsent(true))));
    await waitFor(async () => (await st(a)).conv?.state === "live" && (await st(b)).conv?.state === "live", { timeout: 20000, what: "conversation" });
    await waitFor(() => a.page.evaluate(() => !!window.__RoomCtor), { what: "room constructor captured" });
    const room = await a.page.evaluate(() => window.__tilework.media.currentRoom);
    await a.page.evaluate((r) => { window.__privateRoom = r; }, prefixOf(room) + ".r.boardroom");
    const issued = Date.now();

    // Everyone leaves the group; the server revokes A's access.
    await walkTo(b, 34 * 16 + 8, 30 * 16 + 8);
    await waitFor(async () => (await st(a)).conv === null, { timeout: 15000, what: "conversation ends" });
    await waitFor(async () => (await lkParticipants(room)).length === 0, { timeout: 8000, what: "SFU room empty" });
    check("after leaving, the SFU room is empty (server-side revocation)", true);

    // Attack 1: replay A's still-valid token from a "hacked" client after leaving the group.
    const attack = (tokenTweak) => a.page.evaluate(async (tweak) => {
      const s = window.__stale;
      const r = new window.__RoomCtor();
      window.__attacker = r;
      let token = s.token;
      if (tweak === "room") {
        const [h, p, sg] = token.split(".");
        const payload = JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/")));
        payload.video.room = window.__privateRoom;
        token = h + "." + btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") + "." + sg;
      }
      try {
        await r.connect(s.url, token, { autoSubscribe: true });
        return "connected";
      } catch (e) {
        return "rejected: " + String(e?.message ?? e).slice(0, 80);
      }
    }, tokenTweak);

    // Attack 1 measures a race, so it is built on server-side observables only. The headless
    // browser's ICE/DTLS sometimes dies right after connect() resolves; LiveKit then drops the
    // attacker on its own, the room reads empty, the reconciler has nothing to remove and the
    // counter stays flat (a full-suite run hit exactly this: the eviction "passed" in ~0 s while
    // tilework_media_reconcile_removals_total stayed flat). So the clock starts only once the
    // attacker is provably listed in the SFU room, the wait targets the reconciler's own
    // observable (the removal counter), room-empty is only corroboration, and an attempt whose
    // attacker vanished unmeasured is retried. An attacker that stays listed but is never
    // removed is a reconciler bug and fails without retry.
    const removals = async () => (await metrics()).tilework_media_reconcile_removals_total ?? 0;
    // The attacker's browser reports the same opaque error ("could not establish signal
    // connection: Failed to fetch") whether the SFU rejected the token (401 on the signal
    // handshake) or the network flaked — the client string alone proves nothing. The SFU's
    // own log is the verdict: a fresh 401 "invalid authorization token" line for /rtc/v1
    // in the attack window is the authorization error these attacks must produce.
    const lkLog = () => path.join(ctx.dir, "livekit.log");
    const logMark = () => { try { return fs.readFileSync(lkLog(), "utf8").length; } catch { return 0; } };
    const sfu401Since = (mark) => {
      try {
        return fs.readFileSync(lkLog(), "utf8").slice(mark).split("\n")
          .filter((l) => l.includes('"status": 401') && l.includes("invalid authorization token"));
      } catch { return []; }
    };
    // Bounded-retry verdict for one token attack: (a) the SFU's authorization error — pass;
    // (b) transport flake — retried within the budget, then reported as unmeasured, never
    // as pass; (c) anything else (including a token that connects where rejection was the
    // point) — a failed check. No verdict can pass vacuously.
    const attackVerdict = async (tweak, { budget = 2 } = {}) => {
      for (let attempt = 0; ; attempt++) {
        const mark = logMark();
        const r = await attack(tweak);
        if (r === "connected") return { kind: "connected", detail: r };
        const proof = sfu401Since(mark);
        if (r.startsWith("rejected") && proof.length > 0) return { kind: "sfu-rejected", detail: r + " — SFU log: " + proof[proof.length - 1].slice(-140) };
        if (attempt >= budget) return { kind: "unmeasured", detail: r + " (no SFU 401 in the attack window — the browser error is opaque between a flake and a rejection)" };
        await sleep(1500);
      }
    };
    const base = await removals();
    let replay = "untried";
    // the untampered token must connect first: this proves the transport. Without it every
    // tamper verdict below would be unmeasurable, and the checks report exactly that.
    for (let attempt = 0; attempt < 3 && replay !== "connected"; attempt++) {
      if (attempt > 0) await sleep(1500);
      replay = await attack("none");
    }
    const transportOk = replay === "connected";
    check("a replayed token can still connect inside its validity window (known, bounded)", transportOk, transportOk ? replay : "unmeasured: transport flake (" + replay + ")");
    let counted = false, stuck = false, unmeasured = 0, t0 = 0;
    for (let attempt = 0; replay === "connected" && attempt < 3 && !counted && !stuck; attempt++) {
      if (attempt > 0) { // the last attempt vanished unmeasured: reconnect with the same stale token
        await a.page.evaluate(() => window.__attacker?.disconnect());
        await sleep(1500);
        await attack("none");
      }
      t0 = Date.now();
      const seen = await waitFor(async () => (await lkParticipants(room)).length > 0 || (await removals()) > base, { timeout: 6000, every: 250, what: "attacker listed in the SFU room" }).then(() => true).catch(() => false);
      if (!seen) { unmeasured++; continue; } // never appeared: the pc died before join — unmeasurable
      if ((await removals()) > base) { counted = true; break; } // the reconciler was faster than the listing poll
      const fate = await waitFor(async () => ((await removals()) > base) ? "removed" : (((await lkParticipants(room)).length === 0) ? "vanished" : false), { timeout: 15000, every: 300, what: "the reconciler to remove the listed attacker" }).catch(() => "stuck");
      if (fate === "removed") counted = true;
      else if (fate === "vanished") unmeasured++; // LiveKit dropped it first: unmeasurable, retry
      else stuck = true;
    }
    const evicted = (await lkParticipants(room)).length === 0;
    const rm = await metrics();
    check("the reconciler evicts the replayed connection within seconds", counted && evicted, counted ? ((Date.now() - t0) / 1000).toFixed(1) + " s" : "no measurement: replay=" + replay + ", unmeasured attempts=" + unmeasured + (stuck ? ", attacker stuck listed (reconciler bug)" : ""));
    check("the eviction is counted (tilework_media_reconcile_removals_total)", rm.tilework_media_reconcile_removals_total > base, "removals " + base + " -> " + rm.tilework_media_reconcile_removals_total);
    await a.page.evaluate(() => window.__attacker?.disconnect());

    // Attack 2: change the room inside the token (private room) without the signing secret.
    // The verdict must be the SFU's authorization error — evidenced by its own 401 log line,
    // never by the browser's opaque rejection string. Without a proven transport (attack 1)
    // the verdict is unmeasured and the check fails rather than passes vacuously.
    const tamper = await attackVerdict("room");
    check("a token whose room claim was edited is rejected by the SFU (signature)", transportOk && tamper.kind === "sfu-rejected",
      transportOk ? tamper.detail : "unmeasured: the untampered token could not connect (" + replay + ")");
    check("the private room stayed empty", (await lkParticipants(prefixOf(room) + ".r.boardroom")).length === 0);

    // Attack 3: token past its validity. LiveKit's JWT library tolerates 60 s of clock skew (measured: a token
    // 12 s past its exp was still accepted), so the effective lifetime is TTL + 60 s.
    const LEEWAY = 60;
    const wait = Math.max(0, TTL + LEEWAY + 8 - (Date.now() - issued) / 1000);
    await sleep(wait * 1000);
    const expired = await attackVerdict("none");
    check("an expired token is rejected once LiveKit's 60 s clock-skew leeway has passed", transportOk && expired.kind === "sfu-rejected",
      (transportOk ? expired.detail : "unmeasured: the untampered token could not connect (" + replay + ")") + " (" + TTL + " s validity + " + LEEWAY + " s leeway)");
    check("no unauthorised participant remains in the SFU room", (await lkParticipants(room)).length === 0);

    const errs = [a, b].flatMap((u) => u.logs).filter((l) => !/WebSocket|ERR_|net::|closed|401|Unauthorized|validation|token|Failed to load/i.test(l));
    check("no unexpected console errors", errs.length === 0, errs.slice(0, 2).join(" | "));
  } finally {
    await browser.close();
  }
  return summary();
}
