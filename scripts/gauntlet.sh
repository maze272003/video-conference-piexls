#!/usr/bin/env bash
# The gauntlet's automatic gates. Usage:
#   scripts/gauntlet.sh                 # static gates + the whole browser suite (CI viewport)
#   scripts/gauntlet.sh social movement # static gates + only these scenarios
#   GAUNTLET_SKIP_E2E=1 scripts/gauntlet.sh
# Prints one PASS/FAIL line per gate and exits non-zero if any gate failed.
# The same lines go to .gauntlet/last-gates.log with the commit, a hash of the working tree and the
# time, so critics can tell whether the gates ran on the code they review.
set -u
cd "$(dirname "$0")/.."
root=$PWD
fails=0
log_dir=$(mktemp -d "${TMPDIR:-/tmp}/tilework-gauntlet.XXXXXX")
mkdir -p .gauntlet
record=.gauntlet/last-gates.log
# Git Bash ships sha1sum but not shasum; pick whichever exists so the tree fingerprint
# (the audit trail critics compare against their checkout) works on every host.
sha_cmd=$(command -v shasum >/dev/null 2>&1 && echo shasum || echo sha1sum)
fingerprint() {
  (git rev-parse HEAD; git diff HEAD; git ls-files --others --exclude-standard -z |
    while IFS= read -r -d '' file; do
      printf '%s\0' "$file"
      if [ -f "$file" ]; then "$sha_cmd" <"$file"; fi
    done) | "$sha_cmd" | cut -c1-12
}
tree=$(fingerprint)
{ echo "gates for: commit $(git rev-parse --short HEAD), tree $tree, started $(date -u +%FT%TZ), scenarios: ${*:-all}"; } >"$record"

gate() {
  local name=$1; shift
  if (cd "$root" && "$@") >"$log_dir/$name.log" 2>&1; then
    echo "PASS $name" | tee -a "$record"
  else
    echo "FAIL $name (log: $log_dir/$name.log)" | tee -a "$record"
    tail -n 15 "$log_dir/$name.log" | sed 's/^/     /'
    fails=$((fails + 1))
  fi
}

gate gofmt bash -c 'test -z "$(cd server && gofmt -l .)"'
gate go-vet bash -c 'cd server && go vet ./...'
gate go-test-race bash -c 'cd server && go test -race -count=1 ./...'
gate tsc bash -c 'cd web && pnpm exec tsc --noEmit'
gate tsc-tests bash -c 'cd web && pnpm exec tsc -p tsconfig.test.json --noEmit'
gate vite-build bash -c 'cd web && pnpm exec vite build'
gate web-lint node scripts/lint-web.mjs
gate web-unit bash -c "node --test 'web/test/*.test.ts'"
gate site-build bash -c 'cd site && node build.mjs && node check.mjs'
gate dep-govulncheck bash -c 'command -v govulncheck >/dev/null 2>&1 && (cd server && govulncheck ./...) || { command -v govulncheck >/dev/null 2>&1 && exit 1 || echo "govulncheck NOT EXECUTED (tool not installed)"; }'
gate dep-pnpm-audit bash -c 'if command -v pnpm >/dev/null 2>&1 && [ "${OFFLINE:-}" = "" ]; then (cd web && pnpm audit --audit-level high); else echo "pnpm audit NOT EXECUTED (no pnpm or OFFLINE=1; registry access required)"; fi'

if [ -z "${GAUNTLET_SKIP_E2E:-}" ]; then
  gate e2e bash -c 'cd e2e && CI=1 node run.mjs "$@"' _ "$@"
  # Recording journey on the fake SFU + FakeEgress: its own server mode (TILEWORK_FAKE_SFU
  # + TILEWORK_EGRESS_DIR), out of the default suite's server mode, reusing the binary and
  # client the e2e gate just built (SKIP_BUILD). The egress dir must reach the Go server as
  # a native path: under Git Bash an MSYS-style /tmp path would resolve to a different
  # directory on the current drive, so hop through cygpath where it exists.
  gate e2e-recording bash -c 'recdir=$(mktemp -d "${TMPDIR:-/tmp}/tilework-rec.XXXXXX"); command -v cygpath >/dev/null 2>&1 && recdir=$(cygpath -w "$recdir"); cd e2e && SKIP_BUILD=1 TILEWORK_FAKE_SFU=1 TILEWORK_EGRESS_DIR="$recdir" CI=1 node run.mjs recording'
else
  echo 'SKIPPED e2e' | tee -a "$record"
fi

if [ "$tree" != "$(fingerprint)" ]; then
  echo 'FAIL working tree changed during gates; rerun on the final tree' | tee -a "$record"
  fails=$((fails + 1))
fi

echo
if [ "$fails" -gt 0 ]; then
  echo "GATES RED: $fails failed" | tee -a "$record"
elif [ -n "${GAUNTLET_SKIP_E2E:-}" ]; then
  echo 'STATIC GATES GREEN; browser verification SKIPPED' | tee -a "$record"
else
  echo 'GATES GREEN' | tee -a "$record"
fi
echo "finished $(date -u +%FT%TZ)" >>"$record"
exit "$fails"
