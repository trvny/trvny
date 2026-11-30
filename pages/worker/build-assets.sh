#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
node worker/prepare-assets.mjs
compat=$(node -p "require('./worker/dist/wrangler.json').compatibility_date")
npx --yes wrangler@4.160.0 pages functions build functions \
  --outdir worker/dist/functions --compatibility-date "$compat" --compatibility-flag nodejs_compat
test -f worker/dist/functions/index.js
