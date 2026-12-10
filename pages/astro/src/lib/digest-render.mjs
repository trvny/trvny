import { encode } from 'micromark-util-encode';
import { chartMax, digestEmbed, isDigestMediaUrl, isHttpsUrl } from './digest-magazine.mjs';

// Shared by static Astro editions and runtime D1 editions. No raw publisher HTML.
const esc = value => encode(String(value ?? ''));
const each = (items, render) => (items ?? []).map(render).join('');
const text = (tag, value, cls = '') => value ? `<${tag}${cls ? ` class="${cls}"` : ''}>${esc(value)}</${tag}>` : '';
const link = (url, label, cls = '') => isHttpsUrl(url)
  ? `<a href="${esc(url)}"${cls ? ` class="${cls}"` : ''} rel="noreferrer noopener">${esc(label)}</a>`
  : esc(label);
const icon = kind => `<svg aria-hidden="true"><use href="/przeglad/assets/section-icons.svg#${esc(kind)}"/></svg>`;
const facts = (items, cls) => items?.length ? `<dl class="${cls}">${each(items, item =>
  `<div><dt>${esc(item.label)}</dt><dd>${esc(item.value)}</dd></div>`)}</dl>` : '';
const links = items => items?.length ? `<div class="sources">${each(items, item => link(item.url, `${item.label} ↗`))}</div>` : '';

function consentMedia(content, media) {
  return `<div class="source-embed" data-digest-embed><div class="player-slot">
    <button type="button" class="load-player" hidden><span class="play-icon" aria-hidden="true">▶</span>
    <strong>Wczytaj multimedia</strong><span class="privacy-note">Połączenie z zewnętrznym serwisem: ${esc(new URL(media.src).hostname)}</span></button>
    <template>${content}</template></div>${link(media.src, 'Otwórz źródło ↗', 'original')}</div>`;
}

function renderEmbed(media) {
  const player = digestEmbed(media.src);
  if (!player) return '';
  return `<div class="source-embed format-${esc(player.format)}" data-digest-embed><div class="player-slot">`
    + `<button type="button" class="load-player" hidden><span class="play-icon" aria-hidden="true">▶</span><strong>Odtwórz przez ${
     esc(player.provider)}</strong><span class="privacy-note">Wczytanie połączy Cię z zewnętrznym serwisem.</span></button>`
    + `<template><iframe src="${esc(player.src)}" title="${esc(`${media.alt} · ${player.provider}`)
     }" sandbox="allow-scripts allow-same-origin allow-presentation" allow="encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" loading="lazy"></iframe></template></div>${
     link(media.src, `Otwórz w ${player.provider} ↗`, 'original')}</div>`;
}

function renderMedia(media, eager = false) {
  if (!media || !isDigestMediaUrl(media.src)) return '';
  let content = '';
  if (media.kind === 'embed') content = renderEmbed(media);
  else if (media.kind === 'video') {
    content = `<video controls playsinline preload="none" aria-label="${esc(media.alt)
       }"><source src="${esc(media.src)}"><a href="${esc(media.src)}">${esc(media.alt)}</a></video>`;
  } else {
    content = `<img src="${esc(media.src)}" alt="${esc(media.alt)}" loading="${
       eager ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer">`;
  }
  // Local editorial assets may load immediately; third-party requests need consent.
  if (media.kind !== 'embed' && isHttpsUrl(media.src)) content = consentMedia(content, media);
  return `<figure class="digest-media aspect-${esc(media.aspect ?? 'wide')}">${content
     }${media.transcript ? `<details class="transcript"><summary>Transkrypcja / opis</summary>${text('p', media.transcript)}</details>` : ''
     }<figcaption>${esc(media.alt)} · ${link(media.source, media.credit)}</figcaption></figure>`;
}

function gallery(items) {
  return items?.length ? `<div class="gallery">${each(items, item => renderMedia(item))}</div>` : '';
}

function renderCard(card, featured) {
  const score = card.score ? `<div class="score">${text('span', card.score.home)}${text('strong', card.score.result)
     }${text('span', card.score.away)}${text('small', card.score.detail)}</div>` : '';
  const quote = card.quote ? `<blockquote>${esc(card.quote.text)}${text('footer', card.quote.attribution)}</blockquote>` : '';
  const price = card.price ? `<div class="offer-price">${text('strong', card.price)}${text('del', card.previousPrice)}</div>` : '';
  return `<article class="digest-card${featured ? ' featured' : ''}">${renderMedia(card.media)
     }<div class="card-copy">${text('span', card.kicker, 'kicker')}${text('h3', card.title)}${score}${quote}${price
     }${text('p', card.deadline, 'deadline')}${facts(card.facts, 'facts')}${text('p', card.body)}${gallery(card.gallery)
     }${links(card.links)}</div></article>`;
}

function renderTable(table) {
  if (!table) return '';
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="${esc(table.title)}"><table>${
     text('caption', table.title)}<thead><tr>${each(table.columns, col => `<th scope="col">${esc(col)}</th>`)
     }</tr></thead><tbody>${each(table.rows, row => `<tr>${each(row, (cell, i) => i === 0
      ? `<th scope="row">${esc(cell)}</th>` : text('td', cell))}</tr>`)}</tbody></table></div>`;
}

function renderChart(chart) {
  if (!chart) return '';
  return `<figure class="chart">${text('figcaption', `${chart.title} (${chart.unit})`)
     }${each(chart.items, item => `<div class="chart-row">${text('span', item.label)}<meter min="0" max="${
       esc(chartMax(chart.items))}" value="${esc(item.value)}" aria-label="${esc(item.label)}"></meter>${
       text('strong', `${item.value} ${chart.unit}`)}</div>`)
     }${chart.source ? link(chart.source.url, chart.source.label, 'chart-source') : ''}</figure>`;
}

function renderCallouts(items) {
  return each(items, item => `<aside class="callout tone-${esc(item.tone ?? 'info')}">${
     text('h3', item.title)}${text('p', item.body)}${links(item.links)}</aside>`);
}

function renderLead(magazine) {
  const nav = magazine.sections?.length ? `<nav class="quicklinks" aria-label="Sekcje wydania">${
     each(magazine.sections, (section, i) => `<a href="#magazine-${i}">${icon(section.kind)}${esc(section.title)}</a>`)}</nav>` : '';
  return `<div class="digest-magazine"><div class="magazine-lead">${renderMedia(magazine.cover, true)
     }${facts(magazine.stats, 'stats')}${nav}</div></div>`;
}

function renderSections(magazine) {
  return `<div class="digest-magazine magazine-sections">${each(magazine.sections, (section, i) => {
    const cards = section.cards?.length ? `<div class="card-grid">${each(section.cards, (card, j) =>
      renderCard(card, section.layout === 'feature' && j === 0))}</div>` : '';
    return `<section class="magazine-section kind-${esc(section.kind)} layout-${esc(section.layout ?? 'grid')
       }" id="magazine-${i}"><h2>${icon(section.kind)}${esc(section.title)}</h2>${
       text('p', section.intro, 'section-note')}${gallery(section.gallery)}${renderTable(section.table)
       }${renderChart(section.chart)}${cards}${renderCallouts(section.callouts)}${text('p', section.note, 'section-note')}</section>`;
  })}${renderCallouts(magazine.callouts)}${text('p', magazine.note, 'section-note')}</div>`;
}

export function renderDigestMagazine(magazine, part) {
  if (!magazine) return '';
  return part === 'lead' ? renderLead(magazine) : part === 'sections' ? renderSections(magazine) : '';
}

// Machine-readable article fallback includes every editorial field, without player markup.
const md = value => esc(value)
  .replace(/[\\[\]#*_~|!\x60]/gu, '\\$&').replace(/\r?\n/g, ' ');
function encodeIndent(indent) {
  return indent.replace(/ /g, '&#32;').replace(/\t/g, '&#9;');
}

function mdProse(value) {
  const lines = String(value ?? '').replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
  const result = [];
  for (const line of lines) {
    if (!line.trim()) {
      result.push('');
      continue;
    }
    result.push(md(line).replace(/^([ \t]*)(\d{1,9})([.)])(?=\s|$)/u, '$1$2\\$3')
      .replace(/^([ \t]*)([-+=])(?=\s|$|[-+=])/u, '$1\\$2')
      .replace(/^(?: {4}| {0,3}\t)/u, encodeIndent));
  }
  return result.join('\n');
}
const mdLink = (url, label) => (isHttpsUrl(url) || isDigestMediaUrl(url))
  ? `[${md(label)}](<${esc(url.replaceAll('<', '%3C').replaceAll('>', '%3E'))}>)` : md(label);
const mdList = (items, fn) => (items ?? []).map(fn);
const mdFacts = items => mdList(items, item => `- ${md(item.label)}: ${md(item.value)}`);
const mdLinks = items => mdList(items, item => `- ${mdLink(item.url, item.label)}`);
const mdMedia = item => item ? [
  `${mdLink(item.src, item.alt)} · ${mdLink(item.source, item.credit)}`,
  ...(item.transcript ? [mdProse(item.transcript)] : []),
] : [];
function mdCallouts(items) {
  const result = [];
  for (const item of items ?? []) {
    result.push(`**${md(item.tone ?? "info")}: ${md(item.title)}**`, mdProse(item.body), ...mdLinks(item.links));
  }
  return result;
}

function mdCard(card) {
  return [
    `### ${md(card.title)}`, md(card.kicker), ...mdMedia(card.media),
    card.score ? md([card.score.home, card.score.result, card.score.away, card.score.detail].filter(Boolean).join(' · ')) : '',
    card.quote ? `> ${md(card.quote.text)} · ${md(card.quote.attribution)}` : '',
    md([card.price, card.previousPrice, card.deadline].filter(Boolean).join(' · ')),
    ...mdFacts(card.facts), mdProse(card.body), ...mdList(card.gallery, mdMedia).flat(), ...mdLinks(card.links),
  ];
}

function mdSection(section) {
  const table = section.table ? [
    md(section.table.title),
    `| ${section.table.columns.map(md).join(' | ')} |\n| ${section.table.columns.map(() => '---').join(' | ')} |\n${
       section.table.rows.map(row => `| ${row.map(md).join(' | ')} |`).join('\n')}`,
  ] : [];
  const chart = section.chart ? [md(section.chart.title), ...mdList(section.chart.items, item =>
    `- ${md(item.label)}: ${item.value} ${md(section.chart.unit)}`), ...mdLinks(section.chart.source ? [section.chart.source] : [])] : [];
  return [`## ${md(section.title)}`, `Topic: ${md(section.kind)}`, mdProse(section.intro), ...mdList(section.gallery, mdMedia).flat(), ...table, ...chart,
    ...mdList(section.cards, mdCard).flat(), ...mdCallouts(section.callouts), mdProse(section.note)];
}

export function magazineToMarkdown(magazine) {
  if (!magazine) return '';
  return [...mdMedia(magazine.cover), ...mdFacts(magazine.stats), ...mdList(magazine.sections, mdSection).flat(),
    ...mdCallouts(magazine.callouts), mdProse(magazine.note)].filter(Boolean).join('\n\n');
}
