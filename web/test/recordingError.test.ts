// Recording dialog error mapping: server JSON bodies -> i18n keys. Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { recordingErrorKey, recStatusKey } from "../src/ui/recordingErrors.ts";
import { t, type Key } from "../src/i18n.ts";

test("maps every known server error to a distinct message", () => {
  const cases: [string, Key, string][] = [
    ["recording is not configured on this server", "rec.err.notConfigured", "Recording is not configured on this server."],
    ["recording backend unavailable", "rec.err.backend", "The recording backend is unreachable. Check that the livekit and egress containers are running."],
    ["no live meeting in this room", "rec.err.noMeeting", "There is no live meeting in this room."],
    ["already recording", "rec.err.already", "This room is already being recorded."],
    ["moderator only", "rec.err.moderator", "Only a room moderator can do that."],
  ];
  for (const [body, key, msg] of cases) {
    assert.equal(recordingErrorKey({ error: body }), key, `body: ${body}`);
    assert.equal(t(key), msg, `message for ${key}`);
  }
});

test("unrecognized and malformed bodies map to null (the dialog keeps its generic text)", () => {
  assert.equal(recordingErrorKey({ error: "admin only" }), null); // org-route delete error: fallback by design
  assert.equal(recordingErrorKey({ error: 42 }), null);
  assert.equal(recordingErrorKey({}), null);
  assert.equal(recordingErrorKey(null), null);
  assert.equal(recordingErrorKey("recording backend unavailable"), null); // bare string is not the mapped shape
  // prototype-key names must behave like any other unrecognized body: indexing a
  // plain object with them resolves inherited members (Object.prototype, functions),
  // and a non-string alert child would unmount the whole React tree
  // (regression + invariants critics, 2026-12-03)
  assert.equal(recordingErrorKey({ error: "__proto__" }), null);
  assert.equal(recordingErrorKey({ error: "constructor" }), null);
  assert.equal(recordingErrorKey({ error: "toString" }), null);
});

test("unknown status keys and prototype names fall back, never leak through", () => {
  for (const bad of ["constructor", "__proto__", "toString", "running-but-new"]) {
    assert.equal(recStatusKey(bad), "rec.status.ended", `status: ${bad}`);
  }
  assert.equal(recStatusKey("running"), "rec.status.running");
});
