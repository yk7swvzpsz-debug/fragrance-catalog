// X conversion pixel. The configuration lives in index.html.
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const begin = '<!-- BEGIN X (TWITTER) CONVERSION PIXEL -->';
const end = '<!-- END X (TWITTER) CONVERSION PIXEL -->';
const a = html.indexOf(begin);
const b = html.indexOf(end, a);
if (a < 0 || b < 0) throw new Error('X pixel configuration not found in index.html');
module.exports = html.slice(a, b + end.length) + '\n';
