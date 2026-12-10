// Room lookup resolution rules (spec: stabilize & secure, transcript backfill
// hardening). Run: node --test web/test
// The inline chain this module replaced only searched the FIRST workspace of the org,
// never checked r.ok, and had no cancellation — these tests pin the hardened rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveRoom, fetchRoomTranscript, type FetchLike, type TrLine } from "../src/ui/roomLookup.ts";

const res = (status: number, body: unknown): { ok: boolean; status: number; json: () => Promise<unknown> } => ({ ok: status < 400, status, json: async () => body });

/** A routing fetch fake: exact URL match, records every call in `urls`. */
const mkFetch = (routes: Record<string, { status?: number; body?: unknown }>): { f: FetchLike; urls: string[] } => {
  const urls: string[] = [];
  const f: FetchLike = async (url) => {
    urls.push(url);
    const r = routes[url];
    if (!r) return res(404, { error: "not found" });
    return res(r.status ?? 200, r.body ?? {});
  };
  return { f, urls };
};

const me = (slug: string, role = "member") => ({ authenticated: true, activeOrg: { slug, myRole: role } });
const lines: TrLine[] = [{ u: 2, n: "Vid a", x: "hello", ts: 123 }];

test("a room in the org's first workspace resolves and backfills its transcript", async () => {
  const { f, urls } = mkFetch({
    "/api/me": { body: me("o1") },
    "/api/orgs/o1/workspaces": { body: { workspaces: [{ slug: "w1" }, { slug: "w2" }] } },
    "/api/orgs/o1/workspaces/w1/rooms": { body: { rooms: [{ name: "Aurora room", id: 7 }] } },
    "/api/orgs/o1/workspaces/w1/rooms/7/transcripts": { body: { lines } },
  });
  const got = await fetchRoomTranscript("Aurora room", f);
  assert.deepEqual(got, lines);
  assert.equal(urls.length, 4);
});

test("a room in the org's SECOND workspace resolves: every workspace is searched", async () => {
  const { f, urls } = mkFetch({
    "/api/me": { body: me("o1") },
    "/api/orgs/o1/workspaces": { body: { workspaces: [{ slug: "w1" }, { slug: "w2" }] } },
    "/api/orgs/o1/workspaces/w1/rooms": { body: { rooms: [{ name: "Horizon room", id: 3 }] } },
    "/api/orgs/o1/workspaces/w2/rooms": { body: { rooms: [{ name: "Aurora room", id: 9, myPerms: { moderate: true } }] } },
    "/api/orgs/o1/workspaces/w2/rooms/9/transcripts": { body: { lines } },
  });
  const got = await fetchRoomTranscript("Aurora room", f);
  assert.deepEqual(got, lines);
  assert.ok(urls.includes("/api/orgs/o1/workspaces/w2/rooms"), "the second workspace's rooms must be fetched");
  const ref = await resolveRoom("Aurora room", f);
  assert.equal(ref?.wsSlug, "w2");
  assert.equal(ref?.roomId, "9");
  assert.equal(ref?.myPerms?.moderate, true);
});

test("error responses are never trusted: a 500 body shaped like success stops the chain", async () => {
  const { f, urls } = mkFetch({
    // a proxy/error page that happens to parse as a valid body
    "/api/me": { status: 500, body: me("o1") },
    "/api/orgs/o1/workspaces": { body: { workspaces: [{ slug: "w1" }] } },
  });
  const got = await fetchRoomTranscript("Aurora room", f);
  assert.equal(got, null);
  assert.deepEqual(urls, ["/api/me"], "an error response must not be followed into the org tree");
});

test("one broken workspace does not hide a room living in the next", async () => {
  const { f } = mkFetch({
    "/api/me": { body: me("o1") },
    "/api/orgs/o1/workspaces": { body: { workspaces: [{ slug: "w1" }, { slug: "w2" }] } },
    "/api/orgs/o1/workspaces/w1/rooms": { status: 500, body: { error: "boom" } },
    "/api/orgs/o1/workspaces/w2/rooms": { body: { rooms: [{ name: "Aurora room", id: 9 }] } },
    "/api/orgs/o1/workspaces/w2/rooms/9/transcripts": { body: { lines } },
  });
  const got = await fetchRoomTranscript("Aurora room", f);
  assert.deepEqual(got, lines);
});

test("an aborted signal stops the chain: no fetches after the abort", async () => {
  const ctl = new AbortController();
  const { f, urls } = mkFetch({
    "/api/me": { body: me("o1") },
    "/api/orgs/o1/workspaces": { body: { workspaces: [{ slug: "w1" }] } },
    "/api/orgs/o1/workspaces/w1/rooms": { body: { rooms: [{ name: "Aurora room", id: 7 }] } },
    "/api/orgs/o1/workspaces/w1/rooms/7/transcripts": { body: { lines } },
  });
  // abort after the workspace list resolved (panel switched away mid-chain)
  const wrapped: FetchLike = async (url, init) => {
    const r = await f(url, init);
    if (url === "/api/orgs/o1/workspaces") ctl.abort();
    return r;
  };
  const got = await fetchRoomTranscript("Aurora room", wrapped, ctl.signal);
  assert.equal(got, null);
  assert.deepEqual(urls, ["/api/me", "/api/orgs/o1/workspaces"], "the chain must stop when the caller went away");
});

test("a room that exists nowhere returns null without a transcripts call", async () => {
  const { f, urls } = mkFetch({
    "/api/me": { body: me("o1") },
    "/api/orgs/o1/workspaces": { body: { workspaces: [{ slug: "w1" }] } },
    "/api/orgs/o1/workspaces/w1/rooms": { body: { rooms: [{ name: "Horizon room", id: 3 }] } },
  });
  const got = await fetchRoomTranscript("Aurora room", f);
  assert.equal(got, null);
  assert.equal(urls.length, 3);
});
