#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
npm --prefix reactor ci --no-audit --no-fund
npm --prefix reactor run build
node worker/prepare-assets.mjs
compat=$(node -p "require('./worker/dist/wrangler.json').compatibility_date")
npm exec --no -- wrangler pages functions build functions \
  --outdir worker/dist/functions --compatibility-date "$compat" --compatibility-flag nodejs_compat
test -f worker/dist/functions/index.js
