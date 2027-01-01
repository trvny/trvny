import { ORIGIN, pageSeoHead } from "./page-seo.ts";

// Bump with shared navigation asset changes.
const NAV_ASSET_VERSION = "7";
const NAV_HEAD = `<link rel="stylesheet" href="/assets/nav.css?v=${NAV_ASSET_VERSION}"><link rel="alternate" type="application/atom+xml" href="/teksty/feed.xml" title="TRAVNY Teksty + Reactor"><link rel="ard" type="application/ard+json" href="/.well-known/ard.json"><link rel="api-catalog" type="application/linkset+json" href="/.well-known/api-catalog">`;
export const NAV_BODY = `
<button id="trvny-nav-toggle" lang="pl" type="button" aria-controls="trvny-nav-drawer" aria-expanded="false" aria-keyshortcuts="Control+K Meta+K" aria-label="Otwórz menu">☰</button>
<div id="trvny-nav-backdrop" hidden></div>
<aside id="trvny-nav-drawer" lang="pl" data-open="false" aria-hidden="true" aria-label="Nawigacja TRAVNY" inert>
  <div id="trvny-nav-head"><span id="trvny-nav-brand">TRAVNY</span><button id="trvny-nav-close" type="button" aria-label="Zamknij menu">×</button></div>
  <input id="trvny-nav-search" type="search" aria-label="Szukaj w TRAVNY" placeholder="Szukaj w TRAVNY" maxlength="100" autocomplete="off" spellcheck="false">
  <p id="trvny-nav-empty" role="status" hidden>Brak pasujących stron.</p>
  <nav>
    <div class="trvny-nav-group"><span class="trvny-nav-label">START</span><a class="trvny-nav-link" href="/">Strona główna<small>hub TRAVNY</small></a><a class="trvny-nav-link" href="/tv/">TVP<small>kanały i odtwarzacz</small></a><a class="trvny-nav-link" href="https://radio.bartek.lol/">Radio Bartek<small>Live MP3</small></a></div>
    <div class="trvny-nav-group"><span class="trvny-nav-label">USŁUGI</span><a class="trvny-nav-link" href="https://weather.bartek.lol/">Pogoda</a><a class="trvny-nav-link" href="https://rss.bartek.lol/">Feedy</a></div>
    <div class="trvny-nav-group"><span class="trvny-nav-label">LAB</span><a class="trvny-nav-link" href="/lab/">TRAVNY Lab</a><a class="trvny-nav-link" href="https://streambench.bartek.lol/">Streambench</a><a class="trvny-nav-link" href="https://codebench.bartek.lol/">Codebench</a><a class="trvny-nav-link" href="https://docbench.bartek.lol/">Docbench</a><a class="trvny-nav-link" href="/papagenerator/">Papagenerator</a><a class="trvny-nav-link" href="/badges/">Badges<small>znaki i liczniki</small></a></div>
    <div class="trvny-nav-group"><span class="trvny-nav-label">TEKSTY</span><a class="trvny-nav-link" href="/teksty/">Wszystkie teksty</a><a class="trvny-nav-link" href="/przeglad/">CoCzyDziennik</a><a class="trvny-nav-link" href="/shitpost/">Reactor<small>komentarze i memy</small></a><a class="trvny-nav-link" href="/teksty/githubowa-kraina/">GitHubowa Kraina<small>atlas projektów</small></a><a class="trvny-nav-link" href="/teksty/token-worldcup/">Tokenowy Mundial AI</a></div>
    <div class="trvny-nav-group"><a class="trvny-nav-link" href="/about/">O stronie<small>prywatność i kontakt</small></a></div>
  </nav>
  <div id="trvny-page-search-status" role="status" hidden></div>
  <div id="trvny-page-search-results" aria-label="Wyniki wyszukiwania stron" hidden></div>
</aside>
<script src="/assets/nav.js?v=${NAV_ASSET_VERSION}" defer data-astro-rerun></script>
<script src="/assets/webmcp.js?v=6" defer></script>`;

// Third-party WebMCP layer, updated remotely by its vendor. Kept off pages that hold a secret or promise that
// data stays in the browser.
const NEKUDA_SCRIPT = `\n<script src="https://cdn.nekuda.ai/v1/nekuda/snippet.js" data-domain="dom-qkt8mmpu36qd" data-api="https://api.nekuda.ai" async></script>`;

function normalizedPath(pathname: string): string {
  let path = pathname;
  try { path = decodeURIComponent(pathname); } catch { /* keep the raw form */ }
  return path.replace(/\/{2,}/g, "/").toLowerCase();
}

export function isAgentScriptFree(pathname: string): boolean {
  return /^\/(przeglad|papagenerator|lab\/tokenizer)(\/|\.html$|$)/.test(normalizedPath(pathname));
}

export function pageShellHead(pathname: string, page?: string | null): string {
  const canonical = page === "papagenerator"
    ? `<link rel="canonical" href="${ORIGIN}/papagenerator/">`
    : page === "token-worldcup"
      ? `<link rel="canonical" href="${ORIGIN}/teksty/token-worldcup/">`
      : "";
  const agents = page === "papagenerator" || isAgentScriptFree(pathname) ? "" : NEKUDA_SCRIPT;
  return NAV_HEAD + pageSeoHead(pathname) + canonical + agents;
}
