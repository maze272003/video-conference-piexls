import type { ReactNode } from "react";

const I = ({ children, size = 20 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);

export const MicIcon = () => (
  <I>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </I>
);
export const MicOffIcon = () => (
  <I>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3M3 3l18 18" />
  </I>
);
export const CamIcon = () => (
  <I>
    <rect x="3" y="7" width="13" height="10" rx="2" />
    <path d="M16 10l5-3v10l-5-3z" />
  </I>
);
export const CamOffIcon = () => (
  <I>
    <rect x="3" y="7" width="13" height="10" rx="2" />
    <path d="M16 10l5-3v10l-5-3zM3 3l18 18" />
  </I>
);
export const ScreenIcon = () => (
  <I>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M8 20h8M12 13V8M9.5 10.5L12 8l2.5 2.5" />
  </I>
);
export const LeaveIcon = () => (
  <I>
    <path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4M16 8l4 4-4 4M20 12H9" />
  </I>
);
export const UsersIcon = () => (
  <I>
    <circle cx="9" cy="8" r="3" />
    <path d="M3 20a6 6 0 0 1 12 0" />
    <circle cx="17" cy="9" r="2.5" />
    <path d="M16 14a5 5 0 0 1 6 5" />
  </I>
);
export const ChatIcon = () => (
  <I>
    <path d="M4 5h16v11H9l-5 4z" />
  </I>
);
export const GearIcon = () => (
  <I>
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </I>
);
export const PinIcon = () => (
  <I size={16}>
    <circle cx="12" cy="12" r="6" />
    <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
  </I>
);
export const SendIcon = () => (
  <I size={16}>
    <path d="M4 12l16-8-6 16-2-7z" />
  </I>
);
/** Sidebar room pictogram: a door leaf with a knob standing on a floor line. The previous
 *  frame-plus-arrow silhouette read as a bracket at 16 px. */
export const DoorIcon = () => (
  <I size={16}>
    <path d="M3 21h18" />
    <path d="M7 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16" />
    <circle cx="14" cy="12" r="1.25" fill="currentColor" stroke="none" />
  </I>
);
export const BuildingIcon = () => (
  <I size={16}>
    <rect x="5" y="4" width="14" height="16" rx="1" />
    <path d="M9 8h2m2 0h2M9 12h2m2 0h2M9 16h2m2 0h2" />
  </I>
);
export const MailIcon = () => (
  <I size={16}>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="m3 7 9 6 9-6" />
  </I>
);
export const SidebarIcon = () => (
  <I>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
  </I>
);

export const RecIcon = () => (
  <I>
    <circle cx="12" cy="12" r="6" fill="currentColor" stroke="none" />
  </I>
);

/* ---- Discord-round icon set (audit §3.1 / §4.4) -----------------------------------------
   Stroke icons for the DOM emoji/Unicode glyphs the shell used to render. The path data
   is Lucide's, copied verbatim — ISC Licence, the only third-party geometry in the app
   (provenance and licence note live in ADR 0025). Each takes the standard size prop
   (16/18/20, default 20). Every svg is aria-hidden: the surrounding control keeps its
   accessible name (aria-label/title). */
export const MenuIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M4 6h16M4 12h16M4 18h16" />
  </I>
);
export const HelpIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <circle cx="12" cy="12" r="10" />
    <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
    <path d="M12 17h.01" />
  </I>
);
export const BellIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </I>
);
export const LockIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <rect x="3" y="11" width="18" height="11" rx="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </I>
);
export const ChevronDownIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="m6 9 6 6 6-6" />
  </I>
);
export const ChevronRightIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="m9 18 6-6-6-6" />
  </I>
);
export const XIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M18 6 6 18M6 6l12 12" />
  </I>
);
export const SearchIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </I>
);
export const PlusIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M5 12h14M12 5v14" />
  </I>
);
/** Vertical kebab; EllipsisIcon below is the horizontal variant. */
export const MoreIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <circle cx="12" cy="5" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="12" cy="19" r="1" />
  </I>
);
/** Raised open hand (the lucide hand silhouette: three fingers, palm and thumb). */
export const HandIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M18 11V6a2 2 0 0 0-4 0v5" />
    <path d="M14 10V4a2 2 0 0 0-4 0v2" />
    <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
    <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
  </I>
);
export const VolumeHighIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M11 5 6 9H2v6h4l5 4V5z" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </I>
);
export const VolumeLowIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M11 5 6 9H2v6h4l5 4V5z" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
  </I>
);
export const VolumeOffIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M11 5 6 9H2v6h4l5 4V5z" />
    <path d="M22 9l-6 6M16 9l6 6" />
  </I>
);
/** Fullscreen: four corner brackets. */
export const MaximizeIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
  </I>
);
/** Exit fullscreen: the same brackets folded inward. */
export const MinimizeIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3" />
  </I>
);
/** Diagonal arrows pointing out of the centre (focus/expand a tile). */
export const ExpandIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M15 3h6v6" />
    <path d="m10 14 11-11" />
    <path d="M9 21H3v-6" />
    <path d="m14 10-11 11" />
  </I>
);
/** Diagonal arrows pointing into the centre (collapse back). */
export const ShrinkIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M21 3l-8 8" />
    <path d="M13 7v4h4" />
    <path d="M3 21l8-8" />
    <path d="M11 17v-4h-4" />
  </I>
);
/** Picture-in-picture: a frame with a small window in its bottom-right corner. */
export const PipIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <rect x="3" y="4" width="18" height="14" rx="2" />
    <rect x="12" y="11" width="7" height="5" rx="1" />
  </I>
);
/** Folded map sheet; the same silhouette with a slash is MapOffIcon. */
export const MapIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z" />
    <path d="M9 3v15" />
    <path d="M15 6v15" />
  </I>
);
export const MapOffIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z" />
    <path d="M4 4l16 16" />
  </I>
);
export const ShieldIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
  </I>
);
/** Run toggle: the zap bolt (the pinned shape for the run action). */
export const RunIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
  </I>
);
/** Dancing figure: head, leaning body, one arm up, legs apart. */
export const DanceIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <circle cx="13" cy="4" r="2" />
    <path d="M12 7l-2 7" />
    <path d="M11.5 9 17 7M11.5 9 6 13" />
    <path d="M10 14l-4 6M10 14l5 5" />
  </I>
);
/** Reactions trigger: the smile face. */
export const SmileIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <circle cx="12" cy="12" r="10" />
    <path d="M8 14s1.5 2 4 2 4-2 4-2" />
    <path d="M9 9h.01M15 9h.01" />
  </I>
);
export const StopIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </I>
);
/** Transcript: audio lines (mic-level bars), not a microphone. */
export const MicLinesIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3" />
  </I>
);
/** Participant pin: the map-pin drop (PinIcon above is the crosshair target). */
export const Pin2Icon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
    <circle cx="12" cy="10" r="3" />
  </I>
);
/** Settings gear: same drawing as GearIcon, with the standard size prop. */
export const SettingsIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </I>
);
/** Double chevrons («/»): back/forward navigation. */
export const ArrowLeftIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="m11 17-5-5 5-5" />
    <path d="m18 17-5-5 5-5" />
  </I>
);
export const ArrowRightIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <path d="m13 7 5 5-5 5" />
    <path d="m6 7 5 5-5 5" />
  </I>
);
export const EllipsisIcon = ({ size = 20 }: { size?: number }) => (
  <I size={size}>
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </I>
);
