#!/usr/bin/env node
// Builds static decant pages for SEO:
//   decants/<slug>/index.html   one page per visible 10ml decant (same Hidden/Sold rules as the shop)
//   decants/index.html          "All 10ml decants" index
//   sitemap.xml                 home, terms, privacy, decants index, every decant page
// Uses the same public Catalog sheet tab ("10ml Travel") and the same parseTravelTable() as index.html,
// and copies the site's own header markup (wordmark + logo) so the pages follow header changes.
// Preview detection: if index.html carries the PREVIEW ONLY banner, pages get noindex + the banner,
// and robots.txt is left untouched (the preview keeps "Disallow: /").
const fs = require('fs');
const https = require('https');
const path = require('path');
const ogCards = require('./og-cards');
let CARD_KEYS = new Map(); // slug -> link-card key, filled in main()

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'decants');
const SHEET_ID = '1qbzipee61G8YtRI9JAKAmtv7PNl7CtKWYD_xeKu_-cc';
const SITE = 'https://ambrette.store';
const SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/gviz/tq?tqx=out:json&sheet=' + encodeURIComponent('10ml Travel') + '&t=' + Date.now();

// Contiguous US plus Washington, D.C.; excludes Alaska, Hawaii and US territories.
const SHIPPING_REGIONS = 'AL AZ AR CA CO CT DE DC FL GA ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const IS_PREVIEW = html.includes('id="pv-banner"');

function takeFunction(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error('Could not find ' + startMarker);
  return new Function(source.slice(start, end) + '\nreturn ' + startMarker.replace(/\(.*$/, '').replace(/^function /, '') + ';')();
}
const parseTravelTable = takeFunction(html, 'function parseTravelTable(table) {', '\nlet travelLoaded = false;');

function fetchText(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        fetchText(res.headers.location).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('Sheet request failed: ' + res.statusCode)); return; }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

function esc(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// ---- Promo (same rules as index.html) ----
function promoState() {
  const ends = (html.match(/var ends = Date\.parse\("([^"]+)"\)/) || [])[1];
  const pct = Number((html.match(/percent:\s*(\d+)/) || [])[1] || 15);
  const active = ends ? Date.now() < Date.parse(ends) : false;
  return { active: active && pct > 0 && pct < 100, percent: pct };
}
const PROMO = promoState();
function promoPrice(price) {
  let cents = Math.round(Number(price) * 100);
  if (PROMO.active) cents = Math.round(cents * (100 - PROMO.percent) / 100);
  return cents / 100;
}
function money(n) { n = Number(n); return (Math.round(n * 100) % 100 === 0) ? String(Math.round(n)) : n.toFixed(2); }

// ---- Names ----
// Concentration shown with the name: the sheet's Concentration, or "Extrait de Parfum" when the
// name itself ends in "Extrait" and the Concentration cell is blank.
function concentrationOf(item) {
  const c = String(item.concentration || '').trim();
  if (c) return c;
  if (/\bextrait$/i.test(String(item.name || '').trim())) return 'Extrait de Parfum';
  return '';
}
function productName(item) {
  const c = concentrationOf(item);
  const name = String(item.name || '').trim();
  if (!c) return name;
  const nl = name.toLowerCase(), cl = c.toLowerCase();
  if (nl.includes(cl)) return name;
  const lastWord = nl.split(/\s+/).pop();
  if (lastWord && cl.split(/\s+/)[0] === lastWord) return name + c.slice(lastWord.length);
  return name + ' ' + c;
}
function decantSlug(item) {
  return slugify(productName(item)) + '-10ml';
}

// ---- Search aliases (brand nicknames and line nicknames people type into Google) ----
const BRAND_ALIASES = {
  'maison francis kurkdjian': ['MFK', 'Maison Francis Kurkdjian'],
  'parfums de marly': ['PDM', 'Parfums de Marly'],
  'yves saint laurent': ['YSL', 'Yves Saint Laurent'],
  'jean paul gaultier': ['JPG', 'Jean Paul Gaultier'],
  'giorgio armani': ['Armani'],
  'bvlgari': ['Bulgari'],
  'casamorati': ['Xerjoff Casamorati']
};
const LINE_ALIASES = [
  { match: /baccarat rouge 540/i, aliases: ['BR540', 'Baccarat Rouge 540', 'Baccarat 540'] },
  { match: /^myslf$/i, aliases: ['MYSLF', 'Myself'] },
  { match: /born in roma/i, aliases: ['Born in Roma'] },
  { match: /le gemme/i, aliases: ['Le Gemme'] },
  { match: /stronger with you/i, aliases: ['SWY'] }
];
function aliasesFor(item) {
  const out = [];
  const brand = String(item.brand || '').trim();
  (BRAND_ALIASES[brand.toLowerCase()] || []).forEach((a) => out.push(a));
  LINE_ALIASES.forEach((l) => { if (l.match.test(item.name)) l.aliases.forEach((a) => out.push(a)); });
  const full = productName(item).toLowerCase();
  const seen = new Set();
  return out.filter((a) => {
    const k = a.toLowerCase();
    if (seen.has(k) || k === brand.toLowerCase()) return false;
    seen.add(k);
    return true;
  }).map((a) => ({ text: a, inName: new RegExp('(^|[^a-z0-9])' + a.toLowerCase().replace(/[^a-z0-9]+/g, '[^a-z0-9]+') + '([^a-z0-9]|$)').test(full) }));
}

// ---- Images: self-hosted composite (bottle + 10ml atomizer), same mapping as index.html ----
function compositeMap() {
  const m = html.match(/const TRAVEL_COMPOSITES = \{([\s\S]*?)\};/);
  const map = {};
  if (m) {
    const re = /"([^"]+)":\s*"([^"]+)"/g;
    let x;
    while ((x = re.exec(m[1]))) map[x[1]] = x[2];
  }
  return map;
}
const COMPOSITES = compositeMap();
function imageFor(item) {
  const raw = String(item.img || '');
  const m = raw.match(/\/images\/10ml\/(?:thumbs\/)?([^/?#]+)\.(?:png|webp)(?:[?#]|$)/i);
  let slug = m ? decodeURIComponent(m[1]).toLowerCase() : '';
  if (!slug) {
    const file = decodeURIComponent(raw.split('?')[0].split('/').pop() || '').toLowerCase();
    slug = COMPOSITES[file] || '';
  }
  if (slug && fs.existsSync(path.join(ROOT, 'images', '10ml', slug + '.png'))) {
    return { rel: 'images/10ml/' + slug + '.png', abs: SITE + '/images/10ml/' + encodeURIComponent(slug) + '.png', composite: true };
  }
  // Fall back to the sheet image, rewritten onto ambrette.store when it lives on the site.
  let file = '';
  try { const u = new URL(raw); if (/\/images\//.test(u.pathname)) file = decodeURIComponent(u.pathname.split('/images/')[1]); } catch (e) { file = raw.replace(/^\.?\/?images\//, ''); }
  if (file && fs.existsSync(path.join(ROOT, 'images', file))) return { rel: 'images/' + file, abs: SITE + '/images/' + file.split('/').map(encodeURIComponent).join('/'), composite: false };
  return { rel: '', abs: '', composite: false };
}

function compositeSlugOf(item) {
  const raw = String(item.img || '');
  const m = raw.match(/\/images\/10ml\/(?:thumbs\/)?([^/?#]+)\.(?:png|webp)(?:[?#]|$)/i);
  if (m) return decodeURIComponent(m[1]).toLowerCase();
  const file = decodeURIComponent(raw.split('?')[0].split('/').pop() || '').toLowerCase();
  return COMPOSITES[file] || '';
}

// ---- Header from index.html ----
function headerMarkup(root) {
  const s = html.indexOf('<header>');
  const e = html.indexOf('</header>', s);
  if (s < 0 || e < 0) throw new Error('No <header> in index.html');
  let h = html.slice(s, e + '</header>'.length);
  // The shop header's h1 becomes a link home; each decant page has its own single H1 (the product name).
  h = h.replace(/<h1 id="logo-home"[^>]*>/, '<a class="logo-home" id="logo-home" href="' + root + '" aria-label="Ambrette, back to the shop">');
  h = h.replace('</h1>', '</a>');
  // Header controls that only make sense on the shop grid.
  h = h.replace(/<div class="view-toggle">[\s\S]*?<\/div>\s*(?=<button type="button" class="bag-btn")/, '');
  h = h.replace(/<button type="button" class="header-search-btn"[\s\S]*?<\/button>/, '');
  h = h.replace(/<button type="button" class="bag-btn" id="bag-btn"([^>]*)hidden>/, '<a class="bag-btn" id="bag-btn" href="' + root + '?tab=travel&bag=open"$1>');
  h = h.replace(/(<a class="bag-btn"[\s\S]*?<\/span>)<\/button>/, '$1</a>');
  h = h.replace(/onclick="toggleTheme\(\)"/g, 'onclick="ambretteToggleTheme()"');
  return h;
}
function bannerMarkup() {
  const m = html.match(/<div id="pv-banner"[\s\S]*?<\/div>/);
  return m ? m[0] : '';
}
function iconLinks(root) {
  const links = html.match(/<link rel="(?:icon|apple-touch-icon|manifest)"[^>]*>/g) || [];
  return links.map((l) => l.replace(/href="\.\//, 'href="' + root)).join('\n');
}
function fontFaces(root) {
  const blocks = html.match(/@font-face\s*\{[\s\S]*?\}/g) || [];
  return blocks.filter((b) => /Pirata One/.test(b)).map((b) => b.replace(/url\("\/?fonts\//g, 'url("' + root + 'fonts/')).join('\n');
}

const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', system-ui, sans-serif";

function logoCss() {
  const pick = (re, fallback) => { const m = html.match(re); return m ? m[0].trim() : fallback; };
  return [
    pick(/#logo-home \{[^}]*\}/, '#logo-home { display: inline-flex; align-items: center; gap: 0.16em; }'),
    pick(/#logo-home \.header-logo \{[^}]*\}/, ''),
    pick(/body\.dark #logo-home \.header-logo \{[^}]*\}/, '')
  ].filter(Boolean).join('\n') + '\n#logo-home { font-family: "Pirata One", serif; font-size: 56px; font-weight: 400; letter-spacing: 0.02em; line-height: 1.1; cursor: pointer; color: inherit; text-decoration: none; }';
}
function baseCss(root) {
  return fontFaces(root) + '\n'
+ '* { box-sizing: border-box; margin: 0; padding: 0; }\n'
+ 'html { background: #fff; }\n'
+ 'html:has(body.dark) { background: #111; }\n'
+ 'body { font-family: ' + FONT + '; background: #fff; color: #111; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); -webkit-font-smoothing: antialiased; }\n'
+ 'body.dark { background: #111; color: #eee; }\n'
+ 'header { padding: 24px 40px; display: flex; justify-content: space-between; align-items: center; }\n'
+ logoCss() + '\n'
+ '#logo-home:focus-visible { outline: 2px solid rgba(0,0,0,0.35); outline-offset: 4px; border-radius: 4px; }\n'
+ 'body.dark #logo-home:focus-visible { outline-color: rgba(255,255,255,0.55); }\n'
+ '@media (max-width: 700px) { header { padding: 18px 16px; } }\n'
+ (html.match(/@media \(max-width: 700px\) \{ header h1 \{ font-size: [^}]*\} \}/) || [''])[0].replace('header h1', '#logo-home') + '\n'
+ (html.match(/@media \(max-width: 360px\) \{ header h1 \{ font-size: [^}]*\} \}/) || [''])[0].replace('header h1', '#logo-home') + '\n'
+ '.header-actions { display: flex; align-items: center; gap: 12px; flex-shrink: 0; }\n'
+ '.bag-btn { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 40px; border-radius: 50%; color: #1c1c1e; text-decoration: none; }\n'
+ '.bag-btn svg { width: 24px; height: 24px; }\n'
+ '.bag-btn .bag-badge { position: absolute; top: 2px; right: 0; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 999px; background: #111; color: #fff; font-size: 10.5px; font-weight: 700; line-height: 17px; text-align: center; }\n'
+ 'body.dark .bag-btn { color: #f5f5f7; }\n'
+ 'body.dark .bag-btn .bag-badge { background: #f5f5f7; color: #111; }\n'
+ '.menu-btn { display: none; align-items: center; justify-content: center; width: 40px; height: 40px; border: 0; background: transparent; color: #1c1c1e; cursor: pointer; border-radius: 50%; }\n'
+ '.menu-btn svg { width: 22px; height: 22px; }\n'
+ '.menu-btn .ico-sun { display: none; }\n'
+ 'body.dark .menu-btn { color: #f5f5f7; }\n'
+ 'body.dark .menu-btn .ico-moon { display: none; }\n'
+ 'body.dark .menu-btn .ico-sun { display: block; }\n'
+ '.theme-toggle { flex-shrink: 0; width: 54px; height: 27px; background: #000; border-radius: 999px; position: relative; cursor: pointer; border: none; }\n'
+ '.theme-toggle .knob { position: absolute; top: 2.5px; left: 2.5px; width: 22px; height: 22px; background: #fff; border-radius: 50%; transition: transform 0.2s; }\n'
+ '.theme-toggle .icon { position: absolute; top: 50%; transform: translateY(-50%); font-size: 12px; line-height: 1; }\n'
+ '.theme-toggle .moon { right: 7px; color: #fff; }\n'
+ '.theme-toggle .sun { left: 7px; color: #000; display: none; }\n'
+ 'body.dark .theme-toggle { background: #fff; }\n'
+ 'body.dark .theme-toggle .knob { transform: translateX(27px); background: #000; }\n'
+ 'body.dark .theme-toggle .moon { display: none; }\n'
+ 'body.dark .theme-toggle .sun { display: block; }\n'
+ '@media (max-width: 768px) { .header-actions .menu-btn.mobile-theme-btn { display: inline-flex; } .header-actions .theme-toggle { display: none; } }\n'
+ '@media (max-width: 700px) { .header-actions { gap: 8px; } .menu-btn { width: 36px; height: 36px; } }\n';
}

const PAGE_CSS = ''
+ '.dp { max-width: 1040px; margin: 0 auto; padding: 8px 40px 40px; }\n'
+ '.dp-back { display: inline-block; margin: 4px 0 18px; font-size: 14px; color: #6e6e73; text-decoration: none; }\n'
+ '.dp-back:hover { text-decoration: underline; text-underline-offset: 3px; }\n'
+ '.dp-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 48px; align-items: start; }\n'
+ '.dp-photo { background: #fafafa; border-radius: 22px; overflow: hidden; aspect-ratio: 1 / 1; display: flex; align-items: center; justify-content: center; }\n'
+ '.dp-photo img { width: 100%; height: 100%; object-fit: contain; display: block; }\n'
+ 'body.dark .dp-photo { background: #fafafa; }\n'
+ '.dp-brand { font-size: 12px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; color: #333; }\n'
+ 'body.dark .dp-brand { color: #d1d1d6; }\n'
+ '.dp h1 { font-size: 30px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.15; margin: 6px 0 6px; }\n'
+ '.dp-kind { font-size: 14px; color: #6e6e73; text-transform: capitalize; }\n'
+ '.dp-price { margin: 16px 0 0; font-size: 20px; font-variant-numeric: tabular-nums; }\n'
+ '.dp-price .retail { text-decoration: line-through; color: #888; margin-right: 8px; font-weight: 500; }\n'
+ 'body.dark .dp-price .retail { color: #8e8e93; }\n'
+ '.dp-price .sale { color: #c00; font-weight: 700; }\n'
+ '.dp-price .now { font-weight: 700; }\n'
+ '.dp-promo { margin-top: 4px; font-size: 13px; color: #6e6e73; }\n'
+ '.dp-add { appearance: none; -webkit-appearance: none; display: block; width: 100%; margin: 18px 0 0; padding: 15px 18px; border-radius: 999px; border: 1px solid #111; background: #111; color: #fff; font: inherit; font-size: 16px; font-weight: 600; text-align: center; text-decoration: none; cursor: pointer; }\n'
+ 'body.dark .dp-add { background: #f5f5f7; color: #111; border-color: #f5f5f7; }\n'
+ '.dp-add[aria-disabled="true"] { opacity: 0.5; pointer-events: none; }\n'
+ '.dp-shop { display: block; margin-top: 12px; text-align: center; font-size: 14px; color: #6e6e73; text-decoration: underline; text-underline-offset: 3px; }\n'
+ '.dp-trust { margin: 18px 0 0; border-radius: 14px; padding: 10px 12px 8px; background: #faf6ee; border: 1px solid rgba(170, 130, 55, 0.18); text-align: center; }\n'
+ '.dp-trust-line { font-size: 12.5px; font-weight: 600; color: #3a3a3c; display: flex; justify-content: center; gap: 8px; flex-wrap: wrap; }\n'
+ '.dp-trust-line i { font-style: normal; color: #b8a98a; }\n'
+ '.dp-trust-foot { margin-top: 7px; padding-top: 7px; border-top: 1px solid rgba(120, 90, 30, 0.14); font-size: 12px; line-height: 1.3; color: #8a8173; }\n'
+ 'body.dark .dp-trust { background: rgba(60, 54, 40, 0.45); border-color: rgba(224, 187, 102, 0.22); }\n'
+ 'body.dark .dp-trust-line { color: #f5f5f7; }\n'
+ '.dp-notes { display: block; width: fit-content; max-width: 100%; margin-top: 5px; margin-left: auto; margin-right: auto; border-top: 0; padding-top: 0; text-align: left; }\n'
+ 'body.dark .dp-notes { border-color: #2c2c2e; }\n'
+ '.dp-notes div { display: grid; grid-template-columns: 58px 1fr; gap: 10px; padding: 5px 0; font-size: 14px; line-height: 1.4; }\n'
+ '.dp-notes div:first-child { padding-top: 0; }\n'
+ '.dp-notes dt, .dp-notes .k { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: #8e8e93; padding-top: 2px; }\n'
+ '.dp h2 { font-size: 17px; font-weight: 600; margin: 26px 0 8px; }\n'
+ '.dp-desc { font-size: 15px; line-height: 1.55; color: #3a3a3c; }\n'
+ 'body.dark .dp-desc { color: #d1d1d6; }\n'
+ '.dp-aka { margin-top: 8px; font-size: 13px; color: #8e8e93; }\n'
+ '.dp-policy { margin-top: 8px; font-size: 13.5px; line-height: 1.5; color: #6e6e73; }\n'
+ '.dp-policy a { color: inherit; }\n'
+ ".dc-more { margin-top: 8px; }\n"
+ ".dc-grid, .dc-grid * { font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', system-ui, sans-serif; }\n"
+ ".dc-grid { list-style: none; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 24px; align-items: stretch; }\n"
+ ".dc-grid > li { min-width: 0; }\n"
+ ".dc-card { display: flex; flex-direction: column; height: 100%; border: 1px solid #eee; border-radius: 4px; overflow: hidden; background: #fff; color: #111; text-decoration: none; transition: box-shadow 220ms ease, border-color 220ms ease, transform 220ms ease; }\n"
+ ".dc-card:focus-visible { outline: 2px solid rgba(0,0,0,0.35); outline-offset: 2px; }\n"
+ ".dc-photo { display: block; flex-shrink: 0; background: #fafafa; }\n"
+ ".dc-photo img { display: block; width: 100%; height: auto; aspect-ratio: 1 / 1; object-fit: contain; padding: 8px; background: #fafafa; transition: transform 220ms ease; }\n"
+ ".dc-photo { overflow: hidden; aspect-ratio: 1 / 1; }\n"
+ ".dc-info { display: flex; flex-direction: column; flex: 1; padding: 16px; }\n"
+ ".dc-brand { display: block; font-size: 12px; color: #333; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; }\n"
+ ".dc-name { display: block; font-size: 16px; font-weight: 400; line-height: 1.3; margin: 4px 0 8px; overflow-wrap: anywhere; }\n"
+ ".dc-price { display: block; margin-top: auto; padding-top: 6px; font-size: 15px; font-variant-numeric: tabular-nums; }\n"
+ ".dc-price .retail { text-decoration: line-through; color: #888; margin-right: 8px; font-weight: 500; }\n"
+ ".dc-price .sale { color: #c00; font-weight: 600; }\n"
+ ".dc-price .now { font-weight: 700; }\n"
+ "body.dark .dc-card { border-color: #333; background: #1a1a1a; color: #eee; }\n"
+ "body.dark .dc-brand { color: #aaa; }\n"
+ "body.dark .dc-price .retail { color: #8e8e93; }\n"
+ "body.dark .dc-card:focus-visible { outline-color: rgba(255,255,255,0.55); }\n"
+ "@media (hover: hover) { .dc-card:hover { transform: translateY(-2px); border-color: #dcdce0; box-shadow: 0 10px 26px rgba(0, 0, 0, 0.09), 0 2px 6px rgba(0, 0, 0, 0.04); } body.dark .dc-card:hover { border-color: #4a4a4f; box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5), 0 2px 6px rgba(0, 0, 0, 0.3); } .dc-card:hover img { transform: scale(1.03); } }\n"
+ "@media (max-width: 760px) { .dc-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; } .dc-info { padding: 12px; } .dc-brand { font-size: 11px; } .dc-name { font-size: 15px; } }\n"
+ "@media (prefers-reduced-motion: reduce) { .dc-card, .dc-photo img { transition: none; } }\n"
+ '@media (max-width: 760px) { .dp { padding: 4px 16px 32px; } .dp-grid { grid-template-columns: 1fr; gap: 18px; } .dp h1 { font-size: 25px; } .dp-photo { border-radius: 18px; } }\n'
+ '.site-footer { text-align: center; padding: 24px 24px 64px; font-size: 12px; line-height: 1.5; color: #86868b; }\n'
+ '.site-footer p { max-width: 34em; margin: 0 auto; }\n'
+ '.site-footer nav { margin-top: 8px; display: flex; justify-content: center; align-items: center; gap: 10px; }\n'
+ '.site-footer a { color: inherit; text-decoration: none; }\n'
+ 'body.dark .site-footer { color: #8e8e93; }\n'
+ '.site-footer .footer-support { margin-top: 8px; }\n'
+ '.site-footer .footer-support a { text-decoration: underline; text-underline-offset: 2px; }\n'
+ '@media (max-width: 700px) { .site-footer { padding: 16px 20px 80px; } }\n';

const THEME_BOOT = '<script>\n(function () {\n  var dark = false;\n  try { dark = localStorage.getItem("fc-theme") === "dark"; } catch (e) {}\n  if (dark) document.body.classList.add("dark");\n})();\n</script>\n';
const THEME_JS = '<script>\nfunction ambretteToggleTheme() {\n  var dark = document.body.classList.toggle("dark");\n  try { localStorage.setItem("fc-theme", dark ? "dark" : "light"); } catch (e) {}\n}\n(function () {\n  try {\n    var bag = JSON.parse(localStorage.getItem("fc-bag-10ml") || "[]");\n    var n = Array.isArray(bag) ? bag.reduce(function (s, x) { return s + (Math.max(1, parseInt(x && x.qty, 10) || 1)); }, 0) : 0;\n    var b = document.querySelector("#bag-btn .bag-badge");\n    if (b && n > 0) { b.hidden = false; b.textContent = n > 99 ? "99+" : String(n); }\n  } catch (e) {}\n})();\n</script>\n';

function footerMarkup(root) {
  return '<footer class="site-footer">\n'
    + '  <p>Independent hand-decanted fragrance samples from authentic manufacturer bottles. Not affiliated with or endorsed by any brand.</p>\n'
    + '  <nav aria-label="Legal">\n'
    + '    <a href="' + root + 'decants/">All 10ml decants</a>\n'
    + '    <span aria-hidden="true">·</span>\n'
    + '    <a href="' + root + 'terms/">Terms</a>\n'
    + '    <span aria-hidden="true">·</span>\n'
    + '    <a href="' + root + 'privacy/">Privacy</a>\n'
    + '  </nav>\n'
    + '  <p class="footer-support">Help with an order: <a href="mailto:support@ambrette.store">support@ambrette.store</a></p>\n'
    + '</footer>\n';
}

function headCommon(root, title, desc, canonical, image, ogTitle) {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">\n'
    + '<title>' + esc(title) + '</title>\n'
    + '<meta name="description" content="' + esc(desc) + '">\n'
    + '<link rel="canonical" href="' + esc(canonical) + '">\n'
    + (IS_PREVIEW ? '<meta name="robots" content="noindex,nofollow">\n' : '')
    + '<meta property="og:site_name" content="Ambrette">\n'
    + '<meta property="og:title" content="' + esc(ogTitle || title) + '">\n'
    + '<meta property="og:description" content="' + esc(desc) + '">\n'
    + (image ? '<meta property="og:image" content="' + esc(image) + '">\n'
      + '<meta property="og:image:width" content="1200">\n'
      + '<meta property="og:image:height" content="630">\n' : '')
    + '<meta property="og:url" content="' + esc(canonical) + '">\n'
    + '<meta name="twitter:card" content="summary_large_image">\n'
    + '<meta name="twitter:title" content="' + esc(ogTitle || title) + '">\n'
    + '<meta name="twitter:description" content="' + esc(desc) + '">\n'
    + (image ? '<meta name="twitter:image" content="' + esc(image) + '">\n' : '')
    + iconLinks(root) + '\n'
    + '<meta name="apple-mobile-web-app-title" content="Ambrette">\n'
    + '<style>\n' + baseCss(root) + PAGE_CSS + '</style>\n'
    + require('./feed-discovery').feedLinks(IS_PREVIEW) + require('./x-pixel.js') + '</head>\n<body>\n' + THEME_BOOT;
}

function notesList(item) {
  const n = item.notes || {};
  return [['Top', n.top], ['Heart', n.heart], ['Base', n.base]].filter((x) => String(x[1] || '').trim());
}

function priceHtml(item) {
  const p = Number(item.travelPrice);
  if (!PROMO.active) return '<span class="now">$' + money(p) + '</span>';
  return '<span class="retail">$' + money(p) + '</span><span class="sale">$' + money(promoPrice(p)) + '</span>';
}

function genderText(g) { g = String(g || ''); return g ? g.charAt(0).toUpperCase() + g.slice(1) : ''; }

// Link-preview title, e.g. "Valentino Vendetta Uomo EDP · 10ml Decant".
function decantOgTitle(item) {
  const brand = String(item.brand || '').trim();
  let name = productName(item);
  const c = concentrationOf(item);
  const sc = ogCards.shortConc(c);
  if (c && sc && c !== sc && name.toLowerCase().endsWith(c.toLowerCase())) {
    name = name.slice(0, name.length - c.length).trim() + ' ' + sc;
  }
  return brand + ' ' + name + ' · 10ml Decant';
}

function pageFor(item, slug, all) {
  const root = '../../';
  const brand = String(item.brand).trim();
  const pname = productName(item);
  const full = brand + ' ' + pname;
  const url = SITE + '/decants/' + slug + '/';
  const img = imageFor(item);
  const title = pname + ' 10ml Decant | Ambrette';
  const notes = notesList(item);
  const aliases = aliasesFor(item);
  const price = Number(item.travelPrice);
  const sell = promoPrice(price);
  const canBuy = !item.uponRequest;
  const akaShort = aliases.map((a) => a.text).filter((a, i, arr) => arr.indexOf(a) === i);
  const akaLead = aliases.filter((a) => !a.inName).map((a) => a.text).slice(0, 2);
  let desc = full + ' 10ml decant' + (akaLead.length ? ' (' + akaLead.join(', ') + ')' : '') + '. ';
  if (notes.length) desc += 'Top notes: ' + notes[0][1] + '. ';
  desc += 'Hand-decanted 10ml glass spray, $' + money(sell) + '. Free US shipping on $49+.';
  if (desc.length > 165) desc = full + ' 10ml decant' + (akaLead.length ? ' (' + akaLead.join(', ') + ')' : '') + '. $' + money(sell) + '. Free US shipping on $49+.';

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: full + ' 10ml Decant',
    image: img.abs ? [img.abs] : undefined,
    description: full + ' 10ml decant: independently hand-decanted from an authentic manufacturer bottle into a 10ml glass spray.' + (notes.length ? ' Notes: ' + notes.map((x) => x[0].toLowerCase() + ' ' + x[1]).join('; ') + '.' : ''),
    sku: slug,
    brand: { '@type': 'Brand', name: brand },
    size: '10ml',
    offers: {
      '@type': 'Offer',
      url: url,
      priceCurrency: 'USD',
      price: sell.toFixed(2),
      availability: canBuy ? 'https://schema.org/InStock' : 'https://schema.org/PreOrder',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@type': 'Organization', name: 'Ambrette' },
      shippingDetails: {
        '@type': 'OfferShippingDetails',
        shippingRate: { '@type': 'MonetaryAmount', value: sell >= 49 ? '0.00' : '5.00', currency: 'USD' },
        shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'US', addressRegion: SHIPPING_REGIONS },
        deliveryTime: {
          '@type': 'ShippingDeliveryTime',
          handlingTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 3, unitCode: 'DAY' },
          transitTime: { '@type': 'QuantitativeValue', minValue: 3, maxValue: 5, unitCode: 'DAY' }
        }
      },
      hasMerchantReturnPolicy: {
        '@type': 'MerchantReturnPolicy',
        applicableCountry: 'US',
        returnPolicyCategory: 'https://schema.org/MerchantReturnNotPermitted',
        merchantReturnLink: SITE + '/terms/'
      }
    }
  };

  ld.description += ' ' + "Original bottle not included. Because each decant is freshly filled, decants are final sale except for items that arrive damaged, leaking, missing or incorrect.";
  ld.sku = 'd10-' + slug;
  ld.additionalProperty = [
    { '@type': 'PropertyValue', name: 'Concentration', value: String(concentrationOf(item) || '').trim() },
    { '@type': 'PropertyValue', name: 'Gender', value: String(item.gender || '').trim() ? String(item.gender).trim().charAt(0).toUpperCase() + String(item.gender).trim().slice(1).toLowerCase() : '' },
    { '@type': 'PropertyValue', name: 'Original bottle included', value: 'No' }
  ];
  ld.offers.hasMerchantReturnPolicy.description = "Because each decant is freshly filled, decants are final sale except for items that arrive damaged, leaking, missing or incorrect.";
  if (PROMO.active) ld.offers.priceValidUntil = '2027-01-07';

  if (aliases.length) ld.alternateName = aliases.map((a) => (a.inName ? a.text : a.text + ' ' + pname) + ' 10ml decant');

  const others = all.filter((x) => x.slug !== slug && x.item.brand === brand);
  const more = others.concat(all.filter((x) => x.slug !== slug && x.item.brand !== brand));
  const kind = [genderText(item.gender), concentrationOf(item), '10ml decant'].filter(Boolean).join(' · ');
  const shopItem = root + '?tab=travel&decant=' + encodeURIComponent(slug);

  let body = headerMarkup(root) + '\n'
    + '<main class="dp">\n'
    + '<a class="dp-back" href="' + root + '?tab=travel">‹ Back to the shop</a>\n'
    + '<div class="dp-grid">\n'
    + '<div class="dp-photo">' + (img.rel ? '<img src="' + root + esc(img.rel.split('/').map(encodeURIComponent).join('/')) + '" alt="' + esc(full + ' 10ml decant bottle and atomizer') + '" width="1500" height="1500" decoding="async">' : '') + '</div>\n'
    + '<div class="dp-info">\n'
    + '<div class="dp-brand">' + esc(brand) + '</div>\n'
    + '<h1>' + esc(pname) + ' 10ml Decant</h1>\n'
    + '<div class="dp-kind">' + esc(kind) + '</div>\n'
    + '<div class="dp-price">' + priceHtml(item) + '</div>\n'
    + (PROMO.active ? '<div class="dp-promo">The New Year Event · ' + PROMO.percent + '% off 10ml decants</div>\n' : '')
    + (canBuy
      ? '<a class="dp-add" id="dp-add" href="' + esc(shopItem + '&add=1') + '" rel="nofollow">Add to Bag — $' + money(sell) + '</a>\n'
      : '<a class="dp-add" href="' + esc(shopItem) + '">Special Order — view in the shop</a>\n')
    + '<a class="dp-shop" href="' + esc(shopItem) + '">View in the shop</a>\n'
    + '<div class="dp-trust"><div class="dp-trust-line"><span>100% Authentic</span><i aria-hidden="true">·</i><span>10ml Glass Spray</span><i aria-hidden="true">·</i><span>~150 sprays</span></div>'
    + '<div class="dp-trust-foot">Original bottle not included — independently hand-decanted from an authentic manufacturer bottle. Not affiliated with or endorsed by any brand.</div></div>\n'
    + (notes.length ? '<dl class="dp-notes">' + notes.map((x) => '<div><dt class="k">' + x[0].toUpperCase() + '</dt><dd>' + esc(x[1]) + '</dd></div>').join('') + '</dl>\n' : '')
    + '</div>\n</div>\n'
    + '<section>\n<h2>About this 10ml decant</h2>\n'
    + '<p class="dp-desc">' + esc(full) + ' in a 10ml glass spray, independently hand-decanted by Ambrette from an authentic manufacturer bottle. A 10ml decant holds about 150 sprays, so you can wear ' + esc(pname) + ' for weeks before committing to a full bottle. The original retail bottle is not included.</p>\n'
    + (aliases.length ? '<p class="dp-aka">Also searched as: ' + esc(aliases.map((a) => a.text).join(', ')) + '.</p>\n' : '')
    + '</section>\n'
    + '<section>\n<h2>Shipping &amp; returns</h2>\n'
    + '<p class="dp-policy">Free US Ground shipping on orders of $49 or more after discounts; orders under $49 pay $5.00 flat-rate US Ground shipping. Ships to the contiguous United States and Washington, D.C. only. Because each decant is freshly filled, decants are final sale except for items that arrive damaged, leaking, missing or incorrect. See our <a href="' + root + 'terms/">Terms</a>.</p>\n'
    + '</section>\n'
    + (more.length ? "<section class=\"dc-more\" id=\"more-decants\"><h2>More decants</h2>" + cardGrid(more, root) + "</section>\n" : "")
    + '</main>\n'
    + footerMarkup(root)
    + (IS_PREVIEW ? bannerMarkup() + '\n' : '')
    + '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</script>\n'
    + THEME_JS
    + '<script src="../../reviews.js?v=1" defer></script>\n' // VERIFIED-BUYER REVIEWS (MB-94)
    + require('./web-analytics.js')
    + '</body>\n</html>\n';
  const card = CARD_KEYS.get(slug);
  return headCommon(root, title, desc, url, card ? ogCards.cardUrl(SITE, card) : (img.abs || SITE + '/images/og/ambrette-og-centered.jpg'), decantOgTitle(item)) + body;
}

function cardGrid(entries, root) {
  const base = root + 'decants/';
  return '<ul class="dc-grid">' + entries.map((x) => {
    const item = x.item;
    const im = imageFor(item);
    let src = im.rel;
    if (im.composite) {
      const file = im.rel.split('/').pop().replace(/\.[^.]+$/, '');
      const thumb = 'images/10ml/thumbs/' + file + '.webp';
      if (fs.existsSync(path.join(ROOT, thumb))) src = thumb;
    }
    const pname = productName(item);
    const image = src
      ? '<img src="' + esc(root + src.split('/').map(encodeURIComponent).join('/')) + '" alt="' + esc(item.brand + ' ' + pname + ' 10ml decant') + '" width="600" height="600" loading="lazy" decoding="async">'
      : '';
    return '<li><a class="dc-card" href="' + esc(base + x.slug + '/') + '">'
      + '<div class="dc-photo">' + image + '</div>'
      + '<div class="dc-info"><div class="dc-brand">' + esc(item.brand) + '</div>'
      + '<div class="dc-name">' + esc(pname) + '</div>'
      + '<div class="dc-price">' + priceHtml(item) + '</div></div>'
      + '</a></li>';
  }).join('') + '</ul>';
}

function indexPage(all) {
  const root = '../';
  const url = SITE + '/decants/';
  const title = '10ml Decants | Ambrette';
  const desc = 'Shop authentic 10ml fragrance decants, hand-decanted into glass sprays. Free shipping on orders of $49 or more after discounts.';
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: all.map((x, i) => ({ '@type': 'ListItem', position: i + 1, url: SITE + '/decants/' + x.slug + '/', name: x.item.brand + ' ' + productName(x.item) + ' 10ml Decant' }))
  };
  const body = headerMarkup(root) + '\n'
    + '<main class="dp">\n'
    + '<a class="dp-back" href="' + root + '?tab=travel">‹ Back to the shop</a>\n'
    + '<h1>All 10ml Decants</h1>\n'
    + "<div style=\"margin-top:18px\">" + cardGrid(all, root) + "</div>\n"
    + '</main>\n'
    + footerMarkup(root)
    + (IS_PREVIEW ? bannerMarkup() + '\n' : '')
    + '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</script>\n'
    + THEME_JS
    + require('./web-analytics.js')
    + '</body>\n</html>\n';
  return headCommon(root, title, desc, url, SITE + '/images/og/ambrette-og-centered.jpg') + body;
}

function writeIfChanged(file, content) {
  let prev = null;
  try { prev = fs.readFileSync(file, 'utf8'); } catch (e) {}
  if (prev === content) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return true;
}

async function main() {
  const raw = await fetchText(SHEET_URL);
  const match = raw.match(/setResponse\(([\s\S]*)\);\s*$/);
  if (!match) throw new Error('Could not read the sheet response');
  const data = JSON.parse(match[1]);
  if (!data || data.status !== 'ok' || !data.table) throw new Error('Bad sheet response');
  const items = parseTravelTable(data.table); // drops Hidden = Yes and Sold = Yes, like the shop
  if (!items.length) throw new Error('No visible 10ml decants; refusing to wipe decant pages');
  const all = [];
  const seen = new Set();
  for (const item of items) {
    let slug = decantSlug(item);
    if (seen.has(slug)) slug = slugify(item.brand) + '-' + slug;
    if (seen.has(slug)) continue;
    seen.add(slug);
    all.push({ item, slug });
  }
  // Link-preview cards: one 1200x630 image per visible decant (hidden/sold decants are not in `all`).
  CARD_KEYS = new Map();
  const cardEntries = [];
  for (const x of all) {
    const im = imageFor(x.item);
    let rel = im.rel;
    let abs = im.abs;
    if (!rel && !abs) {
      // The composite exists on the live site but not in this checkout (preview can lag live listings).
      const slug = compositeSlugOf(x.item);
      if (slug) { rel = 'images/10ml/' + slug + '.png'; abs = SITE + '/images/10ml/' + encodeURIComponent(slug) + '.png'; }
    }
    let buf = null;
    try { buf = await ogCards.loadImage(rel, abs); } catch (e) { console.warn('Card image unavailable for ' + x.slug + ': ' + e.message); }
    if (!buf) continue;
    const key = 'decants/' + x.slug;
    CARD_KEYS.set(x.slug, key);
    cardEntries.push({ key, input: buf });
  }
  const cardStats = await ogCards.syncCards(cardEntries);
  console.log('Link cards: ' + cardEntries.length + ' decants (' + cardStats.made + ' made, ' + cardStats.reused + ' reused, ' + cardStats.removed + ' removed)');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let changed = 0;
  for (const x of all) if (writeIfChanged(path.join(OUT_DIR, x.slug, 'index.html'), pageFor(x.item, x.slug, all))) changed++;
  if (writeIfChanged(path.join(OUT_DIR, 'index.html'), indexPage(all))) changed++;
  let removed = 0;
  for (const name of fs.readdirSync(OUT_DIR)) {
    if (name === 'index.html' || seen.has(name)) continue;
    fs.rmSync(path.join(OUT_DIR, name), { recursive: true, force: true });
    removed++;
  }
  const urls = [SITE + '/', SITE + '/terms/', SITE + '/privacy/', SITE + '/decants/'].concat(all.map((x) => SITE + '/decants/' + x.slug + '/'));
  const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls.map((u) => '  <url><loc>' + esc(u) + '</loc></url>').join('\n') + '\n</urlset>\n';
  writeIfChanged(path.join(ROOT, 'sitemap.xml'), require('./feed-discovery').feedSitemap(IS_PREVIEW, sitemap));
  if (!IS_PREVIEW) {
    writeIfChanged(path.join(ROOT, 'robots.txt'), require('./feed-discovery').feedRobots(IS_PREVIEW, 'User-agent: *\nAllow: /\n\nSitemap: ' + SITE + '/sitemap.xml\n'));
  }
  const gaps = all.filter((x) => !notesList(x.item).length).map((x) => x.slug);
  const noImg = all.filter((x) => !imageFor(x.item).rel).map((x) => x.slug);
  console.log('Wrote ' + all.length + ' decant pages (' + changed + ' changed), removed ' + removed + ' stale; preview=' + IS_PREVIEW + '; promo=' + (PROMO.active ? PROMO.percent + '%' : 'off'));
  if (gaps.length) console.log('No notes: ' + gaps.join(', '));
  if (noImg.length) console.log('No self-hosted image: ' + noImg.join(', '));
  all.forEach((x) => console.log('  /decants/' + x.slug + '/'));
}

main().catch((err) => { console.error(err); process.exit(1); });
