# Third-party licences

Tilework's own code, docs, map and all pixel art are original work under
AGPL-3.0 ([LICENSE](LICENSE)); nothing is traced or copied from Gather,
Nintendo or Game Freak ([docs/art-style.md](docs/art-style.md)). This page
inventories every third-party dependency and asset the project uses. Licences
were verified against the licence text shipped **inside the exact pinned
versions** (the Go module cache and the pnpm store of this checkout), and the
versions are the resolved ones from the lockfiles as of 2026-12-02. Update
this page together with any dependency change.

## Go modules — `server/go.mod`

Direct dependencies:

| Module | Version | Licence | Project |
| --- | --- | --- | --- |
| github.com/coder/websocket | v1.8.15 | ISC | <https://github.com/coder/websocket> |
| modernc.org/sqlite | v1.60.1 | BSD-3-Clause | <https://gitlab.com/cznic/sqlite> |

Indirect dependencies (pulled in by the two above):

| Module | Version | Licence |
| --- | --- | --- |
| github.com/dustin/go-humanize | v1.0.1 | MIT |
| github.com/google/uuid | v1.6.0 | BSD-3-Clause |
| github.com/mattn/go-isatty | v0.0.24 | MIT |
| github.com/ncruces/go-strftime | v1.0.0 | MIT |
| github.com/remyoudompheng/bigfft | v0.0.0-20230129092748 | BSD-3-Clause |
| golang.org/x/sys | v0.48.0 | BSD-3-Clause |
| modernc.org/libc | v1.77.1 | BSD-3-Clause |
| modernc.org/mathutil | v1.7.1 | BSD-3-Clause |
| modernc.org/memory | v1.12.1 | BSD-3-Clause |

The server also needs the Go toolchain (BSD-3-Clause) to build; the official
Docker images for that are listed under "Deployment images" below.

## Web client — `web/package.json`

Shipped to the browser:

| Package | Version | Licence | Project |
| --- | --- | --- | --- |
| react | 19.3.0 | MIT | <https://react.dev> |
| react-dom | 19.3.0 | MIT | <https://react.dev> |
| pixi.js | 8.21.0 | MIT | <https://pixijs.com> |
| livekit-client | 2.22.3 | Apache-2.0 | <https://livekit.io> |

Build-time only (never shipped):

| Package | Version | Licence |
| --- | --- | --- |
| vite | 8.4.0 | MIT |
| @vitejs/plugin-react | 6.1.1 | MIT |
| typescript | 7.0.2 | Apache-2.0 |
| @types/node | 24.19.0 | MIT |
| @types/react | 19.3.0 | MIT |
| @types/react-dom | 19.3.0 | MIT |

Bundled asset: **Pixelify Sans** (latin 400 and 700 subsets, woff2) — SIL
Open Font License 1.1, Copyright 2021 The Pixelify Sans Project Authors
(<https://github.com/eifetx/Pixelify-Sans>). The complete licence text ships
next to the font files in
[`web/src/assets/fonts/PixelifySans-OFL.txt`](web/src/assets/fonts/PixelifySans-OFL.txt).

## Site generator — `site/package.json`

| Package | Version | Licence | Project |
| --- | --- | --- | --- |
| marked | 18.0.14 | MIT | <https://marked.js.org> |

Build-time only: it renders the Markdown documentation into the static site.

## Test harness — `e2e/package.json` (never shipped)

| Package | Version | Licence |
| --- | --- | --- |
| @playwright/test | 1.65.1 | Apache-2.0 |
| axe-core | 4.13.0 | MPL-2.0 |
| puppeteer-core | 25.12.0 | Apache-2.0 |

The harness drives a locally installed Google Chrome; Chrome itself is a test
tool here, not a distributed component.

## Deployment images — `deploy/`

| Image | Licence of the main software |
| --- | --- |
| node:24-alpine | MIT (Node.js licence); the Alpine base adds musl (MIT) and BusyBox (GPL-2.0) |
| golang:1.26-alpine | BSD-3-Clause (Go); same Alpine base |
| gcr.io/distroless/static-debian12:nonroot | Apache-2.0 (distroless) over Debian packages under their own licences |
| livekit/livekit-server:v1.13.7 | Apache-2.0 |
| livekit/egress:v1.13.7 | Apache-2.0 |
| redis:7-alpine | RSALv2 / SSPLv1 (the licences Redis 7.4+ ships under); runs only as the egress queue in `deploy/docker-compose.yml` |
| caddy:2 | Apache-2.0 |
