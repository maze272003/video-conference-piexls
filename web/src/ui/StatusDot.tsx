import type { PublicStatus } from "../net/protocol";

/** Status → dot class. busy keeps the danger red (the pinned token contract defines fills
 *  for online/away/offline only); invisible renders as offline on purpose. */
const STATUS_CLASS: Record<PublicStatus, string> = {
  available: "sdot-online",
  busy: "sdot-busy",
  away: "sdot-away",
  invisible: "sdot-offline",
  offline: "sdot-offline",
};

/** Presence dot for the dark shell (audit §4.5): an inline-size dot with a 2px ring in the
 *  surface colour and a per-status fill from the --st-* tokens. Purely visual — the
 *  accessible status text stays in the row or menu around it, so the span adds none. */
export function StatusDot({ status }: { status: PublicStatus }) {
  return <span className={`sdot ${STATUS_CLASS[status]}`} />;
}
