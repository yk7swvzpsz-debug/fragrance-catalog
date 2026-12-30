#!/usr/bin/env node
// Link-preview cards (1200x630) for product pages.
// Each card: the product photo (transparent PNG) centered on the same near-black (#111111)
// as the homepage logo card, with a small gold "Ambrette" wordmark at the bottom.
// The photo is kept inside the centered 630x630 square, so a square crop (iMessage can
// crop toward a square) still shows the whole product, centered.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..');
const CARD_ROOT = path.join(ROOT, 'images', 'og', 'cards');
const WORDMARK = path.join(CARD_ROOT, 'ambrette-wordmark.png');
const MANIFEST = path.join(CARD_ROOT, 'manifest.json');
const W = 1200;
const H = 630;
const BG = { r: 17, g: 17, b: 17 };
const MAX_W = 560; // inside the centered 630px square, with margin
const MAX_H = 470; // leaves room for the wordmark
const DY = -16;    // lift the product slightly so it sits optically centered above the wordmark
const WM_BOTTOM = 24;
const VERSION = 'v1';

function fetchBuffer(url, redirects) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http:') ? http : https;
    lib.get(url, { headers: { 'User-Agent': 'ambrette-link-cards' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects > 5) { reject(new Error('Too many redirects for ' + url)); return; }
        fetchBuffer(new URL(res.headers.location, url).toString(), redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('Image download failed ' + res.statusCode + ' for ' + url)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

// Local file under the site root for a self-hosted image URL, or null.
function localFileFor(url) {
  const raw = String(url || '').trim();
  if (!raw) return null;
  let rel = '';
  try {
    const u = new URL(raw);
    const i = u.pathname.indexOf('/images/');
    if (i >= 0) rel = decodeURIComponent(u.pathname.slice(i + 1));
  } catch (e) {
    rel = raw.replace(/^\.?\//, '').split('?')[0];
  }
  if (!rel || !rel.startsWith('images/')) return null;
  const file = path.join(ROOT, rel);
  return fs.existsSync(file) ? file : null;
}

// Image bytes for a product: the local file when present, otherwise downloaded from its https URL.
async function loadImage(localRel, absUrl) {
  if (localRel && fs.existsSync(path.join(ROOT, localRel))) return fs.readFileSync(path.join(ROOT, localRel));
  const local = localFileFor(absUrl);
  if (local) return fs.readFileSync(local);
  if (/^https?:\/\//.test(String(absUrl || ''))) return fetchBuffer(String(absUrl), 0);
  return null;
}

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

function readManifest() {
  try { return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')); } catch (e) { return {}; }
}

async function renderCard(input, dest) {
  const trimmed = await sharp(input, { failOn: 'none' })
    .rotate()
    .ensureAlpha()
    .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 8 })
    .png()
    .toBuffer({ resolveWithObject: true });
  const tw = trimmed.info.width;
  const th = trimmed.info.height;
  const scale = Math.min(MAX_W / tw, MAX_H / th);
  const w = Math.max(1, Math.round(tw * scale));
  const h = Math.max(1, Math.round(th * scale));
  const photo = await sharp(trimmed.data).resize(w, h, { kernel: 'lanczos3' }).png().toBuffer();
  const layers = [{ input: photo, left: Math.round((W - w) / 2), top: Math.round((H - h) / 2) + DY }];
  if (fs.existsSync(WORDMARK)) {
    const wm = await sharp(WORDMARK).toBuffer();
    const m = await sharp(wm).metadata();
    layers.push({ input: wm, left: Math.round((W - m.width) / 2), top: H - m.height - WM_BOTTOM });
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.tmp.jpg';
  await sharp({ create: { width: W, height: H, channels: 3, background: BG } })
    .composite(layers)
    .jpeg({ quality: 88, mozjpeg: true })
    .toFile(tmp);
  fs.renameSync(tmp, dest);
}

// entries: [{ key: 'decants/<slug>', input: Buffer }]
// Writes images/og/cards/<key>.jpg for each entry, reuses unchanged cards, and removes
// cards in the same folders that are no longer listed (hidden/sold/removed items).
async function syncCards(entries) {
  const manifest = readManifest();
  const next = {};
  const keep = new Set();
  const folders = new Set();
  let made = 0;
  let reused = 0;
  for (const e of entries) {
    const rel = e.key + '.jpg';
    const dest = path.join(CARD_ROOT, rel);
    folders.add(path.dirname(rel));
    keep.add(rel);
    const hash = VERSION + ':' + crypto.createHash('sha1').update(e.input).digest('hex');
    next[rel] = hash;
    if (manifest[rel] === hash && fs.existsSync(dest)) { reused++; continue; }
    await renderCard(e.input, dest);
    made++;
  }
  let removed = 0;
  for (const folder of folders) {
    const dir = path.join(CARD_ROOT, folder);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const rel = folder + '/' + name;
      if (!name.endsWith('.jpg') || keep.has(rel)) continue;
      fs.unlinkSync(path.join(dir, name));
      delete manifest[rel];
      removed++;
    }
  }
  const merged = Object.assign({}, manifest, next);
  for (const k of Object.keys(merged)) if (!fs.existsSync(path.join(CARD_ROOT, k))) delete merged[k];
  fs.mkdirSync(CARD_ROOT, { recursive: true });
  fs.writeFileSync(MANIFEST, JSON.stringify(merged, null, 2) + '\n');
  return { made, reused, removed };
}

function cardUrl(site, key) {
  return site + '/images/og/cards/' + key.split('/').map(encodeURIComponent).join('/') + '.jpg';
}

module.exports = { syncCards, renderCard, cardUrl, loadImage, shortConc, CARD_ROOT };
