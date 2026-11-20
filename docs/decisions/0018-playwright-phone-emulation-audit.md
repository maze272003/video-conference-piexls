# 0018: Playwright for phone-emulation audits alongside the CDP harness

Date: 2026-11-20. Status: accepted.

## Context

The existing browser suite drives system Chrome over the Chrome DevTools protocol (puppeteer-core). That harness cannot answer the question "does the UI work on a phone?": CDP viewport emulation does not set `pointer: coarse` or `hasTouch`, so the on-screen touch pad, the 24x24 px coarse-pointer controls and the mobile drawer's touch behaviour were NOT EXECUTED in earlier phases. The audit also needs per-surface geometry queries (overflow, hit-test reachability, tap-target size and overlap) that are easier to express as one in-page collector than as dozens of CDP round trips.

## Decision

- Add `@playwright/test` (Apache-2.0) as a devDependency of `e2e/` only. Playwright's device emulation sets `isMobile`, `hasTouch` and a touch viewport, so media queries like `pointer: coarse` match as on a real phone; its bundled Chromium keeps the audit independent of the host's Chrome.
- One scenario, `e2e/scenarios/responsive-mobile.mjs`, reuses the suite's server, check bookkeeping and reporter (`lib.mjs`) but launches Playwright Chromium itself. It audits 58 surfaces (29 at 390x844, 29 at 320x568) for horizontal overflow, unreachable controls, tap targets under 24x24 px, overlapping targets, clipped labels and horizontal-scrolling containers, and drives every surface through its real controls.
- lib.mjs helpers that talk CDP idioms are not shared blindly: `walkTo`/`steer` pass three `evaluate` arguments (puppeteer syntax Playwright rejects), so the scenario carries a Playwright port; `waitFor` swallows every exception, so close-waits use `page.waitForFunction`.
- CI installs the browser once per run (`pnpm exec playwright install --with-deps chromium`) in the e2e job, before the suite.

## Impact

- Performance: no runtime cost; the dependency is test-only and never ships. CI downloads Chromium (~150 MB) once per e2e job; the audit itself runs in about two and a half minutes locally.
- Maintenance: two browser drivers now exist by design — CDP for everything else, Playwright for pointer/touch emulation. If a future need overlaps both, prefer porting the scenario to lib.mjs helpers with driver-neutral signatures rather than growing a second harness. `@playwright/test` is Apache-2.0 and used only by the tests, recorded here following the axe-core precedent (ADR 0009).
- Installation: developers running the full suite need `pnpm install` in `e2e/` (as before) plus the one-time `pnpm exec playwright install chromium`; the server and web client are untouched.
