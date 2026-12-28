// Teletext page numbers: tap P100 or type three digits. Home and 404 only.
(() => {
  const input = document.querySelector("[data-teletext]");
  const status = document.querySelector("[data-teletext-status]");
  if (!input || !status) return;
  const home = input.defaultValue;
  const PAGES = {
    100: "/",
    101: "/tv/",
    200: "https://weather.bartek.lol/",
    300: "https://rss.bartek.lol/",
    301: "https://rss.bartek.lol/reader/",
    400: "/lab/",
    401: "https://streambench.bartek.lol/",
    402: "https://codebench.bartek.lol/",
    403: "https://docbench.bartek.lol/",
    404: "/404",
    500: "/teksty/",
    600: "/#featuredHeading",
  };

  // Text cards carry their own numbers (P501+, P601+), assigned at render time.
  function cardHref(page) {
    const label = [...document.querySelectorAll(".textitem .textmeta b")]
      .find((node) => node.textContent.trim() === "P" + page);
    return label?.closest("a")?.getAttribute("href");
  }

  function open(page) {
    const href = PAGES[page] ?? cardHref(page);
    if (!href) {
      status.textContent = `P${page}: BRAK STRONY`;
      input.value = "";
      return;
    }
    status.textContent = "";
    input.blur();
    // A real click keeps Astro client navigation, so the radio keeps playing.
    const link = document.createElement("a");
    link.href = href;
    document.body.append(link);
    link.click();
    link.remove();
  }

  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  // Clear instead of select(): a tap collapses the selection and maxlength then eats every digit.
  input.addEventListener("focus", () => { input.value = ""; }, { signal });
  input.addEventListener("blur", () => {
    input.value = home;
    status.textContent = "";
  }, { signal });
  input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "").slice(0, 3);
    status.textContent = "";
    if (input.value.length === 3) open(input.value);
  }, { signal });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") input.blur();
  }, { signal });
  document.addEventListener("keydown", (event) => {
    if (!/^\d$/.test(event.key) || event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.("input, select, textarea, [contenteditable]")) return;
    if (document.querySelector('dialog[open], #trvny-nav-drawer[data-open="true"]')) return;
    // Focus empties the field; the browser then types this digit into it.
    input.focus();
  }, { signal });
  document.addEventListener("astro:after-swap", () => lifecycle.abort(), { once: true });
})();
