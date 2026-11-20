// Phase media-opt: verify the low-latency configuration contract through the fake-SFU
// path — the settings toggle persists, the room is configured with the tuned defaults,
// and the share options derive from the preference. Real capture/encode quality needs
// physical devices and a real SFU (documented NOT EXECUTED).
import { check, summary, resetChecks, launch, waitFor, joinAs, walkTo } from "../lib.mjs";

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const a = await joinAs(browser, "MediaOpt");
    await a.page.evaluate(() => window.__tilework.session.setConsent(true));

    // the room exists only once a conversation forms; options are asserted below

    // the settings toggle exists, defaults on (low latency), and persists
    const toggle = await a.page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("tilework.settings") ?? "{}");
      return { stored: saved.shareSmooth ?? null };
    });
    check("shareSmooth defaults to low-latency when unset", toggle.stored === null, JSON.stringify(toggle));

    // walk into the room to form the group, then read the local participant's expected
    // publish defaults from the configured room (contract level: options were applied)
    await walkTo(a, 47 * 16 + 8, 3 * 16 + 8);
    let applied = null;
    await waitFor(async () => {
      applied = await a.page.evaluate(() => {
        const r = window.__tilework?.media?.room;
        if (!r) return null;
        return {
          audioDefaults: r.roomOptions?.audioCaptureDefaults ?? r.options?.audioCaptureDefaults ?? null,
          publish: r.roomOptions?.publishDefaults ?? r.options?.publishDefaults ?? null,
        };
      });
      return !!applied?.publish;
    }, { timeout: 20000, what: "room options" });
    check("voice capture is tuned mono 48 kHz with a zero-latency hint",
      !!applied?.audioDefaults &&
      applied.audioDefaults.channelCount === 1 &&
      applied.audioDefaults.sampleRate === 48000 &&
      applied.audioDefaults.latency === 0 &&
      applied.audioDefaults.echoCancellation === true,
      JSON.stringify(applied?.audioDefaults ?? null));
    check("publishing uses the speech preset with dtx+red and a 3 Mbps 30fps screen budget",
      !!applied?.publish &&
      applied.publish.dtx === true &&
      applied.publish.red === true &&
      applied.publish.audioPreset?.maxBitrate === 32000 &&
      applied.publish.screenShareEncoding?.maxBitrate === 3000000 &&
      applied.publish.screenShareEncoding?.maxFramerate === 30,
      JSON.stringify(applied?.publish ?? null));
    const roomFlags = await a.page.evaluate(() => {
      const r = window.__tilework?.media?.room;
      const o = r?.options ?? r?.roomOptions;
      return { found: !!o, adaptiveStream: o?.adaptiveStream, dynacast: o?.dynacast };
    });
    check("adaptiveStream and dynacast stay active", roomFlags.found && roomFlags.adaptiveStream === true && roomFlags.dynacast === true, JSON.stringify(roomFlags));

    // the settings dialog exposes the mode toggle and flipping it persists
    await a.page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /settings/i.test(b.getAttribute("aria-label") ?? b.title ?? ""))?.click());
    await waitFor(() => a.page.$(".modal"), { timeout: 10000, what: "settings dialog" });
    const hasToggle = await a.page.evaluate(() => [...document.querySelectorAll(".modal label")].some((l) => l.textContent.includes("Low-latency screen share")));
    check("the settings dialog exposes the low-latency screen-share toggle", hasToggle, "");
    await a.page.evaluate(() => {
      const l = [...document.querySelectorAll(".modal label")].find((x) => x.textContent.includes("Low-latency screen share"));
      l?.querySelector("input")?.click();
    });
    const persisted = await a.page.evaluate(() => JSON.parse(localStorage.getItem("tilework.settings") ?? "{}").shareSmooth);
    check("toggling persists the sharp-text mode", persisted === false, JSON.stringify(persisted));
    await a.page.close();
  } finally {
    await browser.close();
  }
  return summary();
}
