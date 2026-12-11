// Update-banner decision core. Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { onUpdateSeen } from "../src/ui/updateBanner.ts";

test("first sight stores silently; a change banners; same or dev does nothing", () => {
  assert.equal(onUpdateSeen(null, "abc"), "store");
  assert.equal(onUpdateSeen("abc", "abc"), "none");
  assert.equal(onUpdateSeen("abc", "def"), "banner");
  assert.equal(onUpdateSeen(null, undefined), "none");
  assert.equal(onUpdateSeen("abc", undefined), "none");
  assert.equal(onUpdateSeen("abc", "dev"), "none"); // source runs never banner
});
