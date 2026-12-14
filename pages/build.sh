#!/bin/sh
# Cloudflare Pages build (cwd = pages/). Publishes Quarto renders; source stays in token-worldcup/.
set -eu
out=site/teksty/token-worldcup
mkdir -p "$out"
cp token-worldcup/token-worldcup.html "$out/index.html"
cp token-worldcup/effort-matrix.html "$out/effort-matrix.html"
# Pages link these sources by relative name; publish them next to the HTML.
cp token-worldcup/recount-*.py token-worldcup/recount-*.mjs token-worldcup/*-token-counts.json "$out/"

# Publish generated Astro routes without writing over source HTML.
if [ "${HUB_REUSE_ASTRO_BUILD:-0}" != 1 ]; then
  npm --prefix astro ci --no-audit --no-fund
  npm --prefix astro run build
fi
mkdir -p site/assets/vendor
cp astro/node_modules/hls.js/dist/hls.min.js site/assets/vendor/hls.min.js
cp astro/node_modules/hls.js/LICENSE site/assets/vendor/hls.LICENSE
cp astro/node_modules/animejs/LICENSE.md site/assets/vendor/animejs.LICENSE
# npm packages may change license filenames. Never publish without notices.
license_file() {
  for candidate in LICENSE LICENSE.txt LICENSE.md LICENCE LICENCE.txt LICENCE.md license license.txt license.md; do
    if [ -f "$1/$candidate" ]; then
      cat "$1/$candidate"
      printf '\n'
      return
    fi
  done
  # Sigma 4.1.0 omitted its upstream MIT notice from the npm tarball.
  if [ "$1" = "astro/node_modules/sigma" ]; then
    sigma_version=$(node -p "require('./astro/node_modules/sigma/package.json').version")
    if [ "$sigma_version" = "4.1.0" ]; then
      cat astro/licenses/sigma-4.1.0.LICENSE
      printf '\n'
      return
    fi
  fi
  echo "Missing packaged license: $1" >&2
  return 1
}
{
  for package in sigma graphology graphology-utils events; do
    license_file "astro/node_modules/$package"
  done
} > site/assets/vendor/universe-webgl.LICENSE
cp astro/dist/universe-webgl.1.js site/assets/vendor/universe-webgl.1.js
cp astro/dist/index.html site/index.html
cp astro/dist/teksty/index.html site/teksty/index.html
cp astro/dist/teksty/githubowa-kraina/index.html site/teksty/githubowa-kraina/index.html
cp astro/dist/teksty/githubowa-kraina/universe/index.html site/teksty/githubowa-kraina/universe.html
mkdir -p site/teksty/grass-mud-horse site/radio
cp astro/dist/teksty/grass-mud-horse/index.html site/teksty/grass-mud-horse/index.html
cp astro/dist/radio/index.html site/radio/index.html
cp astro/dist/tv/index.html site/tv/index.html
cp -R astro/dist/papagenerator site/
cp -R astro/dist/badges site/
cp -R astro/dist/lab site/
cp -R astro/dist/about site/
# Remove obsolete generated About documents from reused builds.
rm -f site/lab/about/index.html site/lab/about/index.md
cp -R astro/dist/przeglad site/
if [ -d astro/dist/_astro ]; then cp -R astro/dist/_astro site/; fi

# Pre-render default badges for the catalogue; live and custom routes stay dynamic.
node scripts/build-badge-previews.mjs

# Render shared navigation and SEO once for known static HTML routes.
node scripts/build-static-shell.mjs

# Build from canonical HTML. Keep only the digest archive.
node scripts/sitemap-variants.mjs

# Agent-readable variants from the same published HTML.
node scripts/build-markdown.mjs

# Index the final canonical HTML; no new search service.
node scripts/build-search.mjs

# Legacy AI Catalog path uses the same ARD manifest; one maintained source.
cp site/.well-known/ard.json site/.well-known/ai-catalog.json
node scripts/build-api-catalog.mjs
