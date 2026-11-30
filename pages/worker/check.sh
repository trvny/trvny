#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
node --test tests/radio-now.test.mjs tests/radio-station.test.mjs tests/hub-worker.test.mjs tests/badge.test.mjs tests/tv-api.test.mjs
npx --yes eslint@10.12.0 worker functions/api functions/badge functions/_shared
