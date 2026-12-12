import assert from "node:assert/strict";
import { articleUrl, MAX_HTML_CHARS, prepareArticleHtml, slugProblem, withWorkingHeroImage } from "../../site/lib/hq-articles.ts";

// A page shaped like the ones HQ builds: canonical address, links to other articles in the HQ
// preview form, signup forms whose endpoint is empty in the preview.
const page = (slug: string, over: { body?: string; script?: string; canonical?: string | null } = {}) => {
  const canonical = over.canonical === null ? "" : `<link rel="canonical" href="${over.canonical ?? articleUrl(slug)}">`;
  const script =
    over.script ??
    `<script>(function(){ var SIGNUP_ENDPOINT = '', sticky = document.getElementById('sticky'); function send(e,s){ if(!SIGNUP_ENDPOINT) return Promise.resolve(); } })();</script>`;
  const body =
    over.body ??
    `<form class="js-signup" data-source="article:${slug}"><input type="email"><button type="submit">Get this week's picks</button></form>`;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test article | Tampa Pulse</title>${canonical}</head><body>` +
    `<h1>Test article</h1><p>${"Real article text goes here. ".repeat(120)}</p>` +
    `<a href="/a/water-street-tampa">Water Street</a> <a href="/media/aimg/abc.jpg">photo</a> <a href="https://www.mytampapulse.com/guides">guides</a>` +
    `${body}${script}</body></html>\n`
  );
};

const ok = (slug: string, html: string) => {
  const r = prepareArticleHtml(slug, html);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  return r.html;
};
const refused = (slug: string, html: unknown) => {
  const r = prepareArticleHtml(slug, html);
  assert.ok(!r.ok, "should have been refused");
  return r.reason;
};

Deno.test("a normal article passes, its signup forms are pointed at the website's list", () => {
  const out = ok("manatee-viewing-center", page("manatee-viewing-center"));
  assert.match(out, /SIGNUP_ENDPOINT = '\/api\/subscribe'/);
  assert.doesNotMatch(out, /SIGNUP_ENDPOINT = ''/);
});

Deno.test("links to other articles lose the HQ preview prefix, other links are left alone", () => {
  const out = ok("manatee-viewing-center", page("manatee-viewing-center"));
  assert.match(out, /href="\/water-street-tampa"/);
  assert.doesNotMatch(out, /href="\/a\//);
  assert.match(out, /href="\/media\/aimg\/abc\.jpg"/);
  assert.match(out, /href="https:\/\/www\.mytampapulse\.com\/guides"/);
});

Deno.test("signup forms that cannot reach the website's list are refused, not published silently", () => {
  const noHook = page("manatee-viewing-center", { script: "<script>var x = 1;</script>" });
  assert.match(refused("manatee-viewing-center", noHook), /signup/i);
  const elsewhere = page("manatee-viewing-center", { script: `<script>var SIGNUP_ENDPOINT = 'https://example.com/sub';</script>` });
  assert.match(refused("manatee-viewing-center", elsewhere), /signup/i);
});

Deno.test("a page already connected to /api/subscribe, or with no signup form at all, passes", () => {
  ok("manatee-viewing-center", page("manatee-viewing-center", { script: `<script>var SIGNUP_ENDPOINT = "/api/subscribe";</script>` }));
  ok("manatee-viewing-center", page("manatee-viewing-center", { body: "<p>No form here.</p>", script: "<script>var x = 1;</script>" }));
});

Deno.test("the page must say it lives at its own address", () => {
  assert.match(refused("manatee-viewing-center", page("manatee-viewing-center", { canonical: articleUrl("other-page") })), /canonical/i);
  assert.match(refused("manatee-viewing-center", page("manatee-viewing-center", { canonical: null })), /canonical/i);
});

Deno.test("page names: one lowercase segment, never one the site already uses", () => {
  assert.equal(slugProblem("manatee-viewing-center"), null);
  for (const bad of ["", "ab", "Has-Capitals", "a/b", "../etc", "with space", "-leading", "x".repeat(150), 42, null, undefined]) {
    assert.ok(slugProblem(bad), `should refuse ${String(bad)}`);
  }
  for (const reserved of ["admin", "api", "newsletter", "guides", "faq", "tampa", "shaqs-big-chicken-citrus-park", "media", "guestlist-lobby", "guestlistlobby"]) {
    assert.match(slugProblem(reserved) ?? "", /already used/);
  }
  assert.match(refused("newsletter", page("newsletter")), /already used/);
});

// The head and hero of a page the way HQ builds it: share and structured-data images in a folder that does not exist
// on the live site, and the real photo under /media/aimg.
const withHero = (slug: string, heroTag = `<img src="/media/aimg/00535e2e5c663340e997df33.jpg" alt="Hero" width="1200" height="900" fetchpriority="high">`) =>
  `<!doctype html><html><head><link rel="canonical" href="${articleUrl(slug)}"><meta property="og:image" content="${articleUrl(slug)}/img/hero-d.jpg">` +
  `<script type="application/ld+json">{"image":["${articleUrl(slug)}/img/hero-d.jpg","${articleUrl(slug)}/img/hero-m.jpg"]}</script></head>` +
  `<body><img src="/media/aimg/ff86e66af043c9912671d359.png" alt="Logo">${heroTag}</body></html>`;

Deno.test("share and structured-data images point at the page's own hero photo, not a folder that does not exist", () => {
  const slug = "manatee-viewing-center";
  const out = withWorkingHeroImage(slug, withHero(slug));
  const photo = "https://www.mytampapulse.com/media/aimg/00535e2e5c663340e997df33.jpg";
  assert.match(out, new RegExp(`<meta property="og:image" content="${photo.replace(/\./g, "\\.")}">`));
  assert.match(out, new RegExp(`"image":\\["${photo.replace(/\./g, "\\.")}","${photo.replace(/\./g, "\\.")}"\\]`));
  assert.doesNotMatch(out, /\/img\/hero-/);
  assert.match(out, /<img src="\/media\/aimg\/ff86e66af043c9912671d359\.png" alt="Logo">/, "the logo and the body are untouched");
  assert.equal(withWorkingHeroImage(slug, out), out, "running it again changes nothing");
});

Deno.test("the hero is found whichever order its attributes are in", () => {
  const slug = "manatee-viewing-center";
  const out = withWorkingHeroImage(slug, withHero(slug, `<img fetchpriority="high" width="1200" alt="Hero" src="/media/aimg/abc123.webp">`));
  assert.match(out, /og:image" content="https:\/\/www\.mytampapulse\.com\/media\/aimg\/abc123\.webp"/);
});

Deno.test("a page with no recognisable hero photo, or other pages' images, is left exactly as it is", () => {
  const slug = "manatee-viewing-center";
  const none = withHero(slug, `<img src="/media/aimg/abc.jpg" alt="Not marked as the hero">`);
  assert.equal(withWorkingHeroImage(slug, none), none);
  const offsite = withHero(slug, `<img src="https://elsewhere.example/hero.jpg" alt="x" fetchpriority="high">`);
  assert.equal(withWorkingHeroImage(slug, offsite), offsite);
  const other = withHero(slug);
  const mixed = other.replace(`${articleUrl(slug)}/img/hero-m.jpg`, `${articleUrl("another-page")}/img/hero-m.jpg`);
  assert.match(withWorkingHeroImage(slug, mixed), /another-page\/img\/hero-m\.jpg/, "only this page's own folder is rewritten");
  assert.equal(withWorkingHeroImage("../bad", other), other);
});

Deno.test("anything that is not one complete, reasonably sized web page is refused", () => {
  const slug = "manatee-viewing-center";
  assert.ok(refused(slug, undefined));
  assert.ok(refused(slug, 12));
  assert.ok(refused(slug, "<!doctype html><html></html>"));
  assert.ok(refused(slug, page(slug).replace("<!doctype html>", "")));
  assert.ok(refused(slug, page(slug).replace("</html>", "")));
  assert.match(refused(slug, page(slug) + "x".repeat(MAX_HTML_CHARS)), /too large/);
});
