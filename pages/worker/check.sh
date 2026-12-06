#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
node --test tests/radio-now.test.mjs tests/radio-station.test.mjs tests/hub-worker.test.mjs tests/badge.test.mjs tests/tv-api.test.mjs tests/service-fetch.test.mjs tests/teksty-feed.test.mjs tests/digest-runtime.test.mjs
npm run lint -- worker functions/api functions/badge functions/weather.js functions/_shared
