import { useEffect, useState } from "react";

/** e2e-only seam: with ?crash=1 in the URL, this component throws inside the React UI
 *  region ~600 ms after mount (after the office is live), proving the error boundary
 *  keeps the world running. Never active in normal use. */
export function CrashProbe() {
  const [boom, setBoom] = useState(false);
  useEffect(() => { const id = window.setTimeout(() => setBoom(true), 600); return () => window.clearTimeout(id); }, []);
  if (boom) throw new Error("e2e crash probe");
  return null;
}
