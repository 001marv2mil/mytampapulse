// The "Read the Full Issue" page: the whole issue in the same bold layout as the
// email, opened in the browser. Pure code: the database and the cookie come in
// through ReadDeps, so this file has no Next or Supabase imports and can be
// tested on its own. app/newsletter/[issue]/read/route.ts is the thin wrapper.
//
// Who may read what:
//   - Anyone holding a private preview link (the one in a test email) reads the
//     CURRENT text of that issue, published or not, for a week. A link that is
//     given but does not work (old, wrong, edited, for a bad issue number, or the
//     page could not be built) gets a small "expired" page, the same page for every
//     reason, and never any text of the issue. When a link is given the answer is
//     always a page: never a redirect.
//   - Otherwise only a published issue, only for an active subscriber (the sp_token
//     cookie). Everyone else is sent to the existing page, which has the gate.
import { Buffer } from "node:buffer";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { parseIssue, renderFullIssueHTML } from "./newsletter-email";
import { isMockMarkdown, type PublishedIssue } from "./newsletter-parser";

const DAY = 24 * 60 * 60 * 1000;
const EASTERN = "America/New_York";

/** How long a private preview link works. */
export const PREVIEW_DAYS = 7;
export const PREVIEW_MS = PREVIEW_DAYS * DAY;
/** A link claiming to last longer than this from now is refused. */
const MAX_AHEAD_MS = 8 * DAY;
const MIN_KEY_CHARS = 32;
/** "<16 digits>.<64 hex>" is at most 81 characters. */
const MAX_TOKEN_CHARS = 100;
/** A subscriber's token is a short random string; anything longer is not one. */
const MAX_COOKIE_CHARS = 200;
const TOKEN_FORMAT = /^([1-9][0-9]{0,15})\.([0-9a-f]{64})$/;

// ── The reading-progress bar ─────────────────────────────────────────
//
// A thin bar fixed to the very top of the window that fills from left to right as the
// reader scrolls, and is full at the very bottom of the page. Only the page wrapper
// (wrapReadPage) puts it in, never the issue's text, and it is only on the issue's
// own web page: not in the email, not on the older /newsletter/<n> page, not on the
// "Preview link expired" page.
//
// It needs one small script, because the CSS-only way (scroll-driven animations)
// does not work in every browser our readers use (older iPhones, in-app browsers).
// The page's policy lets that one script run by its hash (see READ_PAGE_CSP) and
// nothing else: no 'unsafe-inline', no nonce. The text is on ONE line on purpose, so
// that converting line endings can never change its hash, and it is plain old
// JavaScript (var and function, nothing newer) so an old iPhone can run it.
//
// What it does, in plain words:
//   - finds the bar and its fill by their ids, and does nothing if either is missing;
//   - works out how far the reader is: how far the page is scrolled, divided by how
//     far it CAN scroll (the page's height minus the window's height), kept between
//     0 and 1, and exactly 1 within 2 pixels of the bottom (some phones stop a pixel
//     short of the end);
//   - sets the fill's width with transform: scaleX(), which is smooth and cheap, and
//     shows the bar only when the page can scroll at all (a page that fits the window
//     has nothing to count down, so the bar stays hidden, and it stays hidden for
//     good if the script cannot run);
//   - does that work at most once per screen refresh (requestAnimationFrame, or a
//     16 ms timer in a browser without it) however many events come in;
//   - starts it when the page is scrolled or resized or turned, when the page has
//     loaded or comes back from the back button, when any picture finishes loading
//     or fails (the page gets taller or shorter as the photos arrive: load and error
//     events do not bubble, so they are caught on the way down to the picture), and
//     whenever the page's own height changes (ResizeObserver, where there is one);
//   - catches every error, so it can never break the page. It makes no requests, and
//     it does not touch storage or cookies.
// Nothing here moves by itself, so there is nothing for "reduce motion" to turn off:
// the fill only follows the reader's own scrolling, and has no transition.
/** The script's text exactly as it sits between the script tags (the hash below is made from this very string). */
export const READ_PROGRESS_SCRIPT =
  '(function(){try{var d=document,w=window,e=d.documentElement,b=d.getElementById("tp-read-progress"),f=d.getElementById("tp-read-fill"),n=0;if(!b||!f)return;var g=function(){n=0;try{var y=w.pageYOffset||e.scrollTop||0,m=Math.max(e.scrollHeight,d.body?d.body.scrollHeight:0)-(w.innerHeight||e.clientHeight||0),p=m>1?y/m:0;if(!(p>0))p=0;if(p>1||(m>1&&y>0&&m-y<2))p=1;p=Math.round(p*1e4)/1e4;f.style.webkitTransform=f.style.transform="scaleX("+p+")";b.style.visibility=m>1?"visible":"hidden"}catch(x){}};var u=function(){if(n)return;n=1;try{if(w.requestAnimationFrame)w.requestAnimationFrame(g);else w.setTimeout(g,16)}catch(x){n=0}};u();w.addEventListener("scroll",u,{passive:true});w.addEventListener("resize",u);w.addEventListener("orientationchange",u);w.addEventListener("load",u);w.addEventListener("pageshow",u);d.addEventListener("DOMContentLoaded",u);d.addEventListener("load",u,true);d.addEventListener("error",u,true);if(w.ResizeObserver){var r=new w.ResizeObserver(u);r.observe(e);if(d.body)r.observe(d.body)}}catch(x){}})();';

/** The policy's name for the script: 'sha256-' and the base 64 of the SHA-256 of the script text. Made here, from the text above, so the two can never drift apart. */
export const READ_PROGRESS_SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(READ_PROGRESS_SCRIPT, "utf8").digest("base64")}'`;

/**
 * The bar, its fill and the script, as wrapReadPage puts them right after <body>.
 * The bar is decorative (aria-hidden), so a screen reader never hears about it.
 */
export const READ_PROGRESS_HTML =
  `\n<div id="tp-read-progress" aria-hidden="true"><div id="tp-read-fill"></div></div>\n<script>${READ_PROGRESS_SCRIPT}</script>`;

/**
 * What the page is allowed to load: its own inline styles, pictures from any https
 * address (the issue's pictures come from several sites) and data, and nothing
 * else. No forms, no framing, and no scripts except the one progress-bar script
 * above, named by its hash. next.config.ts sends the same text for this one
 * address, because the site-wide policy is narrower; a test keeps the two the same
 * (and checks the hash against the script that is really in the page).
 */
export const READ_PAGE_CSP = [
  "default-src 'none'",
  `script-src ${READ_PROGRESS_SCRIPT_SOURCE}`,
  "style-src 'unsafe-inline'",
  "img-src https: data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * Sent with EVERY answer this address gives, redirects too: never cached, never
 * indexed, and no Referer, so a preview link in the address cannot leak through a
 * link in the issue. next.config.ts sends the same policy and referrer rule for
 * this address (a test keeps them equal), because Next drops a header the route
 * sets itself when a config rule already set the same one.
 */
export const PRIVATE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": READ_PAGE_CSP,
});

// ── Private preview links ────────────────────────────────────────────

const isIssueNumber = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** The key, or null when previews are switched off (empty or under 32 characters). */
function usableKey(key: unknown): string | null {
  if (typeof key !== "string") return null;
  const trimmed = key.trim();
  return trimmed.length >= MIN_KEY_CHARS ? trimmed : null;
}

const mac = (key: string, issueNumber: number, expiresAtMs: number) =>
  createHmac("sha256", key).update(`tp-preview-v1:${issueNumber}:${expiresAtMs}`).digest();

/**
 * "<expiresAtMs>.<hex>", good for one issue until the given moment. Null when the
 * key is missing or too short (no previews), or the numbers make no sense.
 */
export function signPreview(key: unknown, issueNumber: number, expiresAtMs: number): string | null {
  const secret = usableKey(key);
  if (!secret || !isIssueNumber(issueNumber)) return null;
  if (typeof expiresAtMs !== "number" || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= 0) return null;
  return `${expiresAtMs}.${mac(secret, issueNumber, expiresAtMs).toString("hex")}`;
}

/**
 * True only for a token made by signPreview with this key for THIS issue, that has
 * not run out and does not claim to last more than 8 days from now. Never throws,
 * whatever it is given.
 */
export function verifyPreview(key: unknown, issueNumber: unknown, token: unknown, nowMs: unknown): boolean {
  try {
    const secret = usableKey(key);
    if (!secret || !isIssueNumber(issueNumber)) return false;
    if (typeof token !== "string" || token.length > MAX_TOKEN_CHARS) return false;
    if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return false;
    const found = TOKEN_FORMAT.exec(token);
    if (!found) return false;
    const expiresAtMs = Number(found[1]);
    if (!Number.isSafeInteger(expiresAtMs)) return false;
    if (nowMs > expiresAtMs || expiresAtMs > nowMs + MAX_AHEAD_MS) return false;
    const given = Buffer.from(found[2], "hex");
    const wanted = mac(secret, issueNumber, expiresAtMs);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  } catch {
    return false;
  }
}

// ── The page ─────────────────────────────────────────────────────────

/** The part of a newsletter_issues row the page reads. */
export interface ReadRow {
  issue_date: string;
  status: string;
  markdown: string;
  published_markdown: string | null;
  published_at: string | null;
}

export interface ReadDeps {
  /** One issue's row, or null. May throw: the page then falls back to the old one. */
  getRow(issueNumber: number): Promise<ReadRow | null>;
  /** Every published issue. */
  getPublished(): Promise<PublishedIssue[]>;
  /** The active subscriber who owns this token, or null. */
  findSubscriber(token: string): Promise<{ id: string; referral_count: number | null } | null>;
  /** The site's NEWSLETTER_SECRET. Under 32 characters means no previews. */
  previewKey: string | undefined;
  siteUrl: string;
}

export interface ReadInput {
  issueNumber: number;
  /** The sp_token cookie. */
  cookieToken?: string | null;
  /** The pv query parameter. Empty counts as not given. */
  preview?: string | null;
  nowMs: number;
}

export type ReadResult = { kind: "html"; html: string } | { kind: "redirect"; to: string };

/**
 * The address segment of /newsletter/<issue>/read as a number. Only plain digits
 * with no leading zero and no more than 15 of them count; anything else (049, 0,
 * 4.9, 1e3) is NaN and goes to the archive.
 */
export function parseIssueParam(param: unknown): number {
  return typeof param === "string" && /^[1-9][0-9]{0,14}$/.test(param) ? Number(param) : NaN;
}

/** A subscriber row from the database as the page uses it. Null when there is none. */
export function subscriberFromRow(
  row: { id?: unknown; referral_count?: unknown } | null | undefined
): { id: string; referral_count: number | null } | null {
  if (!row) return null;
  return { id: String(row.id), referral_count: (row.referral_count as number | null | undefined) ?? null };
}

// Issue text comes from scraped event titles, so none of it is trusted as HTML.
function escapeText(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// The day in Tampa, spelled out: "Friday, December 25, 2026".
function easternDay(ms: number): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: EASTERN,
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    }).formatToParts(new Date(ms));
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
    return `${get("weekday")}, ${get("month")} ${get("day")}, ${get("year")}`;
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** The last sentence of both preview bars: what on the page is made up. */
export const SAMPLE_NOTE = "The referral count and the share and unsubscribe links below are samples.";

/** The small note at the very end of a preview page, for a reader who only looks at the bottom. */
export const PREVIEW_END_NOTE = "End of preview. The referral count and the share and unsubscribe links above are samples.";

const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";

// A strip across the very top, in normal flow (it pushes the page down, it never
// covers the header). Plain words, no dashes. text-wrap: balance keeps the last line
// from being one lonely word; a browser that does not know it wraps as usual.
function previewBar(text: string): string {
  return `
<div role="note" style="background: #FFD23F; color: #14182B; border-bottom: 4px solid #14182B; padding: 10px 12px; text-align: center; font-family: ${SANS}; font-size: 14px; line-height: 1.35; font-weight: 700; word-break: break-word; text-wrap: balance; -webkit-text-wrap: balance;">${escapeText(text)}</div>`;
}

// The last thing on a preview page, on the page's own background: the samples at
// the bottom (the referral count, the share and unsubscribe links) look real to
// someone who never saw the bar at the top.
function previewEndNote(): string {
  return `<p style="max-width: 600px; margin: 0 auto; padding: 20px 16px; box-sizing: border-box; text-align: center; font-family: ${SANS}; font-size: 14px; line-height: 1.5; color: #5A6072; text-wrap: balance; -webkit-text-wrap: balance;">${escapeText(PREVIEW_END_NOTE)}</p>`;
}

// Extras for the web page only, put in the head by wrapReadPage (the page's policy
// allows inline styles). From 640 px wide the 600 px column gets room above and a
// soft shadow. The footer links (Website, Instagram, Unsubscribe) get a
// finger-sized tap area; they are found by where they sit, the links in the last
// paragraph of the last row of the column, and not by their addresses, so it works
// whatever the site address looks like (trailing slash, www or not, localhost).
// The last three rules are the reading-progress bar: 4 px tall, across the very top
// of the window, above everything (a preview's yellow notice included; the notice has
// 10 px of empty space above its words, so the bar never covers any of them), and it
// never takes a tap or a click. It starts hidden and the script shows it once the page
// can scroll. Its fill is the brand's dark orange (RUST in newsletter-email.ts, 4.6 to 1
// against the page's #E9E3DA, where the bright orange has only 2.4 to 1) on a pale track,
// and it is left out of a printout.
const WEB_STYLE = `<style>
@media (min-width:640px){ table[bgcolor="#E9E3DA"] > tbody > tr > td > table { box-shadow:0 12px 40px rgba(20,24,43,.18); margin:24px auto 48px !important; } }
table[bgcolor="#E9E3DA"] > tbody > tr > td > table > tbody > tr:last-child > td > div > p:last-child > a { display:inline-block; padding:12px 8px; }
#tp-read-progress { position:fixed; top:0; left:0; width:100%; height:4px; z-index:2147483647; pointer-events:none; visibility:hidden; background:rgba(20,24,43,.16); }
#tp-read-fill { width:100%; height:100%; background:#B93417; transform:scaleX(0); transform-origin:0 50%; will-change:transform; }
@media print { #tp-read-progress { display:none !important; } }
</style>`;

/**
 * Dresses the email layout as a web page: it must not be indexed, its tab says
 * which issue it is, it gets the web-only styles, and a private preview has its bar
 * right after <body> and its end note right before </body>. With progress: true the
 * reading-progress bar and its script come right after <body> too (after a preview's
 * bar, which they never move: the bar is fixed to the window, so where it sits in the
 * page makes no difference). They are made here from constants and never from the
 * issue's text. Function replacements throughout: the issue's text may contain "$&"
 * or "$1", which a plain replacement string would treat as patterns.
 */
export function wrapReadPage(html: string, parts: { title: string; bar?: string; end?: string; progress?: boolean }): string {
  const withTitle = html.replace(/<title>[^<]*<\/title>/, () => `<title>${escapeText(parts.title)}</title>`);
  const withRobots = withTitle.replace("<head>", () => `<head>\n  <meta name="robots" content="noindex, nofollow">`);
  const withStyle = withRobots.replace("</head>", () => `  ${WEB_STYLE}\n</head>`);
  const top = `${parts.bar || ""}${parts.progress ? READ_PROGRESS_HTML : ""}`;
  const withBar = top ? withStyle.replace("<body>", () => `<body>${top}`) : withStyle;
  if (!parts.end) return withBar;
  const close = withBar.lastIndexOf("</body>");
  return close < 0 ? `${withBar}\n${parts.end}` : `${withBar.slice(0, close)}${parts.end}\n${withBar.slice(close)}`;
}

/** The title of the page's tab, e.g. "Tampa Pulse Issue #49, December 17th to December 23rd, 2026". */
function pageTitle(issueNumber: number, parsed: ReturnType<typeof parseIssue>): string {
  const when = typeof parsed.dateRange === "string" ? parsed.dateRange.replace(/[\u2013\u2014]/g, "-").trim() : "";
  return when ? `Tampa Pulse Issue #${issueNumber}, ${when}` : `${parsed.title || `Issue #${issueNumber}`} | Tampa Pulse`;
}

/**
 * What a visitor sees when a preview link was given but does not work: old, for
 * another issue, edited, no key on the site, a practice issue, no such issue. The
 * same page for every reason, so it tells nobody which, and it holds nothing from
 * any issue.
 */
export function expiredPreviewPage(siteUrl: string): string {
  const home = escapeText(siteUrl || "/");
  const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
  const poster = "'Arial Black', 'Segoe UI Black', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>Preview link expired | Tampa Pulse</title>
</head>
<body style="margin: 0; background: #FFF4E6; color: #14182B; font-family: ${font};">
  <div style="box-sizing: border-box; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px 16px;">
    <main style="box-sizing: border-box; width: 100%; max-width: 440px; background: #ffffff; border: 4px solid #14182B; border-radius: 18px; overflow: hidden; text-align: center; box-shadow: 0 12px 40px rgba(20,24,43,.18);">
      <div style="background: #FF5A36; color: #ffffff; padding: 14px 16px; font-family: ${poster}; font-size: 24px; line-height: 1; font-weight: 900; letter-spacing: -0.5px; text-transform: uppercase;">Tampa Pulse</div>
      <div style="padding: 30px 24px 34px;">
        <h1 style="margin: 0 0 14px; font-family: ${poster}; font-size: 26px; line-height: 1.15; font-weight: 900; color: #14182B;">Preview link expired</h1>
        <p style="margin: 0 0 26px; font-size: 17px; line-height: 1.55; color: #14182B;">This preview link has expired or is not valid. To get a new one, open HQ, open this issue and send yourself a new test email. If someone sent you this link, ask them for a fresh one.</p>
        <a href="${home}" style="display: inline-block; border: 2px solid #14182B; border-radius: 40px; padding: 11px 22px; font-size: 15px; line-height: 1.3; font-weight: 700; color: #14182B; text-decoration: none;">Visit the Tampa Pulse website</a>
      </div>
    </main>
  </div>
</body>
</html>`;
}

interface Reader {
  token: string;
  id: string;
  referrals: number;
}

// The values the test email uses, for a preview nobody owns.
const SAMPLE_READER: Reader = { token: "test-preview-token", id: "sample-subscriber-id", referrals: 2 };

/** What a private preview adds to the page: its bar, and whether the issue is still a draft (the tab then says so). */
interface PreviewExtras {
  bar: string;
  draft: boolean;
}

function page(siteUrl: string, issueNumber: number, parsed: ReturnType<typeof parseIssue>, who: Reader, preview?: PreviewExtras): string {
  const html = renderFullIssueHTML(
    parsed,
    siteUrl,
    `${siteUrl}/unsubscribe?token=${encodeURIComponent(who.token)}`,
    issueNumber,
    who.token,
    who.id,
    who.referrals
  );
  const title = pageTitle(issueNumber, parsed);
  // A subscriber's page has no bar, no end note and the plain title. A preview has all three.
  // Both have the reading-progress bar (the expired page and the email do not: they never come through here).
  if (!preview) return wrapReadPage(html, { title, progress: true });
  return wrapReadPage(html, { title: preview.draft ? `Draft: ${title}` : title, bar: previewBar(preview.bar), end: previewEndNote(), progress: true });
}

/**
 * The page for a preview link that checks out, or null when it does not: the link
 * is old, for another issue or edited, there is no key, there is no such issue, or
 * the issue is a practice copy. Null shows nothing of the issue.
 */
async function previewPage(deps: ReadDeps, issueNumber: number, preview: string, nowMs: number): Promise<ReadResult | null> {
  if (!verifyPreview(deps.previewKey, issueNumber, preview, nowMs)) return null;
  // The issue as it is written now, published or not.
  const row = await deps.getRow(issueNumber);
  if (!row) return null;
  const live = row.status !== "draft" && typeof row.published_markdown === "string" && row.published_markdown !== "";
  const text = live ? (row.published_markdown as string) : row.markdown;
  const parsed = parseIssue(issueNumber, text);
  // A practice copy is never put online, so it is never shown either.
  if (parsed.isMock === true || isMockMarkdown(row.markdown)) return null;
  const until = easternDay(Number(preview.slice(0, preview.indexOf("."))));
  const bar = live
    ? `PRIVATE PREVIEW. This issue is already published. This link is a private preview and stops working on ${until}. ${SAMPLE_NOTE}`
    : `DRAFT PREVIEW. Private and not published. This link stops working on ${until}. ${SAMPLE_NOTE}`;
  return { kind: "html", html: page(deps.siteUrl, issueNumber, parsed, SAMPLE_READER, { bar, draft: !live }) };
}

/** A preview link was given: any text but the empty one. (Empty counts as not given.) */
const isLinkGiven = (preview: unknown): preview is string => typeof preview === "string" && preview !== "";

/** The one answer to every preview link that was given and did not open a page. */
const expiredAnswer = (siteUrl: string): { kind: "html"; html: string } => ({ kind: "html", html: expiredPreviewPage(siteUrl) });

/**
 * What /newsletter/<issue>/read shows. Never throws: any trouble sends the reader
 * to the existing issue page (which has the subscribe gate), and nothing here
 * shows an error page or a stack trace. The one exception is a preview link that
 * was given: whatever goes wrong (a bad issue number, an issue that cannot be made
 * into a page, a database that is down) it gets the "expired" page and never a
 * redirect, and never any text of the issue.
 */
export async function resolveRead(deps: ReadDeps, input: ReadInput): Promise<ReadResult> {
  const issueNumber = input.issueNumber;
  const preview = input.preview;
  const linkGiven = isLinkGiven(preview);
  if (!isIssueNumber(issueNumber)) return linkGiven ? expiredAnswer(deps.siteUrl) : { kind: "redirect", to: "/newsletter" };
  const gate: ReadResult = { kind: "redirect", to: `/newsletter/${issueNumber}` };

  try {
    // A preview link was given: it opens the draft or it gets the "expired" page,
    // never a redirect and never anything else.
    if (linkGiven) {
      return (await previewPage(deps, issueNumber, preview, input.nowMs)) ?? expiredAnswer(deps.siteUrl);
    }

    // Everything else is for an active subscriber, who has the cookie. Without one
    // there is nothing to look up: the old page decides what a stranger sees, and
    // the database is not asked.
    const token = input.cookieToken;
    if (typeof token !== "string" || token === "" || token.length > MAX_COOKIE_CHARS) return gate;

    // Who is it? A cookie nobody owns goes to the old page, which has the gate, and
    // nothing else is read: the full text of every published issue is only fetched
    // for a real, active subscriber.
    const subscriber = await deps.findSubscriber(token);
    if (!subscriber) return gate;

    // And only a published issue. (An issue that is not published has no gate at
    // the old page either: it sends a stranger on to the archive, the same place.)
    const published = (await deps.getPublished()).find((row) => row.issue_number === issueNumber);
    if (!published) return { kind: "redirect", to: "/newsletter" };

    const reader: Reader = {
      token,
      id: subscriber.id,
      referrals: Number.isFinite(subscriber.referral_count) ? Number(subscriber.referral_count) : 0,
    };
    return { kind: "html", html: page(deps.siteUrl, issueNumber, parseIssue(issueNumber, published.published_markdown), reader) };
  } catch (err) {
    console.error(`Could not show issue ${issueNumber} in the browser:`, err);
    return linkGiven ? expiredAnswer(deps.siteUrl) : gate;
  }
}

// ── The whole request ────────────────────────────────────────────────

export interface HandleDeps extends ReadDeps {
  /** The clock, in milliseconds. */
  now(): number;
}

export interface HandleInput {
  /** The address segment: /newsletter/<issueParam>/read. */
  issueParam: string;
  /** The sp_token cookie. */
  cookieToken?: string | null;
  /** The pv query parameter. */
  pv?: string | null;
}

/** What the route sends: a page, or a redirect. Either way with PRIVATE_HEADERS. */
export type HandleResult =
  | { status: 200; headers: Record<string, string>; body: string }
  | { status: 307; location: string; headers: Record<string, string> };

const redirectTo = (location: string): HandleResult => ({ status: 307, location, headers: { ...PRIVATE_HEADERS } });

/**
 * The whole of /newsletter/<issue>/read as plain data, so the route only connects
 * it to Next and the database: reads the address, runs resolveRead on the clock,
 * and puts PRIVATE_HEADERS on every answer, redirects included. Trouble of any kind
 * goes to the issue's own page, or the archive when the address was no good. It
 * never throws and never shows a 500 or a stack. A preview link that was given is
 * the exception, as in resolveRead: trouble of any kind (even a clock that fails)
 * shows the "expired" page with the same headers, never a redirect.
 */
export async function handleRead(deps: HandleDeps, input: HandleInput): Promise<HandleResult> {
  const issueNumber = parseIssueParam(input.issueParam);
  try {
    const result = await resolveRead(deps, {
      issueNumber,
      cookieToken: input.cookieToken,
      preview: input.pv,
      nowMs: deps.now(),
    });
    if (result.kind === "redirect") return redirectTo(result.to);
    return { status: 200, headers: { ...PRIVATE_HEADERS }, body: result.html };
  } catch (err) {
    console.error("Full issue page error:", err);
    if (isLinkGiven(input.pv)) return { status: 200, headers: { ...PRIVATE_HEADERS }, body: expiredPreviewPage(deps.siteUrl) };
    return redirectTo(isIssueNumber(issueNumber) ? `/newsletter/${issueNumber}` : "/newsletter");
  }
}
