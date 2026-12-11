// Motion preference: the setting wins over the media query; "auto" follows the OS.
export type MotionPref = "auto" | "on" | "off";

export function resolveMotion(pref: MotionPref | undefined, prefers: boolean): boolean {
  if (pref === "on") return true;
  if (pref === "off") return false;
  return prefers; // "auto" or unset
}
