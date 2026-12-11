// Update-banner decision core: compare the hello's cfg.ver with the last acknowledged one.
// "dev"/absent versions are source runs and never banner; the banner defers while a
// conversation is live (the session decides when to show it) and never reloads by itself.
export function onUpdateSeen(stored: string | null, ver: string | undefined): "store" | "banner" | "none" {
  if (!ver || ver === "dev") return "none";
  if (stored === ver) return "none";
  if (!stored) return "store";
  return "banner";
}
