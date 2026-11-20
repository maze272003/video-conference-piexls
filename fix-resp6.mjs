import fs from "node:fs";
const p = "e2e/scenarios/responsive.mjs";
let s = fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const a = `    // Journey 5 on a modern phone: register → org wizard → dashboard → office → logout
    const phone = profiles.find((x) => x.name === "modern-phone");
    const { joinAs } = await import("../lib.mjs");
    const u = await joinAs(browser, "Mobile", { viewport: { width: phone.w, height: phone.h } });
    await u.page.setViewport({ width: phone.w, height: phone.h });
    // office entry from the join flow is immediate; verify the office UI and touch controls exist
    await waitFor(() => u.page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office on mobile" });
    check("modern-phone: the virtual office connects and shows touch controls", true, "");
    const oOffice = await overflow(page);
    check("modern-phone: the office has no horizontal overflow", oOffice <= 1, `delta ${oOffice}px`);
    // resize (orientation change) keeps the canvas alive
    await page.setViewport({ width: phone.h, height: phone.w });
    await new Promise((r) => setTimeout(r, 500));
    const stillOpen = await page.evaluate(() => window.__tilework?.state?.conn === "open");
    check("modern-phone: orientation change keeps the session alive", stillOpen, "");
    await page.close();
    await ctx.close();`;
const b = `    // Journey 5 on a modern phone. The on-screen touch pad renders only for coarse
    // pointers (by design) and this CDP harness cannot flip the pointer type, so its
    // rendering is NOT EXECUTED here — physical-device verification stays open.
    const phone = profiles.find((x) => x.name === "modern-phone");
    const { joinAs } = await import("../lib.mjs");
    const u = await joinAs(browser, "Mobile", { viewport: { width: phone.w, height: phone.h } });
    await u.page.setViewport({ width: phone.w, height: phone.h });
    await waitFor(() => u.page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office on mobile" });
    check("modern-phone: the virtual office connects on a phone viewport", true, "");
    const oOffice = await overflow(u.page);
    check("modern-phone: the office has no horizontal overflow", oOffice <= 1, `delta ${oOffice}px`);
    await u.page.setViewport({ width: phone.h, height: phone.w });
    await new Promise((r) => setTimeout(r, 500));
    const stillOpen = await u.page.evaluate(() => window.__tilework?.state?.conn === "open");
    check("modern-phone: orientation change keeps the session alive", stillOpen, "");
    await u.page.close();
    await u.ctx.close();`;
if (!s.includes(a)) { console.error("block miss"); process.exit(1); }
fs.writeFileSync(p, s.replace(a, b));
console.log("journey-5 rewritten");
