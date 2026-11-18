import fs from "node:fs";
const p = "e2e/scenarios/join-requests-notifications.mjs";
let s = fs.readFileSync(p, "utf8");
const a = `    await clickText(mia.page, ".invite-banner button.primary", "Request to join");`;
const b = `    await clickText(mia.page, ".invite-banner button.primary", "Request to join");
    await new Promise((r) => setTimeout(r, 1500));
    const dbg = await mia.page.evaluate(() => ({ banner: document.querySelector(".invite-banner")?.textContent, err: document.querySelector(".error")?.textContent, status: document.querySelector('[role="status"]')?.textContent }));
    console.log("JOIN DBG", JSON.stringify(dbg));`;
if (!s.includes(a)) { console.error("miss"); process.exit(1); }
fs.writeFileSync(p, s.replace(a, b));
console.log("ok");
