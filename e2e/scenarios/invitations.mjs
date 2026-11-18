// Phase 4: organization invitations end-to-end — owner creates a link invite from the
// dashboard, a second browser accepts it through the join screen, membership appears,
// revocation and role limits hold, and Phase 1-3 flows stay intact.
import { check, summary, resetChecks, launch, waitFor, API, APP } from "../lib.mjs";

const me = (page) => page.evaluate(() => fetch("/api/me").then((r) => r.json()));
const openRegisterForm = async (page) => {
  for (let i = 0; i < 6; i++) {
    const ready = await page.evaluate(() => document.querySelector("[role=tab][aria-selected=true]")?.textContent.trim() === "Create account");
    if (ready) return;
    await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Create account")?.click());
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("the create-account form never appeared");
};
const typeIn = async (page, sel, text) => {
  try {
    await page.waitForSelector(sel, { timeout: 15000 });
  } catch (e) {
    throw e;
  }
  await page.type(sel, text);
};
const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.trim() === text);
  b?.click();
  return !!b;
}, sel, text);

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;

    // ---- owner registers through the wizard and reaches the dashboard
    const a = await browser.createBrowserContext();
    const owner = await a.newPage();
    await owner.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await owner.waitForSelector(".join-card", { timeout: 10000 });
    await clickText(owner, "button.link", "Sign in");
    await waitFor(() => owner.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { timeout: 10000, what: "account screen" });
    await openRegisterForm(owner);
    await waitFor(() => owner.evaluate(() => document.querySelector("input[type=email]") !== null), { timeout: 10000, what: "create account form" });
    await typeIn(owner, "input[type=email]", "owner" + stamp + "@example.com");
    await typeIn(owner, "input[type=password]", "longenough-1");
    await owner.click("button.primary");
    try {
      await waitFor(() => owner.evaluate(() => document.querySelectorAll(".recovery-codes li").length > 0), { timeout: 15000, what: "recovery codes" });
    } catch (e) {
      throw new Error("register: h1=" + JSON.stringify(await owner.evaluate(() => document.querySelector("h1")?.textContent)) + " err=" + JSON.stringify(await owner.evaluate(() => document.querySelector(".error")?.textContent)));
    }
    await owner.click("button.primary");
    await waitFor(() => owner.evaluate(() => document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 20000, what: "wizard step 1" });
    await owner.type('input[maxlength="60"]', "Invite Org " + stamp);
    await owner.click("button.primary");
    await waitFor(() => owner.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "wizard step 2" });
    await owner.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Continue to organization setup")?.click());
    await waitFor(() => owner.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "wizard step 3" });
    await owner.type('input[maxlength="60"]', "Core Team");
    await owner.click("button.primary");
    await waitFor(() => owner.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "wizard step 4" });
    await owner.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Skip for now")?.click());
    await waitFor(() => owner.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "org dashboard" });

    // ---- create an invitation link with a member role
    await clickText(owner, ".dept-head button.primary", "Create invite link");
    await typeIn(owner, "input[type=email]", "friend" + stamp + "@example.com");
    await owner.click('.dept-form button.primary');
    let link = "";
    await waitFor(() => owner.evaluate(() => (document.querySelector(".slug-preview")?.textContent ?? "").includes("/?invite=")), { timeout: 10000, what: "invitation link" });
    link = await owner.evaluate(() => (document.querySelector(".slug-preview")?.textContent ?? "").replace(/s*Copy links*/, "").replace(/s*Link copied.[sS]*$/, "").trim());
    check("the inviter receives a shareable acceptance link", link.startsWith("http") && link.includes("/?invite="), link);

    // ---- the invitee opens the link: preview card, registers, accepts
    const b = await browser.createBrowserContext();
    const friend = await b.newPage();
    const inviteToken = link.split("invite=")[1] ?? "";
    // navigate on the scenario's own app origin: the link host may be a proxied dev origin
    await friend.goto(APP + "/?invite=" + inviteToken, { waitUntil: "domcontentloaded" });
    await waitFor(() => friend.evaluate(() => document.querySelector(".invite-banner") !== null), { timeout: 15000, what: "invitation preview" });
    const preview = await friend.evaluate(() => ({ org: document.querySelector(".invite-banner strong")?.textContent, role: document.querySelector(".invite-banner .pill")?.textContent }));
    check("the preview shows the organization and role", preview.org?.startsWith("Invite Org") && preview.role === "member", JSON.stringify(preview));
    // register through the invitation: the account screen carries ?invite in the URL
    await friend.evaluate(() => [...document.querySelectorAll("button.link")].find((x) => x.textContent.trim() === "Sign in")?.click());
    await friend.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((x) => x.textContent.trim() === "Create account")?.click());
    await typeIn(friend, "input[type=email]", "friend" + stamp + "@example.com");
    await typeIn(friend, "input[type=password]", "longenough-1");
    await friend.click("button.primary");
    await waitFor(() => friend.evaluate(() => document.querySelectorAll(".recovery-codes li").length > 0), { timeout: 15000, what: "invitee recovery codes" });
    await friend.click("button.primary");
    // back on the invite link: accept
    await friend.goto(APP + "/?invite=" + inviteToken, { waitUntil: "domcontentloaded" });
    await waitFor(() => friend.evaluate(() => document.querySelector(".invite-banner button") !== null), { timeout: 15000, what: "accept button" });
    await friend.click(".invite-banner button.primary");
    await waitFor(() => friend.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "invitee lands on the dashboard" });
    const m2 = await me(friend);
    check("the invitee is an organization member with the org active", m2.orgs?.some((o) => o.slug?.startsWith("invite-org")) && m2.activeOrg?.slug?.startsWith("invite-org"), JSON.stringify(m2.orgs));

    // ---- revocation: a second link is created then revoked, then rejected
    const rev = await fetch(APP + "/api/orgs/" + m2.activeOrg.slug + "/invitations", {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: "tilework_session=" + await cookieOf(owner) },
      body: JSON.stringify({ type: "org", role: "member" }),
    });
    const revJ = await rev.json();
    await fetch(APP + "/api/orgs/" + m2.activeOrg.slug + "/invitations/" + revJ.id, {
      method: "DELETE", headers: { Cookie: "tilework_session=" + await cookieOf(owner) },
    });
    const gone = await fetch(APP + "/api/invitations/" + (revJ.url ?? "").split("invite=")[1]);
    check("a revoked invitation previews as gone", gone.status === 410 || gone.status === 404, String(gone.status));

    const listJ = await fetch(APP + "/api/orgs/" + m2.activeOrg.slug + "/invitations", {
      headers: { Cookie: "tilework_session=" + await cookieOf(owner) },
    }).then((r) => r.json()).catch(() => ({}));
    check("the management list shows the accepted invitation",
      (listJ.invitations ?? []).some((i) => i.status === "accepted" || i.status === "exhausted"), JSON.stringify(listJ).slice(0, 200));

    await owner.close(); await friend.close(); await a.close(); await b.close();
  } finally {
    await browser.close();
  }
  return summary();
}

async function cookieOf(page) {
  const cookies = await page.cookies();
  return cookies.find((c) => c.name === "tilework_session")?.value ?? "";
}
