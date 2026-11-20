# Phase 12 Defect Register (append-only)

| ID | Sev | Module | Phase | Scenario | Expected | Actual | Evidence | Root cause | Fix | Regression | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D4 | P1 | global layout / scrolling | 2 | layout.mjs (390×844 probe) | long pages scroll to the bottom; bottom actions reachable | dashboard/wizard content grew past the viewport into `#root { overflow: hidden }` and was clipped: `scrollHeight == clientHeight` (max scroll 0) | layout.mjs before-fix probe: `{"max":0}` on `.org-page`; after-fix `{"max":791,"reached":"scrolls"}` | page containers used `min-height: 100%` inside a `height: 100%; overflow: hidden` root — they grew instead of scrolling | the page-scroll pattern: `.org-page`/`.join` are now `height: 100%; overflow-y: auto` scroll containers (office keeps its pinned canvas layout) | layout.mjs 8/8 (before 0/1 on the dashboard row) | **FIXED AND VERIFIED** |
| D5 | P3 | media options | 12 | media-opt.mjs | publish preset ~32 kbps mono | `AudioPresets.speech` is 24 kbps | applied options dump | stock preset bitrate | inline `audioPreset: { maxBitrate: 32_000 }` | media-opt 6/6 | **FIXED AND VERIFIED** |
| D6 | P3 | settings i18n | 12 | media-opt toggle | shareSmooth persisted | (found during build, not user-facing) | — | — | store persistence + i18n keys | media-opt | **FIXED AND VERIFIED** |

## Not defects / by design (verified)
- The office page pins the body (`overflow: hidden`) intentionally — the canvas world owns pan/zoom; its panels (chat/people) scroll internally; the mobile touch pad renders only for `pointer: coarse`.
- Requester-side join-request listing correctly 404-hides for non-members (requests surface via notifications).
- Guest accounts hide the settings profile/sign-out section (no session to end).
