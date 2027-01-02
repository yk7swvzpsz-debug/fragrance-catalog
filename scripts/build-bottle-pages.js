#!/usr/bin/env node
// Builds static full-size bottle SEO pages, Google Merchant feed, and combined sitemap:
//   bottles/<slug>/index.html   one page per available in-hand full bottle (InStock),
//                               plus OutOfStock noindex pages for Sold bottles (excluded from index/sitemap/feed).
//                               Special Request and Hidden bottles NEVER get pages.
//   bottles/index.html          "All Full-Size Bottles" crawlable index
//   feeds/google-merchant.xml   Google Merchant Center RSS 2.0 feed (available full bottles + 10ml decants)
//   sitemap.xml                 home, terms, privacy, /decants/, all decant pages, /bottles/, all available bottle pages
// Preview detection: if index.html carries the PREVIEW ONLY banner, pages get noindex + the banner,
// and robots.txt is left untouched.
const fs = require('fs');
const https = require('https');
const path = require('path');
const ogCards = require('./og-cards');
let CARD_KEYS = new Map(); // slug -> link-card key, filled in main()

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'bottles');
const FEEDS_DIR = path.join(ROOT, 'feeds');
const SHEET_ID = '1qbzipee61G8YtRI9JAKAmtv7PNl7CtKWYD_xeKu_-cc';
const SITE = 'https://ambrette.store';
const BOTTLE_SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/gviz/tq?tqx=out:json&gid=0&t=' + Date.now();
const DECANT_SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/gviz/tq?tqx=out:json&sheet=' + encodeURIComponent('10ml Travel') + '&t=' + Date.now();

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const IS_PREVIEW = html.includes('id="pv-banner"');

function takeFunction(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error('Could not find ' + startMarker);
  return new Function(source.slice(start, end) + '\nreturn ' + startMarker.replace(/\(.*$/, '').replace(/^function /, '') + ';')();
}
const parseInventory = takeFunction(html, 'function parseInventory(table) {', '\nfunction loadInventory()');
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
function xmlEsc(v) {
  return esc(v).replace(/'/g, '&apos;');
}
function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
function money(n) { n = Number(n); return (Math.round(n * 100) % 100 === 0) ? String(Math.round(n)) : n.toFixed(2); }

function shortConc(c) {
  const n = String(c || '').trim().toLowerCase();
  if (!n) return '';
  if (n === 'eau de parfum' || n === 'edp') return 'EDP';
  if (n === 'eau de toilette' || n === 'edt') return 'EDT';
  if (n === 'extrait de parfum' || n === 'extrait') return 'Extrait';
  if (n === 'eau de cologne' || n === 'edc') return 'EDC';
  if (n === 'parfum' || n === 'le parfum') return 'Parfum';
  return String(c).trim();
}
function bottleType(item) {
  return /^retail/i.test(String(item.type || '').trim()) ? 'Retail' : 'Tester';
}
function isNoCap(item) {
  const t = String(item.cap || '').trim().toLowerCase();
  return /^(no|n|false|0|no cap)$/.test(t);
}
// Contiguous US plus Washington, D.C.; excludes Alaska, Hawaii and US territories.
const SHIPPING_REGIONS = 'AL AZ AR CA CO CT DE DC FL GA ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
function bottleSlug(item) {
  return [slugify(item.brand), slugify(item.name), slugify(item.concentration), slugify(item.size)].filter(Boolean).join('-');
}
function bottleTitleCore(item) {
  const brand = String(item.brand || '').trim();
  const name = String(item.name || '').trim();
  const sc = shortConc(item.concentration);
  const size = String(item.size || '').trim();
  const tp = bottleType(item);
  const parts = [brand, name];
  if (sc && !name.toLowerCase().includes(sc.toLowerCase())) parts.push(sc);
  if (size) parts.push(size);
  parts.push(tp);
  return parts.join(' ');
}
function genderText(g) { g = String(g || ''); return g ? g.charAt(0).toUpperCase() + g.slice(1) : ''; }
function notesList(item) {
  const n = item.notes || {};
  return [['Top', n.top], ['Heart', n.heart], ['Base', n.base]].filter((x) => x[1]);
}

function imageFor(item) {
  const raw = String(item.img || '').trim();
  if (!raw) return { rel: '', abs: '' };
  let file = '';
  try {
    const u = new URL(raw);
    if (/\/images\//.test(u.pathname)) file = decodeURIComponent(u.pathname.split('/images/')[1]);
  } catch (e) {
    file = raw.replace(/^\.?\/?images\//, '');
  }
  if (file && fs.existsSync(path.join(ROOT, 'images', file))) {
    const enc = file.split('/').map(encodeURIComponent).join('/');
    return { rel: 'images/' + file, abs: SITE + '/images/' + enc };
  }
  if (/^https?:\/\//.test(raw)) return { rel: '', abs: raw };
  return { rel: '', abs: '' };
}

// ---- Header & styles reused from index.html (identical to build-decant-pages.js) ----
function headerMarkup(root) {
  const s = html.indexOf('<header>');
  const e = html.indexOf('</header>', s);
  if (s < 0 || e < 0) throw new Error('No <header> in index.html');
  let h = html.slice(s, e + '</header>'.length);
  h = h.replace(/<h1 id="logo-home"[^>]*>/, '<a class="logo-home" id="logo-home" href="' + root + '" aria-label="Ambrette, back to the shop">');
  h = h.replace('</h1>', '</a>');
  h = h.replace(/<div class="view-toggle">[\s\S]*?<\/div>\s*(?=<button type="button" class="bag-btn")/, '');
  h = h.replace(/<button type="button" class="header-search-btn"[\s\S]*?<\/button>/, '');
  h = h.replace(/<button type="button" class="bag-btn" id="bag-btn"([^>]*)hidden>/, '<a class="bag-btn" id="bag-btn" href="' + root + '?tab=full&bag=open"$1>');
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
+ '.theme-toggle .knob { position: absolute; top: 2.5px; left: 2.5px; width: 22px; height: 22px; background: #fff; border-radius: 50%; transition: transform .25s; }\n'
+ 'body.dark .theme-toggle { background: #333; }\n'
+ 'body.dark .theme-toggle .knob { transform: translateX(27px); }\n'
+ '@media (max-width: 700px) { .theme-toggle { display: none; } .menu-btn { display: inline-flex; } }\n'
+ '.dp { max-width: 1040px; margin: 0 auto; padding: 8px 40px 56px; }\n'
+ '@media (max-width: 700px) { .dp { padding: 4px 16px 40px; } }\n'
+ '.dp-back { display: inline-block; font-size: 14px; color: #666; text-decoration: none; margin-bottom: 18px; }\n'
+ '.dp-back:hover { color: #111; }\n'
+ 'body.dark .dp-back { color: #aaa; } body.dark .dp-back:hover { color: #fff; }\n'
+ '.dp-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 40px; align-items: start; }\n'
+ '@media (max-width: 780px) { .dp-grid { grid-template-columns: 1fr; gap: 22px; } }\n'
+ '.dp-photo { aspect-ratio: 1 / 1; background: #f5f5f7; border-radius: 14px; display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 18px; }\n'
+ 'body.dark .dp-photo { background: #1c1c1e; }\n'
+ '.dp-photo img { max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; }\n'
+ '.dp-brand { font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #666; margin-bottom: 6px; }\n'
+ 'body.dark .dp-brand { color: #aaa; }\n'
+ '.dp h1 { font-size: 30px; line-height: 1.18; font-weight: 700; letter-spacing: -0.015em; margin-bottom: 8px; }\n'
+ '@media (max-width: 700px) { .dp h1 { font-size: 24px; } }\n'
+ '.dp-kind { font-size: 14px; color: #555; margin-bottom: 14px; }\n'
+ 'body.dark .dp-kind { color: #bbb; }\n'
+ '.dp-price { font-size: 24px; font-weight: 700; margin-bottom: 14px; display: flex; align-items: baseline; gap: 10px; }\n'
+ '.dp-price .sale { color: #c00; }\n'
+ '.dp-price .retail { font-size: 16px; font-weight: 400; color: #888; text-decoration: line-through; }\n'
+ '.dp-price .retail-label, .dc-price .retail-label { font-size: 12px; font-weight: 500; color: #888; text-decoration: none; margin-right: -4px; }\n'
+ 'body.dark .dp-price .retail-label, body.dark .dc-price .retail-label { color: #8e8e93; }\n'
+ '.dp-sold-badge { display: inline-block; background: #222; color: #fff; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; padding: 5px 10px; border-radius: 6px; margin-bottom: 14px; }\n'
+ 'body.dark .dp-sold-badge { background: #f5f5f7; color: #111; }\n'
+ '.dp-add { display: block; width: 100%; text-align: center; background: #111; color: #fff; text-decoration: none; font-size: 16px; font-weight: 600; padding: 14px 18px; border-radius: 10px; margin-bottom: 10px; }\n'
+ 'body.dark .dp-add { background: #f5f5f7; color: #111; }\n'
+ '.dp-shop { display: block; width: 100%; text-align: center; border: 1px solid #ddd; color: inherit; text-decoration: none; font-size: 14px; font-weight: 500; padding: 11px 16px; border-radius: 10px; margin-bottom: 16px; }\n'
+ 'body.dark .dp-shop { border-color: #333; }\n'
+ '.dp-tester-note { font-family: ' + FONT + '; font-size: 13px; line-height: 1.5; color: #555; margin: 0 0 16px; }\n'
+ 'body.dark .dp-tester-note { color: #aaa; }\n'
+ '.dp-trust { background: #f5f5f7; border-radius: 10px; padding: 12px 14px; margin-bottom: 18px; font-size: 13px; line-height: 1.45; }\n'
+ 'body.dark .dp-trust { background: #1c1c1e; }\n'
+ '.dp-trust-line { display: flex; flex-wrap: wrap; gap: 6px; font-weight: 600; margin-bottom: 5px; }\n'
+ '.dp-trust-line i { font-style: normal; opacity: 0.45; }\n'
+ '.dp-trust-foot { color: #555; font-size: 12.5px; }\n'
+ 'body.dark .dp-trust-foot { color: #aaa; }\n'
+ '.dp-notes { display: grid; gap: 8px; margin-bottom: 18px; font-size: 14px; }\n'
+ '.dp-notes .k { font-size: 11px; letter-spacing: 0.1em; color: #777; font-weight: 600; }\n'
+ '.dp section { margin-top: 32px; }\n'
+ '.dp h2 { font-size: 19px; font-weight: 700; margin-bottom: 10px; }\n'
+ '.dp-desc, .dp-policy { font-size: 15px; line-height: 1.6; color: #333; }\n'
+ 'body.dark .dp-desc, body.dark .dp-policy { color: #ccc; }\n'
+ '.dp-policy a { color: inherit; }\n'
+ '.dc-grid { list-style: none; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 18px; margin-top: 14px; }\n'
+ '@media (max-width: 900px) { .dc-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; } }\n'
+ '.dc-card { display: flex; flex-direction: column; height: 100%; border: 1px solid #eee; border-radius: 12px; overflow: hidden; text-decoration: none; color: inherit; background: #fff; }\n'
+ 'body.dark .dc-card { background: #18181a; border-color: #26262a; }\n'
+ '.dc-photo { aspect-ratio: 1 / 1; background: #f5f5f7; display: flex; align-items: center; justify-content: center; padding: 12px; position: relative; overflow: hidden; }\n'
+ 'body.dark .dc-photo { background: #1c1c1e; }\n'
+ '.dc-photo img { position: absolute; top: 12px; left: 12px; display: block; width: calc(100% - 24px); height: calc(100% - 24px); max-width: 100%; max-height: 100%; object-fit: contain; object-position: center; }\n'
+ '.dc-info { padding: 10px 12px 12px; }\n'
+ '.dc-brand { font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #666; }\n'
+ 'body.dark .dc-brand { color: #aaa; }\n'
+ '.dc-name { font-size: 14px; font-weight: 600; margin: 2px 0 4px; line-height: 1.3; }\n'
+ '.dc-meta { font-size: 12px; color: #666; margin-bottom: 4px; }\n'
+ 'body.dark .dc-meta { color: #999; }\n'
+ '.dc-price { font-size: 14px; font-weight: 700; display: flex; gap: 6px; align-items: baseline; }\n'
+ '.dc-price .sale { color: #c00; }\n'
+ '.dc-price .retail { font-size: 12px; font-weight: 400; color: #888; text-decoration: line-through; }\n'
+ '.legal-footer { max-width: 1040px; margin: 20px auto 0; padding: 24px 40px 44px; border-top: 1px solid #eee; font-size: 13px; color: #666; text-align: center; }\n'
+ 'body.dark .legal-footer { border-color: #222; color: #999; }\n'
+ '.legal-footer nav { margin: 8px 0; display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; }\n'
+ '.legal-footer a { color: inherit; }\n'
+ (IS_PREVIEW ? '#pv-banner { position: fixed; left: 0; right: 0; bottom: 0; z-index: 9999; background: #111; color: #fff; text-align: center; padding: 8px 12px; font-size: 12px; letter-spacing: 0.06em; }\nbody { padding-bottom: 40px; }\n' : '');
}

const THEME_JS = '<script>(function(){try{if(localStorage.getItem("theme")==="dark")document.body.classList.add("dark");}catch(e){}window.ambretteToggleTheme=function(){document.body.classList.toggle("dark");try{localStorage.setItem("theme",document.body.classList.contains("dark")?"dark":"light");}catch(e){}};try{var b=JSON.parse(localStorage.getItem("fc-bag-10ml")||"[]");var n=Array.isArray(b)?b.reduce(function(s,x){return s+(parseInt(x&&x.qty,10)||0);},0):0;var el=document.getElementById("bag-badge");if(el&&n>0){el.textContent=n>99?"99+":String(n);el.hidden=false;}}catch(e){}})();</script>\n';

function headCommon(root, title, desc, url, ogImg, forceNoIndex, ogTitle) {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n'
    + '<meta charset="UTF-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">\n'
    + '<title>' + esc(title) + '</title>\n'
    + '<meta name="description" content="' + esc(desc) + '">\n'
    + '<link rel="canonical" href="' + esc(url) + '">\n'
    + ((IS_PREVIEW || forceNoIndex) ? '<meta name="robots" content="noindex, follow">\n' : '')
    + '<meta property="og:type" content="product">\n'
    + '<meta property="og:site_name" content="Ambrette">\n'
    + '<meta property="og:title" content="' + esc(ogTitle || title) + '">\n'
    + '<meta property="og:description" content="' + esc(desc) + '">\n'
    + '<meta property="og:url" content="' + esc(url) + '">\n'
    + (ogImg ? '<meta property="og:image" content="' + esc(ogImg) + '">\n'
      + '<meta property="og:image:width" content="1200">\n'
      + '<meta property="og:image:height" content="630">\n' : '')
    + '<meta name="twitter:card" content="summary_large_image">\n'
    + '<meta name="twitter:title" content="' + esc(ogTitle || title) + '">\n'
    + '<meta name="twitter:description" content="' + esc(desc) + '">\n'
    + (ogImg ? '<meta name="twitter:image" content="' + esc(ogImg) + '">\n' : '')
    + iconLinks(root) + '\n'
    + '<style>\n' + baseCss(root) + '</style>\n'
    + require('./feed-discovery').feedLinks(IS_PREVIEW) + require('./x-pixel.js') + '</head>\n<body>\n';
}

function footerMarkup(root) {
  return '<footer class="legal-footer">'
    + '<p>Independent fragrance reseller. All full-size bottles are brand-new, unused, and authentic. Not affiliated with or endorsed by any brand.</p>'
    + '<nav aria-label="Links">'
    + '<a href="' + root + 'bottles/">All Full Bottles</a><span aria-hidden="true">·</span>'
    + '<a href="' + root + 'decants/">All 10ml Decants</a><span aria-hidden="true">·</span>'
    + '<a href="' + root + 'terms/">Terms</a><span aria-hidden="true">·</span>'
    + '<a href="' + root + 'privacy/">Privacy</a>'
    + '</nav>'
    + '<p>Help with an order: <a href="mailto:support@ambrette.store">support@ambrette.store</a></p>'
    + '</footer>\n';
}

function priceHtml(item) {
  const sale = Number(item.sale || 0);
  const retail = Number(item.retail || 0);
  if (retail > sale && sale > 0) {
    return '<span class="sale">$' + money(sale) + '</span><span class="retail-label">Retail</span><span class="retail">$' + money(retail) + '</span>';
  }
  return '<span class="sale">$' + money(sale || retail) + '</span>';
}

function bottleCondition(item, short) {
  let cond;
  if (bottleType(item) === 'Retail') {
    cond = 'Brand-new, unused authentic retail bottle.';
  } else if (short) {
    cond = 'Authentic, brand-new, unused tester; same fragrance as retail. Ships in a plain tester box or unboxed.';
  } else {
    cond = "Authentic, brand-new, unused manufacturer tester. Contains the same fragrance as the brand's standard retail bottles. Ships in a plain tester box or unboxed.";
  }
  if (isNoCap(item)) cond += short ? ' No Cap.' : ' No Cap: ships without a decorative cap.';
  return cond;
}

function bottleDescription(item) {
  const core = bottleTitleCore(item);
  const cond = bottleCondition(item);
  const notes = notesList(item);
  const noteStr = notes.length ? ' Notes: ' + notes.map((x) => x[0].toLowerCase() + ' ' + x[1]).join('; ') + '.' : '';
  return core + '. ' + cond + noteStr + ' 14-day returns if unopened with our inner tamper-evident seal intact.';
}

function bottleFeedDescription(item) {
  const notes = notesList(item);
  const noteStr = notes.length ? ' Notes: ' + notes.map((x) => x[0].toLowerCase() + ' ' + x[1]).join('; ') + '.' : '';
  return bottleTitleCore(item) + '. ' + bottleCondition(item, true) + noteStr;
}

function cardGrid(entries, root) {
  const base = root + 'bottles/';
  return '<ul class="dc-grid">' + entries.map((x) => {
    const item = x.item;
    const im = imageFor(item);
    const imgSrc = im.rel ? (root + im.rel.split('/').map(encodeURIComponent).join('/')) : im.abs;
    const image = imgSrc
      ? '<img src="' + esc(imgSrc) + '" alt="' + esc(bottleTitleCore(item)) + '" width="600" height="600" loading="lazy" decoding="async">'
      : '';
    const meta = [shortConc(item.concentration), item.size, bottleType(item)].filter(Boolean).join(' · ');
    return '<li><a class="dc-card" href="' + esc(base + x.slug + '/') + '">'
      + '<div class="dc-photo">' + image + '</div>'
      + '<div class="dc-info"><div class="dc-brand">' + esc(item.brand) + '</div>'
      + '<div class="dc-name">' + esc(item.name) + '</div>'
      + '<div class="dc-meta">' + esc(meta) + '</div>'
      + '<div class="dc-price">' + priceHtml(item) + '</div></div>'
      + '</a></li>';
  }).join('') + '</ul>';
}

// Link-preview title, e.g. "Creed Aventus EDP 3.3oz · Full Bottle".
function bottleOgTitle(item) {
  const brand = String(item.brand || '').trim();
  const name = String(item.name || '').trim();
  const sc = shortConc(item.concentration);
  const size = String(item.size || '').trim();
  const parts = [brand, name];
  if (sc && !name.toLowerCase().includes(sc.toLowerCase())) parts.push(sc);
  if (size) parts.push(size);
  return parts.join(' ') + ' · Full Bottle';
}

function pageFor(item, slug, allAvailable) {
  const root = '../../';
  const isSold = !(item.qty > 0);
  const brand = String(item.brand).trim();
  const core = bottleTitleCore(item);
  const tp = bottleType(item);
  const url = SITE + '/bottles/' + slug + '/';
  const img = imageFor(item);
  const imgSrc = img.rel ? (root + img.rel.split('/').map(encodeURIComponent).join('/')) : img.abs;
  const title = core + ' | Ambrette';
  const notes = notesList(item);
  const price = Number(item.sale || item.retail || 0);
  const desc = (core + ' — $' + money(price) + '. ' + (tp === 'Retail' ? 'Brand-new authentic retail bottle.' : 'Brand-new, unused authentic tester.') + ' Free US shipping on $49+. 14-day unopened returns.').slice(0, 165);

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: core,
    image: img.abs ? [img.abs] : undefined,
    description: bottleDescription(item),
    sku: 'fb-' + slug,
    brand: { '@type': 'Brand', name: brand },
    size: String(item.size || '').trim() || undefined,
    offers: {
      '@type': 'Offer',
      url: url,
      priceCurrency: 'USD',
      price: price.toFixed(2),
      availability: isSold ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@type': 'Organization', name: 'Ambrette' },
      shippingDetails: {
        '@type': 'OfferShippingDetails',
        shippingRate: { '@type': 'MonetaryAmount', value: price >= 49 ? '0.00' : '5.00', currency: 'USD' },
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
        returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
        merchantReturnDays: 14,
        returnMethod: 'https://schema.org/ReturnByMail',
        returnFees: 'https://schema.org/ReturnShippingFees',
        merchantReturnLink: SITE + '/terms/'
      }
    }
  };


  const ldDisclosures = [];
  if (tp === 'Tester') ldDisclosures.push('Authentic tester: 100% original, brand new, plain or no box.');
  if (isNoCap(item)) ldDisclosures.push('No Cap.');
  else if (tp === 'Tester') ldDisclosures.push("Some testers come without a decorative cap; the item details will show No Cap when that's the case.");
  ld.description = [ld.description, ...ldDisclosures].join(' ');
  ld.additionalProperty = [
    { '@type': 'PropertyValue', name: 'Concentration', value: String(item.concentration || '').trim() },
    { '@type': 'PropertyValue', name: 'Gender', value: genderText(item.gender) },
    { '@type': 'PropertyValue', name: 'Bottle type', value: tp },
    { '@type': 'PropertyValue', name: 'No Cap', value: isNoCap(item) ? 'Yes' : 'No' }
  ];

  const others = allAvailable.filter((x) => x.slug !== slug && x.item.brand === brand);
  const more = others.concat(allAvailable.filter((x) => x.slug !== slug && x.item.brand !== brand)).slice(0, 8);
  const kind = [genderText(item.gender), item.concentration, item.size, tp === 'Retail' ? 'Retail Bottle' : 'New Tester'].filter(Boolean).join(' · ');
  const shopItem = root + '?tab=full&bottle=' + encodeURIComponent(slug);

  const trustFoot = 'Not affiliated with or endorsed by any brand.';

  const body = headerMarkup(root) + '\n'
    + '<main class="dp">\n'
    + '<a class="dp-back" href="' + root + '?tab=full">‹ Back to Full Bottles</a>\n'
    + '<div class="dp-grid">\n'
    + '<div class="dp-photo">' + (imgSrc ? '<img src="' + esc(imgSrc) + '" alt="' + esc(core) + '" width="1500" height="1500" decoding="async">' : '') + '</div>\n'
    + '<div class="dp-info">\n'
    + '<div class="dp-brand">' + esc(brand) + '</div>\n'
    + '<h1>' + esc(core) + '</h1>\n'
    + '<div class="dp-kind">' + esc(kind) + '</div>\n'
    + (isSold ? '<div class="dp-sold-badge">Sold — No Longer Available</div>\n' : '')
    + '<div class="dp-price">' + priceHtml(item) + '</div>\n'
    + '<p class="dp-tester-note">' + esc(bottleCondition(item)) + '</p>\n'
    + (!isSold
      ? '<a class="dp-add" id="dp-add" href="' + esc(shopItem + '&add=1') + '" rel="nofollow">Add to Bag — $' + money(price) + '</a>\n'
      : '<a class="dp-add" href="' + root + 'bottles/">Browse Available Full Bottles</a>\n')
    + (!isSold ? '<a class="dp-shop" href="' + esc(shopItem) + '">View in the shop</a>\n' : '')
    + '<div class="dp-trust"><div class="dp-trust-line"><span>100% Authentic</span><i aria-hidden="true">·</i><span>Brand-New Unused</span><i aria-hidden="true">·</i><span>' + esc(tp === 'Retail' ? 'Retail' : 'New Tester') + '</span></div>'
    + '<div class="dp-trust-foot">' + esc(trustFoot) + '</div></div>\n'
    + (notes.length ? '<dl class="dp-notes">' + notes.map((x) => '<div><dt class="k">' + x[0].toUpperCase() + '</dt><dd>' + esc(x[1]) + '</dd></div>').join('') + '</dl>\n' : '')
    + '</div>\n</div>\n'
    + '<section>\n<h2>About this full-size bottle</h2>\n'
    + '<p class="dp-desc">' + esc(bottleDescription(item)) + '</p>\n'
    + '</section>\n'
    + '<section>\n<h2>Shipping &amp; returns</h2>\n'
    + '<p class="dp-policy">Free US Ground shipping on orders of $49 or more; orders under $49 pay $5.00 flat-rate US Ground shipping (contiguous US only). Orders with a full-size bottle totaling $150 or more after discounts require a signature on delivery at no extra charge. Unopened full-size bottles may be returned within 14 calendar days of delivery as long as the bottle is unused and our inner tamper-evident seal is intact. See our <a href="' + root + 'terms/">Terms</a>.</p>\n'
    + '</section>\n'
    + (more.length ? '<section class="dc-more" id="more-bottles"><h2>More full-size bottles</h2>' + cardGrid(more, root) + '</section>\n' : '')
    + '</main>\n'
    + footerMarkup(root)
    + (IS_PREVIEW ? bannerMarkup() + '\n' : '')
    + '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</script>\n'
    + THEME_JS
    + '<script src="../../reviews.js?v=1" defer></script>\n' // VERIFIED-BUYER REVIEWS (MB-94)
    + require('./web-analytics.js')
    + '</body>\n</html>\n';
  const card = CARD_KEYS.get(slug);
  return headCommon(root, title, desc, url, card ? ogCards.cardUrl(SITE, card) : (img.abs || SITE + '/images/og/ambrette-og-centered.jpg'), isSold, bottleOgTitle(item)) + body;
}

function indexPage(allAvailable) {
  const root = '../';
  const url = SITE + '/bottles/';
  const title = 'Full-Size Bottles | Ambrette';
  const desc = 'Shop brand-new, unused authentic full-size designer and niche fragrance bottles and testers. Free shipping on orders of $49 or more after discounts.';
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: allAvailable.map((x, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: SITE + '/bottles/' + x.slug + '/',
      name: bottleTitleCore(x.item)
    }))
  };
  const body = headerMarkup(root) + '\n'
    + '<main class="dp">\n'
    + '<a class="dp-back" href="' + root + '?tab=full">‹ Back to the shop</a>\n'
    + '<h1>All Full-Size Bottles</h1>\n'
    + '<div style="margin-top:18px">' + cardGrid(allAvailable, root) + '</div>\n'
    + '</main>\n'
    + footerMarkup(root)
    + (IS_PREVIEW ? bannerMarkup() + '\n' : '')
    + '<script type="application/ld+json">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</script>\n'
    + THEME_JS
    + require('./web-analytics.js')
    + '</body>\n</html>\n';
  return headCommon(root, title, desc, url, SITE + '/images/og/ambrette-og-centered.jpg', false) + body;
}

function decantSlugOf(item) {
  const c = String(item.concentration || '').trim() || (/\bextrait$/i.test(String(item.name || '').trim()) ? 'Extrait de Parfum' : '');
  const name = String(item.name || '').trim();
  let pname = name;
  if (c) {
    const nl = name.toLowerCase(), cl = c.toLowerCase();
    if (!nl.includes(cl)) {
      const lastWord = nl.split(/\s+/).pop();
      pname = (lastWord && cl.split(/\s+/)[0] === lastWord) ? name + c.slice(lastWord.length) : name + ' ' + c;
    }
  }
  return slugify(pname) + '-10ml';
}

function promoState() {
  const ends = (html.match(/var ends = Date\.parse\("([^"]+)"\)/) || [])[1];
  const pct = Number((html.match(/percent:\s*(\d+)/) || [])[1] || 15);
  const active = ends ? Date.now() < Date.parse(ends) : false;
  return { active: active && pct > 0 && pct < 100, percent: pct };
}

// Google Merchant Center limits item ids to 50 characters.
// Existing ids within the limit stay exactly as they are.
function googleMerchantId(id) {
  if (id.length <= 50) return id;
  const hash = require('crypto').createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 8);
  return id.slice(0, 41) + '-' + hash;
}

function buildMerchantFeed(availableBottles, decantEntries) {
  const promo = promoState();
  const itemsXml = [];

  for (const x of availableBottles) {
    const it = x.item;
    const price = Number(it.sale || it.retail || 0);
    const img = imageFor(it);
    if (!img.abs || !(price > 0)) continue;
    const shipping = price >= 49 ? '0.00 USD' : '5.00 USD';
    itemsXml.push([
      '    <item>',
      '      <g:id>' + xmlEsc(googleMerchantId('fb-' + x.slug)) + '</g:id>',
      '      <g:title>' + xmlEsc(bottleTitleCore(it)) + '</g:title>',
      '      <g:description>' + xmlEsc((() => {
        const extra = [];
        if (bottleType(it) === 'Tester') extra.push('Authentic tester: 100% original, brand new, plain or no box.');
        if (isNoCap(it)) extra.push('No Cap.');
        else if (bottleType(it) === 'Tester') extra.push("Some testers come without a decorative cap; the item details will show No Cap when that's the case.");
        return [bottleFeedDescription(it), ...extra].join(' ');
      })()) + '</g:description>',
      '      <g:link>' + xmlEsc(SITE + '/bottles/' + x.slug + '/') + '</g:link>',
      '      <g:image_link>' + xmlEsc(img.abs) + '</g:image_link>',
      '      <g:availability>in_stock</g:availability>',
      '      <g:price>' + price.toFixed(2) + ' USD</g:price>',
      '      <g:brand>' + xmlEsc(it.brand) + '</g:brand>',
      '      <g:condition>new</g:condition>',
'      <g:google_product_category>Health &amp; Beauty &gt; Personal Care &gt; Cosmetics &gt; Perfume &amp; Cologne</g:google_product_category>',
      '      <g:shipping><g:country>US</g:country><g:service>USPS Ground Advantage</g:service><g:price>' + shipping + '</g:price></g:shipping>',
      '    </item>'
    ].join('\n'));
  }

  for (const d of decantEntries) {
    const it = d.item;
    if (it.uponRequest) continue;
    const basePrice = Number(it.travelPrice || it.sale || 0);
    if (!(basePrice > 0)) continue;
    const sell = promo.active ? (Math.round(Math.round(basePrice * 100) * (100 - promo.percent) / 100) / 100) : basePrice;
    const img = imageFor(it);
    if (!img.abs) continue;
    const shipping = sell >= 49 ? '0.00 USD' : '5.00 USD';
    itemsXml.push([
      '    <item>',
      '      <g:id>' + xmlEsc(googleMerchantId('d10-' + d.slug)) + '</g:id>',
      '      <g:return_policy_label>decant-final-sale</g:return_policy_label>',
      '      <g:title>' + xmlEsc(it.brand + ' ' + it.name + ' 10ml Decant') + '</g:title>',
      '      <g:description>' + xmlEsc(it.brand + ' ' + it.name + ' 10ml decant: independently hand-decanted from an authentic manufacturer bottle into a 10ml glass spray. ' + "Original bottle not included. Because each decant is freshly filled, decants are final sale except for items that arrive damaged, leaking, missing or incorrect.") + '</g:description>',
      '      <g:link>' + xmlEsc(SITE + '/decants/' + d.slug + '/') + '</g:link>',
      '      <g:image_link>' + xmlEsc(img.abs) + '</g:image_link>',
      '      <g:availability>in_stock</g:availability>',
      '      <g:price>' + sell.toFixed(2) + ' USD</g:price>',
      '      <g:brand>' + xmlEsc(it.brand) + '</g:brand>',
      '      <g:condition>new</g:condition>',
'      <g:google_product_category>Health &amp; Beauty &gt; Personal Care &gt; Cosmetics &gt; Perfume &amp; Cologne</g:google_product_category>',
      '      <g:shipping><g:country>US</g:country><g:service>USPS Ground Advantage</g:service><g:price>' + shipping + '</g:price></g:shipping>',
      '    </item>'
    ].join('\n'));
  }

  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n'
    + '  <channel>\n'
    + '    <title>Ambrette Store</title>\n'
    + '    <link>' + SITE + '/</link>\n'
    + '    <description>Authentic 10ml fragrance decants and brand-new full-size bottles.</description>\n'
    + itemsXml.join('\n') + '\n'
    + '  </channel>\n'
    + '</rss>\n';
}

function writeIfChanged(file, content) {
  let prev = null;
  try { prev = fs.readFileSync(file, 'utf8'); } catch (e) {}
  if (prev === content) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return true;
}

async function fetchSheetJson(url) {
  const raw = await fetchText(url);
  const match = raw.match(/setResponse\(([\s\S]*)\);\s*$/);
  if (!match) throw new Error('Could not parse sheet response');
  const data = JSON.parse(match[1]);
  if (!data || data.status !== 'ok' || !data.table) throw new Error('Bad sheet response');
  return data.table;
}

async function main() {
  const [bottleTable, decantTable] = await Promise.all([
    fetchSheetJson(BOTTLE_SHEET_URL),
    fetchSheetJson(DECANT_SHEET_URL),
  ]);

  // parseInventory already drops Hidden = Yes.
  const allInv = parseInventory(bottleTable);
  // Special Request bottles NEVER get pages!
  const nonSpecial = allInv.filter((it) => !it.uponRequest && Number(it.sale) > 0);
  const available = [];
  const sold = [];
  const seen = new Set();
  for (const item of nonSpecial) {
    const s = bottleSlug(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    if (item.qty > 0) available.push({ item, slug: s });
    else sold.push({ item, slug: s });
  }
  if (!available.length) throw new Error('No available full-size bottles; refusing to wipe bottle pages');

  // Link-preview cards: one 1200x630 image per bottle page (available + sold pages that exist).
  // Hidden and Special Request bottles are not in these lists, so they never get a card.
  CARD_KEYS = new Map();
  const cardEntries = [];
  for (const x of available.concat(sold)) {
    const im = imageFor(x.item);
    let buf = null;
    try { buf = await ogCards.loadImage(im.rel, im.abs); } catch (e) { console.warn('Card image unavailable for ' + x.slug + ': ' + e.message); }
    if (!buf) continue;
    const key = 'bottles/' + x.slug;
    CARD_KEYS.set(x.slug, key);
    cardEntries.push({ key, input: buf });
  }
  const cardStats = await ogCards.syncCards(cardEntries);
  console.log('Link cards: ' + cardEntries.length + ' bottles (' + cardStats.made + ' made, ' + cardStats.reused + ' reused, ' + cardStats.removed + ' removed)');

  fs.mkdirSync(OUT_DIR, { recursive: true });
  let changed = 0;
  for (const x of available) {
    if (writeIfChanged(path.join(OUT_DIR, x.slug, 'index.html'), pageFor(x.item, x.slug, available))) changed++;
  }
  for (const x of sold) {
    if (writeIfChanged(path.join(OUT_DIR, x.slug, 'index.html'), pageFor(x.item, x.slug, available))) changed++;
  }
  if (writeIfChanged(path.join(OUT_DIR, 'index.html'), indexPage(available))) changed++;

  // Remove stale dirs (e.g., hidden or special-request bottles)
  let removed = 0;
  for (const name of fs.readdirSync(OUT_DIR)) {
    if (name === 'index.html' || seen.has(name)) continue;
    fs.rmSync(path.join(OUT_DIR, name), { recursive: true, force: true });
    removed++;
  }

  // Gather decant slugs for combined sitemap + merchant feed
  const decantItems = parseTravelTable(decantTable);
  const decantEntries = [];
  const dSeen = new Set();
  for (const item of decantItems) {
    let s = decantSlugOf(item);
    if (dSeen.has(s)) s = slugify(item.brand) + '-' + s;
    if (dSeen.has(s)) continue;
    dSeen.add(s);
    decantEntries.push({ item, slug: s });
  }

  // Write Google Merchant feed
  fs.mkdirSync(FEEDS_DIR, { recursive: true });
  const feedXml = buildMerchantFeed(available, decantEntries);
  writeIfChanged(path.join(FEEDS_DIR, 'google-merchant.xml'), feedXml);

  // Write combined sitemap (excludes sold/hidden/special bottles!)
  const urls = [
    SITE + '/',
    SITE + '/terms/',
    SITE + '/privacy/',
    SITE + '/decants/',
    ...decantEntries.map((x) => SITE + '/decants/' + x.slug + '/'),
    SITE + '/bottles/',
    ...available.map((x) => SITE + '/bottles/' + x.slug + '/'),
  ];
  const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + urls.map((u) => '  <url><loc>' + esc(u) + '</loc></url>').join('\n') + '\n</urlset>\n';
  writeIfChanged(path.join(ROOT, 'sitemap.xml'), require('./feed-discovery').feedSitemap(IS_PREVIEW, sitemap));

  console.log('Wrote ' + available.length + ' available + ' + sold.length + ' sold (OutOfStock noindex) bottle pages (' + changed + ' changed), removed ' + removed + ' stale; feed items=' + (available.length + decantEntries.filter((d) => !d.item.uponRequest).length) + '; sitemap urls=' + urls.length + '; preview=' + IS_PREVIEW);
}

main().catch((err) => { console.error(err); process.exit(1); });
