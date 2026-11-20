// The media manager must survive LiveKit's RoomEvent.LocalTrackPublished event: guard()
// used to drop the event's arguments, so watchScreenTrack(undefined) crashed on every local
// publish (mic, camera, screen share) and the share-end watcher never armed.
// Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { register } from "node:module";
import { RoomEvent, Track } from "livekit-client";

// MediaManager's module graph reads localStorage at load; its constructor appends to document.
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} } as unknown as Storage;
globalThis.document = {
  createElement: () => ({ style: {} }),
  body: { appendChild() {} },
} as unknown as Document;

register("./tsresolve.mjs", import.meta.url);
const { MediaManager } = await import("../src/media/MediaManager.ts");

/** A livekit Room only needs `on` here; a node EventEmitter has the same emit semantics. */
type Bound = {
  gen: number;
  bind: (room: unknown, gen: number) => void;
  screenEndBound: { trackSid: string; unlisten: () => void } | null;
};
const bound = () => {
  const mm = new MediaManager();
  const room = new EventEmitter();
  const b = mm as unknown as Bound;
  b.bind(room, b.gen);
  return { room, b };
};

/** Minimal LocalTrackPublication stand-in with the members watchScreenTrack touches. */
const fakePub = (sid: string, source: string) => ({
  trackSid: sid,
  track: {
    source,
    addListener() {},
    removeListener() {},
  },
});

test("LocalTrackPublished with a screen-share track arms the share-end watcher without throwing", () => {
  const { room, b } = bound();
  room.emit(RoomEvent.LocalTrackPublished, fakePub("scr-1", Track.Source.ScreenShare), {});
  assert.equal(b.screenEndBound?.trackSid, "scr-1");
});

test("LocalTrackPublished with a microphone track leaves the watcher unarmed", () => {
  const { room, b } = bound();
  room.emit(RoomEvent.LocalTrackPublished, fakePub("mic-1", Track.Source.Microphone), {});
  assert.equal(b.screenEndBound, null);
});
