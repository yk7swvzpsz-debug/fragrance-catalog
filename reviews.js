/* BEGIN VERIFIED-BUYER REVIEWS (MB-94) — approved reviews on bottle and decant pages.
   Fetches approved reviews from the checkout worker. Shows nothing when there are none.
   Shows only "Verified Buyer", stars, comment and date. Adds aggregateRating/review to the
   page's Product JSON-LD only when approved reviews exist. */
(function () {
  "use strict";
  var API = "https://ambrette-checkout.5csw8mhymb.workers.dev";
  var m = location.pathname.match(/\/(bottles|decants)\/([a-z0-9-]+)\/?$/);
  if (!m) return;
  var key = (m[1] === "bottles" ? "bottle:" : "decant:") + m[2];

  var css = ''
    + '.rv-sec{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display",system-ui,sans-serif}'
    + '.rv-sum{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 14px;font-size:15px;color:#1d1d1f}'
    + '.rv-avg{font-weight:600;font-size:17px}'
    + '.rv-count{color:#6e6e73;font-size:14px}'
    + '.rv-stars{position:relative;display:inline-block;font-size:16px;line-height:1;letter-spacing:1px;color:#d2d2d7;white-space:nowrap}'
    + '.rv-stars .rv-fill{position:absolute;left:0;top:0;overflow:hidden;color:#1d1d1f;white-space:nowrap}'
    + '.rv-item{padding:14px 0;border-top:1px solid #e8e8ed}'
    + '.rv-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;font-size:13px;color:#6e6e73}'
    + '.rv-badge{font-weight:600;color:#1d1d1f}'
    + '.rv-comment{margin:8px 0 0;font-size:15px;line-height:1.55;color:#333;white-space:pre-line;overflow-wrap:anywhere}'
    + 'body.dark .rv-sum,body.dark .rv-badge{color:#f2f2f2}'
    + 'body.dark .rv-stars{color:#48484a}body.dark .rv-stars .rv-fill{color:#f2f2f2}'
    + 'body.dark .rv-item{border-top-color:#2e2e2e}body.dark .rv-comment{color:#ccc}';

  function stars(value) {
    var wrap = document.createElement("span");
    wrap.className = "rv-stars";
    wrap.setAttribute("role", "img");
    wrap.setAttribute("aria-label", value + " out of 5 stars");
    wrap.appendChild(document.createTextNode("\u2605\u2605\u2605\u2605\u2605"));
    var fill = document.createElement("span");
    fill.className = "rv-fill";
    fill.setAttribute("aria-hidden", "true");
    fill.style.width = Math.max(0, Math.min(100, (value / 5) * 100)) + "%";
    fill.textContent = "\u2605\u2605\u2605\u2605\u2605";
    wrap.appendChild(fill);
    return wrap;
  }
  function fmtDate(d) {
    var t = Date.parse(d + "T12:00:00Z");
    if (!isFinite(t)) return "";
    try { return new Date(t).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }); } catch (e) { return d; }
  }
  function addJsonLd(data) {
    // Only real, approved reviews; never added when there are none.
    if (!data.count || !data.reviews.length) return;
    var scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (var i = 0; i < scripts.length; i++) {
      try {
        var ld = JSON.parse(scripts[i].textContent);
        if (!ld || ld["@type"] !== "Product") continue;
        ld.aggregateRating = { "@type": "AggregateRating", ratingValue: String(data.average), reviewCount: data.count, bestRating: "5", worstRating: "1" };
        ld.review = data.reviews.map(function (r) {
          var o = { "@type": "Review", reviewRating: { "@type": "Rating", ratingValue: String(r.rating), bestRating: "5", worstRating: "1" }, author: { "@type": "Person", name: "Verified Buyer" } };
          if (r.date) o.datePublished = r.date;
          if (r.comment) o.reviewBody = r.comment;
          return o;
        });
        scripts[i].textContent = JSON.stringify(ld).replace(/</g, "\\u003c");
        return;
      } catch (e) {}
    }
  }
  function render(data) {
    if (!data || !data.ok || !data.count || !Array.isArray(data.reviews) || !data.reviews.length) return;
    var main = document.querySelector("main.dp");
    if (!main || document.getElementById("reviews")) return;
    var style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);

    var sec = document.createElement("section");
    sec.className = "rv-sec";
    sec.id = "reviews";
    var h = document.createElement("h2");
    h.textContent = "Reviews";
    sec.appendChild(h);
    var sum = document.createElement("div");
    sum.className = "rv-sum";
    var avg = document.createElement("span");
    avg.className = "rv-avg";
    avg.textContent = Number(data.average).toFixed(1);
    sum.appendChild(avg);
    sum.appendChild(stars(Number(data.average)));
    var cnt = document.createElement("span");
    cnt.className = "rv-count";
    cnt.textContent = data.count + (data.count === 1 ? " review" : " reviews");
    sum.appendChild(cnt);
    sec.appendChild(sum);
    data.reviews.forEach(function (r) {
      var it = document.createElement("div");
      it.className = "rv-item";
      it.appendChild(stars(Number(r.rating)));
      if (r.comment) {
        var p = document.createElement("p");
        p.className = "rv-comment";
        p.textContent = r.comment;
        it.appendChild(p);
      }
      var meta = document.createElement("div");
      meta.className = "rv-meta";
      var b = document.createElement("span");
      b.className = "rv-badge";
      b.textContent = "Verified Buyer";
      meta.appendChild(b);
      var d = fmtDate(r.date);
      if (d) { var ds = document.createElement("span"); ds.textContent = "\u00b7 " + d; meta.appendChild(ds); }
      it.appendChild(meta);
      sec.appendChild(it);
    });
    var more = main.querySelector("section.dc-more");
    if (more) main.insertBefore(sec, more); else main.appendChild(sec);
    addJsonLd(data);
  }
  fetch(API + "/reviews?product=" + encodeURIComponent(key), { mode: "cors" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(render)
    .catch(function () {});
})();
/* END VERIFIED-BUYER REVIEWS (MB-94) */
