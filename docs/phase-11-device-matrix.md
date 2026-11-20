# Phase 11 Device Matrix

All results will be **viewport emulation** (Playwright/CDP `setViewport`), no physical devices available in this environment — every physical-device row stays NOT EXECUTED.

| Profile | Size | Orientation | Planned scenarios | Emulated status | Physical status |
| --- | --- | --- | --- | --- | --- |
| Small phone | 320×568 | portrait/landscape | V1/S1 (+V2 if passable) | | NOT EXECUTED |
| Compact phone | 360×800 | portrait/landscape | V1/S1 | | NOT EXECUTED |
| Standard phone | 375×812 | portrait/landscape | V1/S1 | | NOT EXECUTED |
| Modern phone | 390×844 | portrait/landscape | **V2 full Journey 5** | | NOT EXECUTED |
| Large phone | 430×932 | portrait/landscape | V1/S1 | | NOT EXECUTED |
| Small tablet | 768×1024 | portrait/landscape | V1/S1 | | NOT EXECUTED |
| Large tablet | 1024×1366 | portrait/landscape | V1/S1 | | NOT EXECUTED |
| Laptop | 1366×768 | landscape | V1/S1 | | NOT EXECUTED |
| Desktop | 1440×900 | landscape | V1/S1 (existing suites already run ~1280×720) | | NOT EXECUTED |
| Large desktop | 1920×1080 | landscape | V1/S1 | | NOT EXECUTED |

Browsers: Chromium only (CDP runner). Firefox/WebKit: NOT EXECUTED — browsers not installed in this environment; adding them would need installs outside this phase's sandbox.

Checks per viewport: horizontal-overflow probe on the core pages (auth, dashboard, workspace, office, modals, notification panel, org switcher open), tap-target reachability for primary actions, modal/dropdown scroll behavior, office canvas resize + touchpad movement (phone profiles).
