// Articles that HQ (the founders' approval app) puts on the website.
//
// HQ builds each article as one finished HTML page and keeps it in review until a founder
// approves it. Approving calls /api/articles/hq, which stores the page in Supabase and
// serves it at https://www.mytampapulse.com/<slug>. Sending it back to review takes it down.
// This file is the pure part: what a page has to look like, and the small changes the live
// site needs. No network, no database.

export const SITE_ORIGIN = "https://www.mytampapulse.com";

// The Cloudflare app that serves each article's photos. The site passes /media/* through to it.
export const HQ_ORIGIN = "https://tampa-pulse-hq.tampapulse.workers.dev";

// What a founder-made page may be called: one lowercase path segment.
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,100}$/;

const MIN_HTML_CHARS = 2_000;
export const MAX_HTML_CHARS = 600_000;

// First path segments the site already answers itself. A page named like one of these would
// be stored but never shown, so it is refused instead.
export const RESERVED_SLUGS = new Set([
  "admin", "advertise", "all-white-party", "all-white-rnb", "api", "archive", "black-mask", "community",
  "components", "dinner-club", "email-preview", "events", "events-guide", "faq", "guestlist", "guestlist-lobby",
  "guestlistlobby", "guide", "guides", "hidden-gems", "home", "join", "matilde-mexican-steakhouse-tampa-riverwalk", "media",
  "newsletter", "pulse-plus", "resubscribe", "robots", "share", "shaqs-big-chicken-citrus-park", "sitemap",
  "tampa", "thank-you", "tickets", "unsubscribe", "venue-map",
]);

export type Prepared = { ok: true; html: string } | { ok: false; reason: string };

export function slugProblem(slug: unknown): string | null {
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) return "The page name must be lowercase letters, numbers and hyphens";
  if (RESERVED_SLUGS.has(slug)) return "That page name is already used by the website";
  return null;
}

// The address of a live article.
export const articleUrl = (slug: string) => `${SITE_ORIGIN}/${slug}`;

/**
 * Checks an article page from HQ and makes the changes that only apply on the live site:
 *  - links to other articles point at their live address (HQ's preview links go to /a/<name>)
 *  - the signup forms post to the website's own list, not to HQ's preview stub
 * A page that fails a check is refused with a reason a founder can read.
 */
export function prepareArticleHtml(slug: string, html: unknown): Prepared {
  const bad = slugProblem(slug);
  if (bad) return { ok: false, reason: bad };
  if (typeof html !== "string") return { ok: false, reason: "The page has no content" };
  if (html.length < MIN_HTML_CHARS) return { ok: false, reason: "The page is too short to be an article" };
  if (html.length > MAX_HTML_CHARS) return { ok: false, reason: "The page is too large" };
  if (!/^\s*<!doctype html/i.test(html) || !/<\/html>\s*$/i.test(html)) {
    return { ok: false, reason: "The page is not a complete web page" };
  }

  // The page must say it lives at this address, or search engines would index a copy under another name.
  const canonical = html.match(/<link\s+rel="canonical"\s+href="([^"]*)"/i)?.[1];
  if (canonical !== articleUrl(slug)) {
    return { ok: false, reason: `The page's canonical address is ${canonical ?? "missing"}, not ${articleUrl(slug)}` };
  }

  let out = html.replace(/href="\/a\/([a-z0-9][a-z0-9-]*)"/g, (_m, name: string) => `href="/${name}"`);

  if (/\bjs-signup\b/.test(out)) {
    const empty = /(\bvar\s+SIGNUP_ENDPOINT\s*=\s*)(''|"")/;
    const alreadySet = /\bSIGNUP_ENDPOINT\s*=\s*(['"])\/api\/subscribe\1/;
    if (empty.test(out)) out = out.replace(empty, "$1'/api/subscribe'");
    else if (!alreadySet.test(out)) {
      return { ok: false, reason: "The signup forms are not connected to the website's list (no SIGNUP_ENDPOINT to fill in)" };
    }
  }
  return { ok: true, html: out };
}

/**
 * HQ's pages name their share image /<slug>/img/hero-d.jpg (and hero-m.jpg), a folder that only exists for
 * the hand-made pages. HQ keeps the photo itself under /media/aimg/, which the site passes through, so on
 * the live site the share preview and the Google structured-data image would both be dead links. This points
 * those two names at the page's own hero photo (the one marked fetchpriority="high").
 * It runs when the page is served, so pages that are already live are fixed too. A page without a
 * recognisable hero photo is returned unchanged.
 */
export function withWorkingHeroImage(slug: string, html: string): string {
  if (!SLUG_RE.test(slug)) return html;
  const heroTag = html.match(/<img\b[^>]*\bfetchpriority="high"[^>]*>/i)?.[0];
  const hero = heroTag?.match(/\bsrc="(\/media\/aimg\/[a-z0-9]+\.(?:jpe?g|png|webp))"/i)?.[1];
  if (!hero) return html;
  const missing = new RegExp(`${SITE_ORIGIN.replace(/\./g, "\\.")}/${slug}/img/hero-[dm]\\.(?:jpe?g|png|webp)`, "gi");
  return html.replace(missing, `${SITE_ORIGIN}${hero}`);
}
