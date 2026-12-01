# Security policy

## Reporting a vulnerability

Do not open a public issue for a security problem. Use GitHub's private
vulnerability reporting on the `guhcostan/tilework` repository ("Report a
vulnerability" under the **Security** tab), or contact the maintainers
directly. Please include:

- the commit you tested (`git rev-parse HEAD`),
- reproduction steps, and the environment (OS, browser, Go and LiveKit
  versions, deployment files you changed, if any).

We will acknowledge reports and keep reporters informed while a fix is
prepared. Coordinated disclosure is preferred; we credit reporters in the
commit message and the release notes unless you ask to stay anonymous.

## Scope

- In scope: the Tilework server (`server/`), the web client (`web/`), the
  deployment files in `deploy/` and the default maps and assets they ship.
  The most sensitive areas are media isolation, token scoping, consent
  gating and the admin API — reports about those are especially welcome.
- Out of scope: vulnerabilities in dependencies themselves (report those
  upstream; we track them with `govulncheck` and `pnpm audit`), and
  installations that deliberately disable safeguards that production
  configuration refuses (for example unencrypted WebSocket origins).

## Supported versions

Only the latest commit on `main` and the newest tagged release are
supported. Self-hosters should update before reporting, in case the issue
is already fixed.
