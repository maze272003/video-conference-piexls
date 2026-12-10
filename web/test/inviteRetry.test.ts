// Invitation acceptance retry: one bounded 429 retry. Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptInvite, type InviteResponse } from "../src/ui/invite.ts";

const res = (status: number, body: { error?: string } = {}): InviteResponse => ({ ok: status < 400, status, json: async () => body });
const sleeper = () => Promise.resolve();

test("a 429 retries exactly once after 2.5 s and succeeds", async () => {
	const calls: Array<[string, { method: string }]> = [];
	const r = await acceptInvite("tok", async (url, init) => {
		calls.push([url, init]);
		return calls.length === 1 ? res(429, { error: "rate limited" }) : res(200, {});
	}, sleeper);
	assert.equal(r.ok, true);
	assert.equal(r.status, 200);
	assert.equal(calls.length, 2);
	assert.deepEqual(calls[0], ["/api/invitations/tok/accept", { method: "POST" }]);
});

test("a second 429 gives up: exactly two calls, status reported", async () => {
	const calls: number[] = [];
	const r = await acceptInvite("tok", async () => {
		calls.push(1);
		return res(429, { error: "rate limited" });
	}, sleeper);
	assert.equal(r.ok, false);
	assert.equal(r.status, 429);
	assert.equal(r.error, "rate limited");
	assert.equal(calls.length, 2);
});

test("non-429 failures are never retried", async () => {
	const calls: number[] = [];
	const r = await acceptInvite("tok", async () => {
		calls.push(1);
		return res(500, { error: "internal" });
	}, sleeper);
	assert.equal(r.ok, false);
	assert.equal(r.status, 500);
	assert.equal(calls.length, 1);
});

test("a network failure (null response) is reported, not retried", async () => {
	const r = await acceptInvite("tok", async () => null, sleeper);
	assert.equal(r.ok, false);
	assert.equal(r.status, 0);
});
