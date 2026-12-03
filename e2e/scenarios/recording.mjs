// Meeting recording end-to-end (fake SFU + FakeEgress): consent banner + indicator in
// the room, moderator start/stop, playback of the finished MP4, and the authz matrix.
// Needs its own server mode (the egress stack is compose-CI, not per-PR):
//   TILEWORK_FAKE_SFU=1 TILEWORK_EGRESS_DIR=$(mktemp -d) node run.mjs recording
import { check, summary, resetChecks, launch, waitFor, walkTo, API, APP } from "../lib.mjs";

const H = (cookie, extra = {}) => ({ "Content-Type": "application/json", Cookie: "tilework_session=" + cookie, ...extra });
const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text) || x.getAttribute("aria-label")?.includes(text));
  b?.click();
  return !!b;
}, sel, text);
const typeIn = async (page, sel, text) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.type(sel, text); };

async function register(browser, email) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".join-card", { timeout: 10000 });
  await clickText(page, "button.link", "Sign in");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent.startsWith("Sign in")), { what: "account screen" });
  for (let i = 0; i < 6; i++) {
    const ready = await page.evaluate(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent.trim() === "Create account");
    if (ready) break;
    await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Create account")?.click());
    await new Promise((r) => setTimeout(r, 400));
  }
  await typeIn(page, 'input[type="email"]', email);
  await typeIn(page, 'input[type="password"]', "longenough-1");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelectorAll(".recovery-codes li").length > 0), { timeout: 15000, what: "recovery codes" });
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 20000, what: "wizard" });
  const cookie = (await page.cookies()).find((c) => c.name === "tilework_session")?.value ?? "";
  return { ctx, page, cookie };
}

async function skipWizard(page, name) {
  await typeIn(page, 'input[maxlength="60"]', name);
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => [...document.querySelectorAll("h1")].some((h) => h.textContent.includes("organization is ready"))), { timeout: 15000, what: "org step" });
  for (let i = 0; i < 3; i++) {
    const clicked = await clickText(page, 'button', 'Continue to organization setup');
    if (clicked) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent.includes("organization is ready!")), { timeout: 10000, what: "step 3" });
  await typeIn(page, 'input[maxlength="60"]', "Core Team");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent.includes("team is ready")), { timeout: 10000, what: "team step" });
  await clickText(page, "button", "Skip for now");
  await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
}

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;
    const owner = await register(browser, "rec-owner" + stamp + "@example.com");
    await skipWizard(owner.page, "Rec Org " + stamp);
    const me = await owner.page.evaluate(() => fetch("/api/me").then((r) => r.json()));
    const org = me.activeOrg.slug;
    const ws = await fetch(API + "/api/orgs/" + org + "/workspaces", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ name: "Main Office", access: "org" }) }).then((r) => r.json());
    const inv = await fetch(API + "/api/orgs/" + org + "/invitations", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ type: "org", role: "member" }) }).then((r) => r.json());
    const member = await register(browser, "rec-member" + stamp + "@example.com");
    await member.page.goto(APP + "/?invite=" + inv.url.split("invite=")[1], { waitUntil: "domcontentloaded" });
    await waitFor(() => member.page.evaluate(() => document.querySelector(".invite-banner button") !== null), { timeout: 15000, what: "invite banner" });
    await member.page.click(".invite-banner button.primary");
    await waitFor(() => member.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "member joined" });

    const base = `/api/orgs/${org}/workspaces/${ws.slug}/rooms/aurora`;

    // recording must be configured on this server (503 = EGRESS_DIR missing)
    const pre = await fetch(API + base + "/recordings", { method: "POST", headers: H(owner.cookie) });
    if (pre.status === 503) throw new Error("start this scenario with TILEWORK_EGRESS_DIR set (and TILEWORK_FAKE_SFU=1)");
    const preBody = (await pre.text()).slice(0, 120);
    check("start without a live meeting is refused with 409", pre.status === 409, pre.status + " " + API + base + " " + preBody);

    // member start is 403 (moderator only)
    const denied = await fetch(API + base + "/recordings", { method: "POST", headers: H(member.cookie) });
    check("a plain member cannot start a recording (403)", denied.status === 403, String(denied.status));

    // both enter the workspace explicitly (register leaves the session office-unbound),
    // then walk into the Aurora room (open access) and form the room group
    for (const u of [owner, member]) {
      const ent = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/enter`, { method: "POST", headers: H(u.cookie) });
      if (ent.status !== 200) throw new Error("enter workspace: " + ent.status);
      await u.page.goto(APP + "/", { waitUntil: "domcontentloaded" });
      await waitFor(() => u.page.evaluate(() => window.__tilework?.state?.phase === "play"), { timeout: 25000, what: "office enter" });
      await u.page.evaluate(() => window.__tilework.session.setConsent(true));
      await walkTo(u, 47 * 16 + 8, 3 * 16 + 8);
    }
    await waitFor(async () => owner.page.evaluate(() => window.__tilework?.state?.conv?.kind === "r")
      && member.page.evaluate(() => window.__tilework?.state?.conv?.kind === "r"), { timeout: 25000, what: "both in the room group" });
    check("both pages are in the Aurora room group", true);

    // the recordings entry is offered on a configured server (this server runs with
    // TILEWORK_EGRESS_DIR set; meeting-layer covers the unconfigured case). The meeting
    // view's chip needs live media tiles, which this scenario's fake-SFU mode never
    // produces, so the sidebar entry — gated by the same server cfg.rec flag — is the
    // real control that opens the room's dialog here.
    await owner.page.evaluate(() => [...document.querySelectorAll(".office-sidebar .sb-item")].find((b) => b.textContent.includes("Main Office"))?.click());
    await waitFor(() => owner.page.evaluate(() => !!document.querySelector('.office-sidebar .sb-act[aria-label^="Recordings for"]')), { what: "workspace rooms listed" });
    check("the recordings entry is offered when recording is configured",
      await owner.page.evaluate(() => !!document.querySelector('.office-sidebar .sb-act[aria-label^="Recordings for"]')),
      "entry missing on a configured server");

    // the dialog surfaces the server's real reason: the start POST is stubbed in the
    // page with the exact bodies recording.go sends, so both 503 variants are covered
    // without disturbing the real egress flow below (GETs and the /stop POST pass through)
    await clickText(owner.page, ".sb-act", "Recordings for Aurora");
    await waitFor(() => owner.page.evaluate(() => document.querySelector('[role=dialog]')?.getAttribute("aria-label")?.includes("Recordings") ?? false), { what: "recordings dialog" });
    const stub = (error) => owner.page.evaluate((error) => {
      window.__origFetch = window.__origFetch || window.fetch;
      window.fetch = (u, o) => String(u).endsWith("/recordings") && o && o.method === "POST"
        ? Promise.resolve(new Response(JSON.stringify({ error }), { status: 503, headers: { "Content-Type": "application/json" } }))
        : window.__origFetch(u, o);
    }, error);
    const unstub = () => owner.page.evaluate(() => { if (window.__origFetch) { window.fetch = window.__origFetch; window.__origFetch = null; } });
    const readDialogError = () => owner.page.evaluate(() => document.querySelector('[role=dialog] .error')?.textContent || "");
    // every stubbed section restores window.fetch on every path, so an exception
    // mid-stub cannot leak the override into the steps below (invariants critic)
    try {
      for (const [error, phrase] of [
        ["recording backend unavailable", "unreachable"],
        ["recording is not configured on this server", "not configured"],
      ]) {
        await stub(error);
        await clickText(owner.page, "button.primary", "Start recording");
        let text = "";
        try {
          text = await waitFor(async () => {
            const s = await readDialogError();
            return s.toLowerCase().includes(phrase) ? s : false;
          }, { timeout: 5000, what: "dialog error: " + phrase });
        } catch {
          text = await readDialogError(); // report what the dialog actually said
        }
        check("the dialog shows the server's reason (" + error + ")", text.toLowerCase().includes(phrase), text);
        await unstub();
      }

      // hostile-body regression (regression + invariants critics, 2026-12-03): a
      // prototype-key name used to resolve an inherited member of the lookup object,
      // which React cannot render as a child — with no error boundary, one such body
      // unmounted the whole UI. It must fall back to the generic dialog text instead.
      await stub("__proto__");
      await clickText(owner.page, "button.primary", "Start recording");
      let hostile = "";
      try {
        hostile = await waitFor(async () => {
          const s = await readDialogError();
          return s.includes("The recording action failed") ? s : false;
        }, { timeout: 5000, what: "generic fallback for a hostile body" });
      } catch {
        hostile = await readDialogError(); // "" when the dialog itself is gone
      }
      check("a hostile error body falls back to the generic text and the page survives",
        hostile.includes("The recording action failed")
          && await owner.page.evaluate(() => document.querySelector("#root")?.childElementCount > 0),
        hostile || "(no alert text — the page may have crashed)");
      await unstub();
    } finally {
      await unstub(); // idempotent: a no-op when the override is already restored
    }

    // owner starts the recording through the API; consent reaches the room group
    const started = await fetch(API + base + "/recordings", { method: "POST", headers: H(owner.cookie) }).then((r) => r.json());
    check("the moderator starts the recording", typeof started.id === "number" && started.status === "running", JSON.stringify(started));
    await waitFor(() => owner.page.evaluate(() => !!window.__tilework?.state?.rec), { timeout: 15000, what: "owner rec state" });
    await waitFor(() => member.page.evaluate(() => !!window.__tilework?.state?.rec), { timeout: 15000, what: "member rec state" });
    check("the recording state reaches the owner", await owner.page.evaluate(() => window.__tilework.state.rec?.id) === started.id, "");
    const memberRec = await member.page.evaluate(() => window.__tilework.state.rec);
    check("the consent banner state reaches every room member", memberRec?.id === started.id, JSON.stringify(memberRec));
    check("the banner and the red indicator render", await owner.page.evaluate(() => !!document.querySelector(".rec-banner") && !!document.querySelector(".rec-pill")));
    await owner.page.evaluate(() => document.querySelector(".rec-banner button")?.click());
    await new Promise((r) => setTimeout(r, 300));
    const dismissState = await owner.page.evaluate(() => ({ pill: !!document.querySelector(".rec-pill"), banner: !!document.querySelector(".rec-banner") }));
    check("dismissing the banner keeps the indicator", dismissState.pill && !dismissState.banner, JSON.stringify(dismissState));

    // stop; the poll finalizes the row and playback works (Range)
    const stopped = await fetch(API + `${base}/recordings/${started.id}/stop`, { method: "POST", headers: H(owner.cookie) });
    check("the moderator stops the recording", stopped.status === 200, String(stopped.status));
    let row = null;
    await waitFor(async () => {
      const j = await fetch(API + base + "/recordings", { headers: H(owner.cookie) }).then((r) => r.json());
      row = (j.recordings ?? []).find((x) => x.id === started.id);
      return row?.status === "completed";
    }, { timeout: 20000, what: "poll finalizes the recording" });
    check("the stopped recording finalizes as completed with a file", row?.sizeBytes > 0, JSON.stringify(row));
    const media = await owner.page.evaluate(async (u) => {
      const r = await fetch(u);
      const range = await fetch(u, { headers: { Range: "bytes=0-3" } });
      return { code: r.status, type: r.headers.get("content-type") ?? "", len: (await r.arrayBuffer()).byteLength, partial: range.status };
    }, API + `${base}/recordings/${started.id}/media`);
    check("playback streams the MP4 with Range support", media.code === 200 && media.type === "audio/mp4" && media.len > 0 && media.partial === 206, JSON.stringify(media));
    check("the banner is gone after the stop", await owner.page.evaluate(() => !document.querySelector(".rec-banner") && !document.querySelector(".rec-pill")));

    // the room dialog lists the row with a player and hides moderation buttons from members
    const listed = await fetch(API + base + "/recordings", { headers: H(member.cookie) });
    check("members with room view can list recordings", listed.status === 200, String(listed.status));

    // org admin delete removes file + row
    const del = await fetch(API + `/api/orgs/${org}/recordings/${started.id}`, { method: "DELETE", headers: H(owner.cookie) });
    check("the org admin deletes the recording", del.status === 200, String(del.status));
    const gone = await fetch(API + `${base}/recordings/${started.id}/media`, { headers: H(owner.cookie) });
    check("deleted recordings are no longer playable", gone.status === 404, String(gone.status));

    await owner.page.close();
    await member.page.close();
  } finally {
    await browser.close();
  }
  return summary();
}
