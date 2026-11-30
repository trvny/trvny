#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
node worker/prepare-assets.mjs
compat=$(node -p "require('./worker/dist/wrangler.json').compatibility_date")
npx --yes wrangler@4.160.0 pages functions build functions \
  --outfile worker/dist/functions.js --compatibility-date "$compat"
