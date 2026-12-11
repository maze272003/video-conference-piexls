// Motion preference resolution. Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveMotion } from "../src/ui/motion.ts";

test("auto follows the media query, on/off override it", () => {
  assert.equal(resolveMotion("auto", true), true);
  assert.equal(resolveMotion("auto", false), false);
  assert.equal(resolveMotion("on", false), true);
  assert.equal(resolveMotion("off", true), false);
});
