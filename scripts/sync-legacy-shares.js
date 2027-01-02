#!/usr/bin/env node
// Runs after the decant and bottle builders. Keeps /p/ links working and gives them
// the same preview metadata as the item's dedicated page, without requiring crawlers to redirect.
const fs = require('fs');
const path = require('path');
const https = require('https');
const ROOT = path.join(__dirname, '..');
const SITE = 'https://ambrette.store';
const SHEET_ID = '1qbzipee61G8YtRI9JAKAmtv7PNl7CtKWYD_xeKu_-cc';
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function takeFunction(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error('Could not find ' + startMarker);
  return new Function(html.slice(start, end) + '\nreturn ' + startMarker.replace(/\(.*$/, '').replace(/^function /, '') + ';')();
}
const parseInventory = takeFunction('function parseInventory(table) {', '\nfunction loadInventory(');
const parseTravelTable = takeFunction('function parseTravelTable(table) {', '\nlet travelLoaded = false;');
const itemSlug = takeFunction('function itemSlug(item) {', '\nfunction showShareToast');
const shareProductPath = takeFunction('function shareProductPath(item, travelList) {', '\nfunction shareItem()');

function fetchSheet(name) {
  const url = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/gviz/tq?tqx=out:json&sheet=' + encodeURIComponent(name) + '&t=' + Date.now();
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('Sheet request failed: ' + res.statusCode)); return; }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const m = data.match(/setResponse\(([\s\S]*)\);\s*$/);
          const json = m && JSON.parse(m[1]);
          if (!json || json.status !== 'ok' || !json.table) throw new Error('Bad sheet response');
          resolve(json.table);
        } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}
function esc(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function meta(source, key) {
  const tags = source.match(/<meta\s+[^>]*>/g) || [];
  for (const tag of tags) {
    if (tag.includes('property="' + key + '"') || tag.includes('name="' + key + '"')) {
      const m = tag.match(/\scontent="([^"]*)"/);
      if (m) return m[1];
    }
  }
  return '';
}

async function main() {
  const [bottleTable, decantTable] = await Promise.all([fetchSheet('Inventory'), fetchSheet('10ml Travel')]);
  const bottles = parseInventory(bottleTable);
  const decants = parseTravelTable(decantTable);
  const out = path.join(ROOT, 'p');
  fs.mkdirSync(out, { recursive: true });
  const entries = new Map();

  // Existing /p/ links were generated for full bottles, so a bottle keeps its legacy URL
  // if a decant has the same legacy slug. Every decant also gets an unambiguous alias.
  for (const item of bottles) {
    const slug = itemSlug(item);
    if (slug && !entries.has(slug)) entries.set(slug, item);
  }
  const decantAliases = [];
  for (const item of decants) {
    const slug = itemSlug(item);
    if (!slug) continue;
    if (!entries.has(slug)) entries.set(slug, item);
    decantAliases.push([slug + '-10ml-decant', item]);
  }
  for (const [slug, item] of decantAliases) if (!entries.has(slug)) entries.set(slug, item);

  let count = 0;
  for (const [slug, item] of entries) {
    const target = shareProductPath(item, decants);
    if (!target.startsWith('decants/') && !target.startsWith('bottles/')) continue;
    const targetFile = path.join(ROOT, target, 'index.html');
    if (!fs.existsSync(targetFile)) throw new Error('Missing product page for legacy share link: ' + target);
    const source = fs.readFileSync(targetFile, 'utf8');
    const title = meta(source, 'og:title');
    const description = meta(source, 'og:description');
    const image = meta(source, 'og:image');
    const twitterImage = meta(source, 'twitter:image');
    if (!title || !image || !twitterImage) throw new Error('Missing preview metadata: ' + target);
    const back = '../' + target;
    const page = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n'
      + '<title>' + title + ' | Ambrette</title>\n'
      + (html.includes('id="pv-banner"') ? '<meta name="robots" content="noindex,nofollow">\n' : '')
      + '<link rel="canonical" href="' + esc(SITE + '/' + target) + '">\n'
      + '<meta property="og:site_name" content="Ambrette">\n'
      + '<meta property="og:title" content="' + title + '">\n'
      + '<meta property="og:description" content="' + description + '">\n'
      + '<meta property="og:image" content="' + image + '">\n'
      + '<meta property="og:image:width" content="1200">\n'
      + '<meta property="og:image:height" content="630">\n'
      + '<meta property="og:url" content="' + esc(SITE + '/' + target) + '">\n'
      + '<meta name="twitter:card" content="summary_large_image">\n'
      + '<meta name="twitter:title" content="' + title + '">\n'
      + '<meta name="twitter:image" content="' + twitterImage + '">\n'
      + '<meta http-equiv="refresh" content="0;url=' + esc(back) + '">\n'
      + '<script>try{var nt=new URLSearchParams(location.search).get(\'notrack\');if(nt===\'1\')localStorage.setItem(\'ambrette_notrack\',\'1\');else if(nt===\'0\')localStorage.removeItem(\'ambrette_notrack\');}catch(e){}location.replace(' + JSON.stringify(back) + ');<\/script>\n'
      + require('./x-pixel.js') + '</head>\n<body>\n<p><a href="' + esc(back) + '">' + title + '</a></p>\n'
      + require('./web-analytics.js')
      + '</body>\n</html>\n';
    fs.writeFileSync(path.join(out, slug + '.html'), page);
    count++;
  }
  console.log('Synced ' + count + ' legacy share pages to dedicated product previews');
}
main().catch(err => { console.error(err); process.exit(1); });
