// Invitation acceptance over HTTP: one bounded 429 retry, typed against the minimal
// response shape the client actually reads (structural, so unit tests pass fakes).
export type InviteResponse = { ok: boolean; status: number; json: () => Promise<{ error?: string }> };
export type InviteFetch = (url: string, init: { method: string }) => Promise<InviteResponse | null>;
export type AcceptResult = { ok: boolean; status: number; error?: string };

/** POST the invitation acceptance. A 429 retries exactly once after 2.5 s (the default
 *  auth bucket refills one token per 2 s); every other failure returns as-is so the
 *  caller decides between the sign-in redirect and the error message. */
export async function acceptInvite(
	token: string,
	fetchImpl: InviteFetch = fetch,
	sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<AcceptResult> {
	const attempt = () => fetchImpl("/api/invitations/" + token + "/accept", { method: "POST" }).catch(() => null);
	let r = await attempt();
	if (r && r.status === 429) {
		await sleep(2500);
		r = await attempt();
	}
	if (!r) return { ok: false, status: 0 };
	const j = (await r.json().catch(() => ({}))) as { error?: string };
	return { ok: r.ok, status: r.status, error: j.error };
}
