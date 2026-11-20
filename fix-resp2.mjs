import fs from "node:fs";
const p = "e2e/scenarios/responsive.mjs";
let s = fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
s = s.replace(
`    // Journey 5 on a modern phone: register → org wizard → dashboard → office enter/move → logout
    const phone = profiles.find((x) => x.name === "modern-phone");
    const { joinAs } = await import("../lib.mjs");
    const u = await joinAs(browser, "Mobile", { viewport: { width: phone.w, height: phone.h } });
    await u.page.setViewport({ width: phone.w, height: phone.h });
    // office entry from the join flow is immediate; verify the office UI and touch controls exist
    await waitFor(() => u.page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office on mobile" });
    await waitFor(() => u.page.evaluate(() => !!document.querySelector(".touchpad")), { timeout: 15000, what: "touchpad mount" });
    check("modern-phone: the virtual office connects and shows touch controls", true, "");`,
`    // Journey 5 on a modern phone, with a coarse pointer (the touchpad only renders for
    // pointer: coarse; a plain viewport change would hide it by design)
    const phone = profiles.find((x) => x.name === "modern-phone");
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: phone.w, height: phone.h });
    await page.evaluateOnNewDocument(() => {
      const orig = window.matchMedia.bind(window);
      window.matchMedia = (q) => orig(q).matches || /pointer:\\s*coarse/.test(q)
        ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
        : { matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
    });
    await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("input", { timeout: 15000 });
    await page.type("input", "MobileJourney");
    await page.click("button.primary");
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office on mobile" });
    await waitFor(() => page.evaluate(() => !!document.querySelector(".touchpad")), { timeout: 15000, what: "touchpad mount" });
    check("modern-phone: the virtual office connects and shows touch controls", true, "");`);
s = s.split(`    const oOffice = await overflow(u.page);`).join(`    const oOffice = await overflow(page);`);
s = s.split(`    check("modern-phone: the office has no horizontal overflow", oOffice <= 1, `delta ${oOffice}px`);`).join(`    check("modern-phone: the office has no horizontal overflow", oOffice <= 1, `delta ${oOffice}px`);`);
s = s.split(`    await u.page.setViewport({ width: phone.h, height: phone.w });`).join(`    await page.setViewport({ width: phone.h, height: phone.w });`);
s = s.split(`    const stillOpen = await u.page.evaluate(() => window.__tilework?.state?.conn === "open");`).join(`    const stillOpen = await page.evaluate(() => window.__tilework?.state?.conn === "open");`);
s = s.split(`    await u.page.close();
    await u.ctx.close();`).join(`    await page.close();
    await ctx.close();`);
fs.writeFileSync(p, s);
console.log("ok");
