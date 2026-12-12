import assert from "node:assert/strict";
import { articleUrl, MAX_HTML_CHARS, prepareArticleHtml, slugProblem } from "../../site/lib/hq-articles.ts";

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
  for (const reserved of ["admin", "api", "newsletter", "guides", "faq", "tampa", "shaqs-big-chicken-citrus-park", "media"]) {
    assert.match(slugProblem(reserved) ?? "", /already used/);
  }
  assert.match(refused("newsletter", page("newsletter")), /already used/);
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
