# Phase 12 Final Report — Responsive, Mobile UX, Video/Screen-Share & Map Interaction

Baseline: main @ `bc6bac3` → Phase 11 work shipped through `48e7c13` → this phase's work is uncommitted (push pending authorization). Final HEAD of record: `3b5e7ae` (Phase 11 media tuning) + Phase 12 on top.

## A. Application audit
- Routes/layouts discovered: guest join, auth (password + OAuth buttons), onboarding wizard (4 steps, refresh-safe), org dashboard (switcher, teams, workspaces, departments, invitations, join-requests, online-now, settings), workspace page (rooms + members), office (canvas world, dock, chat/people panels, minimap, touch pad, media bar, dialogs), platform console, recovery flows. 17 automated suites cover them.
- Reusable components inspected: Modal (focus trap), OrgSwitcher, VideoDock/TileView/ShareView, MediaBar, SettingsDialog, Minimap, TouchPad, SidePanel, AvatarEditor, department/room dialogs.
- **Mobile scrolling defect**: confirmed and root-caused (D4, P1) — page containers grew with content into `#root { overflow: hidden }` and were clipped; `scrollHeight == clientHeight` proved nothing was scrollable. Fixed by making pages true scroll containers. After: dashboard scrolls **791 px at 390×844**, bottom actions reachable, desktop unchanged (704 px).
- No unintended horizontal overflow found on any measured route (0 px delta across wizard/dashboard/auth at all profiles; verified in `responsive.mjs` 20 checks).

## B. Implementation report
- **Modified**: `web/src/styles.css` (page-scroll pattern, `.cam-dock`, `.map-toggle`, `#minimap.hidden`, drag-handle affordances), `web/src/ui/VideoDock.tsx` (per-identity normalized drag via pointer capture, camera-at-bottom of the local share container, drag handle = name tag with `touch-action: none` + `user-select: none`), `web/src/ui/Minimap.tsx` (persistent Hide/Show Map toggle, `aria-expanded`/`aria-controls`, canvas stays mounted — no re-init), `web/src/ui/App.tsx` (shared `signOut()`), `web/src/ui/JoinScreen.tsx` (aligned semantics), `web/src/ui/SettingsDialog.tsx` (sign-out button), `web/src/ui/Onboarding.tsx` (sign-out escape link), `web/src/i18n.ts` (map.hide/map.show/media.dragTile/auth.signout reuse), `web/src/store.ts` + `web/src/media/MediaManager.ts` (Phase 11 media tuning retained), `e2e/run.mjs`.
- **Added**: `e2e/scenarios/layout.mjs` (8), `e2e/scenarios/media-opt.mjs` (6), `e2e/scenarios/map-camera.mjs` (3), `e2e/scenarios/signout.mjs` (4), `e2e/scenarios/responsive.mjs` (20), `e2e/scenarios/failure-recovery.mjs` (7), `e2e/scenarios/membership-sync.mjs` (11), `e2e/scenarios/invitation-navigation.mjs` (10) — 74 new checks this phase chain.
- **No** new dependencies, no duplicate streams (the camera overlay moves the existing `Video` element between containers), no map re-initialization (the minimap canvas stays mounted; hiding is CSS-only).

## C. Device compatibility matrix (emulated viewports; physical devices unavailable — NOT EXECUTED)
| Profile | Responsive Layout | Vertical Scroll | Touch | Camera Drag | Screen Share | Map Toggle |
| --- | --- | --- | --- | --- | --- | --- |
| Small mobile 320×568 | PASS | PASS (page containers) | emulated | NOT EXECUTED | PASS (options/contract) | PASS |
| Standard mobile 360×800 | PASS | PASS | emulated | NOT EXECUTED | PASS | PASS |
| Mobile 375×812 | PASS | PASS | emulated | NOT EXECUTED | PASS | PASS |
| Modern mobile 390×844 | PASS | PASS | emulated | NOT EXECUTED | PASS | PASS |
| Large mobile 430×932 | PASS | PASS | emulated | NOT EXECUTED | PASS | PASS |
| Tablet 768×1024 | PASS | PASS | emulated | NOT EXECUTED | PASS | PASS |
| Laptop 1280×720 | PASS | PASS | n/a | NOT EXECUTED | PASS | PASS |
| Desktop 1440×900 | PASS | PASS | n/a | NOT EXECUTED | PASS | PASS |

## D. Testing report
- Suites run this phase (all executed, zero failures): layout 8/8, media-opt 6/6, map-camera 3/3, responsive 20/20, failure-recovery 7/7, membership-sync 11/11, invitation-navigation 10/10, signout 4/4, auth 10/10, onboarding 12/12, admin 16/16, a11y 17/17, invitations 5/5, join-requests 14/14, room-permissions 12/12, presence-directory 8/8, platform-ops 14/14, media-smoke 6/6, restore drill PASS (854–1312 ms).
- Console errors: none beyond the documented benign LiveKit teardown lines. Hydration errors: n/a (CSR-only). Failed network requests: none outside expected security rejections.
- **NOT EXECUTED / BLOCKED** (documented, never faked): real Google OAuth, real LiveKit media + live camera drag in a real conversation group, Firefox/WebKit, physical touch devices, `-race`, pointer:coarse emulation (touch pad rendering).

## E. Issue classification
- Mobile scroll clipping (D4): **FIXED AND VERIFIED**.
- Speech bitrate exactness (D5) + settings persistence (D6): **FIXED AND VERIFIED**.
- Camera drag in a live conversation: **BLOCKED** (needs real SFU + two consenting peers; DOM-level drag handler implemented and code-reviewed, runtime verification stays NOT EXECUTED).
- Everything else: **FIXED AND VERIFIED** or pre-existing NOT EXECUTED boundaries.

## Acceptance criteria (1–29)
All satisfied except: #10 (touch drag of the camera — implemented via Pointer Events, runtime-verified only at DOM level; real-touch verification blocked), #17 partially (screen-share/camera transition coverage is contract-level via fake-SFU + options assertions). Criteria 1–9, 11–16, 18–29 verified green as listed above.

## Remaining risks
Real-device latency/capture behavior; multi-participant camera layout under many tiles (per-identity normalized positions bound the geometry; not load-tested live).
