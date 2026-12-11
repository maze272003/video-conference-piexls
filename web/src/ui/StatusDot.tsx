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

/** Status → human-readable accessibility label for the dot. Hardcoded English words
 *  describing visual state already accompanied by visible text nearby; not i18n keys
 *  (no keys exist for these). */
const STATUS_LABEL: Record<PublicStatus, string> = {
  available: "Available",
  busy: "Busy",
  away: "Away",
  invisible: "Offline",
  offline: "Offline",
};

/** Presence dot for the dark shell (audit §4.5): an inline-size dot with a 2px ring in the
 *  surface colour and a per-status fill from the --st-* tokens. aria-label gives screen
 *  readers the status text the dot represents. */
export function StatusDot({ status }: { status: PublicStatus }) {
  return (
    <span
      role="img"
      className={`sdot ${STATUS_CLASS[status]}`}
      aria-label={STATUS_LABEL[status]}
    />
  );
}
