// Discovery links for the dynamically generated public product feed.
const PREVIEW_FEED = 'https://ambrette-checkout-preview.5csw8mhymb.workers.dev';
const LIVE_FEED = 'https://ambrette-checkout.5csw8mhymb.workers.dev';
function feedBase(preview) { return preview ? PREVIEW_FEED : LIVE_FEED; }
function feedLinks(preview) {
  const base = feedBase(preview);
  return '<link rel="alternate" type="application/json" title="Ambrette product feed (JSON)" href="' + base + '/products.json">\n'
    + '<link rel="alternate" type="application/rss+xml" title="Ambrette product feed (XML)" href="' + base + '/feed.xml">\n';
}
function feedRobots(preview, existing) {
  const base = feedBase(preview);
  const marker = '# Ambrette product feeds';
  const clean = String(existing || '').split(marker)[0].trimEnd();
  return clean + '\n\n' + marker + '\n'
    + '# JSON: ' + base + '/products.json\n'
    + '# XML: ' + base + '/feed.xml\n'
 + (preview ? '' : '# Store directory: https://ambrette.store/llms.txt\n')
}

function feedSitemap(preview, xml) {
  const base = feedBase(preview);
  const site = preview ? 'https://yk7swvzpsz-debug.github.io/fc-preview-061d66' : 'https://ambrette.store';
  const marker = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
  return xml.replace(marker, marker + '\n<!-- Ambrette product feeds: JSON ' + base + '/products.json ; XML ' + base + '/feed.xml ; directory ' + site + '/llms.txt -->\n  <url><loc>' + site + '/llms.txt</loc></url>');
}
module.exports = { feedBase, feedLinks, feedRobots, feedSitemap };
