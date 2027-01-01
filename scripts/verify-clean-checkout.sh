#!/usr/bin/env bash
# Runs the suites that need no Xcode from a fresh copy of HEAD, the way CI would.
# A manifest or lockfile that exists only on this machine fails here, not in CI.
# Commit first: changes that are not in HEAD are not tested.
#
# SKIP_RUST=1 scripts/verify-clean-checkout.sh skips the slow Rust steps.
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

git -C "$repo" archive HEAD | tar -x -C "$dir"
cd "$dir"

# --engine-strict as in CI, so an unsupported Node version fails here too.
npm ci --engine-strict --prefix shared --no-audit --no-fund

echo "== vendor notices"
node shared/check-vendor-notices.js

echo "== shared strings"
node scripts/check-strings.js

echo "== renderer e2e"
npm run lint --prefix shared
node shared/renderer-e2e.js

echo "== Windows frontend tests and build"
(cd windows && npm ci --engine-strict --no-audit --no-fund && npm test && npm run build)

if [ -z "${SKIP_RUST:-}" ]; then
  echo "== Windows cargo fmt, clippy and test"
  (cd windows/src-tauri && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked)
fi

echo "OK: HEAD passes from a clean checkout"
