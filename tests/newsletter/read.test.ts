// The "Read the Full Issue" page: who may read what, the private preview links in a
// test email, and proof that nothing else about the email or its approval moved.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  expiredPreviewPage,
  handleRead,
  type HandleDeps,
  parseIssueParam,
  PREVIEW_DAYS,
  PREVIEW_MS,
  PRIVATE_HEADERS,
  READ_PAGE_CSP,
  READ_PROGRESS_HTML,
  READ_PROGRESS_SCRIPT,
  READ_PROGRESS_SCRIPT_SOURCE,
  type ReadDeps,
  type ReadResult,
  type ReadRow,
  resolveRead,
  SAMPLE_NOTE,
  signPreview,
  subscriberFromRow,
  verifyPreview,
  wrapReadPage,
} from "../../site/lib/newsletter-read.ts";
import { buildIssue, parseIssue, renderFullIssueHTML, renderNewsletterHTML } from "../../site/lib/newsletter-email.ts";
import { currentDraft, sendIssue, sendTest } from "../../site/lib/newsletter-engine.ts";
import { MOCK_MARKER, type PublishedIssue } from "../../site/lib/newsletter-parser.ts";
import { approvedDraft, FULL_ISSUE, SITE, WRITER_ISSUE } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;
const KEY = "test-newsletter-secret-0123456789abcdef";
/** Thursday 17 December 2026, 3:00 PM in Tampa. */
const NOW = Date.parse("2026-12-17T20:00:00Z");
const MOCK_ISSUE = WRITER_ISSUE.replace("# Tampa Pulse\n", `# Tampa Pulse\n${MOCK_MARKER}. Practice copy.\n`);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const count = (text: string, part: string) => text.split(part).length - 1;
const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf-8").replace(/\r\n/g, "\n");

const token = (issue = 49, expires = NOW + PREVIEW_MS, key = KEY) => signPreview(key, issue, expires)!;

// ── Preview tokens ───────────────────────────────────────────────────

Deno.test("a signed preview link works for its own issue until it runs out", () => {
  const pv = token();
  assert.match(pv, /^[1-9][0-9]{12}\.[0-9a-f]{64}$/);
  assert.ok(pv.startsWith(`${NOW + PREVIEW_MS}.`));
  assert.equal(verifyPreview(KEY, 49, pv, NOW), true);
  assert.equal(verifyPreview(KEY, 49, pv, NOW + 6 * DAY), true);
  // The last moment counts, the next one does not.
  assert.equal(verifyPreview(KEY, 49, pv, NOW + PREVIEW_MS), true);
  assert.equal(verifyPreview(KEY, 49, pv, NOW + PREVIEW_MS + 1), false);
  assert.equal(verifyPreview(KEY, 49, pv, NOW + 30 * DAY), false);
  assert.equal(PREVIEW_DAYS, 7);
  assert.equal(PREVIEW_MS, 7 * DAY);
});

Deno.test("the signature is an HMAC-SHA256 of the issue and the expiry, and nothing else", () => {
  const expires = NOW + 3 * DAY;
  const pv = token(49, expires);
  const expected = createHmac("sha256", KEY).update(`tp-preview-v1:49:${expires}`).digest("hex");
  assert.equal(pv, `${expires}.${expected}`);
  // The key is trimmed, so a stray newline in the setting changes nothing.
  assert.equal(signPreview(`  ${KEY}\n`, 49, expires), pv);
  assert.equal(verifyPreview(`${KEY}\n`, 49, pv, NOW), true);
});

Deno.test("a link far in the future is refused: at most 8 days ahead", () => {
  assert.equal(verifyPreview(KEY, 49, token(49, NOW + 8 * DAY), NOW), true);
  assert.equal(verifyPreview(KEY, 49, token(49, NOW + 8 * DAY + 1), NOW), false);
  assert.equal(verifyPreview(KEY, 49, token(49, NOW + 365 * DAY), NOW), false);
  assert.equal(verifyPreview(KEY, 49, token(49, Number.MAX_SAFE_INTEGER), NOW), false);
});

Deno.test("a link for one issue never opens another", () => {
  const pv = token(49);
  for (const other of [48, 50, 490, 4, 94, 1]) assert.equal(verifyPreview(KEY, other, pv, NOW), false, String(other));
  assert.equal(verifyPreview(KEY, 49, token(50), NOW), false);
});

Deno.test("changing any single character of a link makes it fail", () => {
  const pv = token();
  const dot = pv.indexOf(".");
  for (let i = 0; i < pv.length; i++) {
    if (i === dot) continue;
    const here = pv[i];
    const other = here === "0" ? "1" : "0";
    assert.equal(verifyPreview(KEY, 49, pv.slice(0, i) + other + pv.slice(i + 1), NOW), false, `character ${i}`);
  }
  // Another letter of hex in the last place, and an uppercase copy, are no good either.
  assert.equal(verifyPreview(KEY, 49, pv.toUpperCase(), NOW), false);
  assert.equal(verifyPreview(KEY, 49, pv.replace(".", ","), NOW), false);
});

Deno.test("a cut or lengthened link fails", () => {
  const pv = token();
  for (const cut of [1, 2, 10, 32, 63, 64]) assert.equal(verifyPreview(KEY, 49, pv.slice(0, -cut), NOW), false, `cut ${cut}`);
  assert.equal(verifyPreview(KEY, 49, `${pv}0`, NOW), false);
  assert.equal(verifyPreview(KEY, 49, `${pv}.${pv}`, NOW), false);
  assert.equal(verifyPreview(KEY, 49, ` ${pv}`, NOW), false);
  assert.equal(verifyPreview(KEY, 49, `${pv}\n`, NOW), false);
  // The expiry written another way is another message.
  const [expires, mac] = pv.split(".");
  assert.equal(verifyPreview(KEY, 49, `0${expires}.${mac}`, NOW), false);
  assert.equal(verifyPreview(KEY, 49, `${expires}.0.${mac}`, NOW), false);
});

Deno.test("no key, or a key under 32 characters, means no previews", () => {
  const good = token();
  for (const weak of [undefined, null, "", "   ", "x".repeat(31), `  ${"x".repeat(31)}  `, 12345, {}]) {
    assert.equal(signPreview(weak, 49, NOW + DAY), null, String(weak));
    assert.equal(verifyPreview(weak, 49, good, NOW), false, String(weak));
    // Not even a link that was made when there was a key.
    const weakMac = typeof weak === "string" ? createHmac("sha256", weak).update(`tp-preview-v1:49:${NOW + DAY}`).digest("hex") : "0".repeat(64);
    assert.equal(verifyPreview(weak, 49, `${NOW + DAY}.${weakMac}`, NOW), false, String(weak));
  }
  // 32 is enough, once spaces are not counted.
  assert.notEqual(signPreview("x".repeat(32), 49, NOW + DAY), null);
  assert.notEqual(signPreview(` ${"x".repeat(32)} `, 49, NOW + DAY), null);
});

Deno.test("a link made with another key fails", () => {
  const other = token(49, NOW + PREVIEW_MS, "another-secret-0123456789abcdef-xyz");
  assert.equal(verifyPreview(KEY, 49, other, NOW), false);
  assert.equal(verifyPreview(KEY.slice(0, -1), 49, token(), NOW), false);
});

Deno.test("junk, huge, negative or non-text input is refused and never throws", () => {
  const pv = token();
  const [, mac] = pv.split(".");
  const junk: unknown[] = [
    undefined, null, 0, 49, NaN, true, {}, [], [pv], () => pv, Symbol("x"), 10n,
    "", ".", "..", "abc", "1.", `.${mac}`, `-1.${mac}`, `-${NOW + DAY}.${mac}`, `1e12.${mac}`, `0x10.${mac}`, `NaN.${mac}`, `Infinity.${mac}`,
    `1.5.${mac}`, `${"9".repeat(40)}.${mac}`, `${NOW}.${"g".repeat(64)}`, `${NOW}.${mac}${mac}`, "\u0000", "\uD800",
    "x".repeat(1_000_000), `${"9".repeat(500_000)}.${mac}`, `${pv}${"0".repeat(1_000_000)}`,
  ];
  for (const bad of junk) assert.equal(verifyPreview(KEY, 49, bad, NOW), false, String(typeof bad === "symbol" ? "symbol" : String(bad).slice(0, 30)));
  // The numbers around it as well.
  for (const now of [NaN, Infinity, -Infinity, "now", null, undefined, {}]) assert.equal(verifyPreview(KEY, 49, pv, now), false, String(now));
  for (const issue of [0, -1, 49.5, NaN, Infinity, 2 ** 53, "49", null, undefined, {}]) assert.equal(verifyPreview(KEY, issue, pv, NOW), false, String(issue));
  for (const issue of [0, -1, 49.5, NaN, Infinity, 2 ** 53]) assert.equal(signPreview(KEY, issue, NOW + DAY), null, String(issue));
  for (const expires of [0, -5, NaN, Infinity, 1.5, 2 ** 53, "9", null]) assert.equal(signPreview(KEY, 49, expires as number), null, String(expires));
});

// ── The page ─────────────────────────────────────────────────────────

type Subscriber = { id: string; referral_count: number | null };

function world() {
  const calls: string[] = [];
  const rows = new Map<number, ReadRow>();
  const published: PublishedIssue[] = [];
  const subscribers = new Map<string, Subscriber>();
  const deps: ReadDeps = {
    previewKey: KEY,
    siteUrl: SITE,
    async getRow(n) {
      calls.push(`row:${n}`);
      return rows.get(n) ?? null;
    },
    async getPublished() {
      calls.push("published");
      return published;
    },
    async findSubscriber(t) {
      calls.push(`sub:${t}`);
      return subscribers.get(t) ?? null;
    },
  };
  return { deps, calls, rows, published, subscribers };
}

const draftRow = (markdown: string, extra: Partial<ReadRow> = {}): ReadRow => ({
  issue_date: "2026-12-04",
  status: "draft",
  markdown,
  published_markdown: null,
  published_at: null,
  ...extra,
});
const publish = (w: ReturnType<typeof world>, markdown: string, n = 49) =>
  w.published.push({ issue_number: n, issue_date: "2026-12-04", published_markdown: markdown });
const html = (result: ReadResult): string => {
  assert.equal(result.kind, "html", JSON.stringify(result).slice(0, 200));
  return (result as { html: string }).html;
};
const go = (to: string): ReadResult => ({ kind: "redirect", to });
const quiet = async <T>(run: () => Promise<T>): Promise<T> => {
  const original = console.error;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = original;
  }
};
const ask = (w: ReturnType<typeof world>, input: Partial<Parameters<typeof resolveRead>[1]> = {}) =>
  resolveRead(w.deps, { issueNumber: 49, nowMs: NOW, ...input });
/** The deps for handleRead: the same fake world, plus a fake clock. */
const handle = (w: ReturnType<typeof world>, nowMs = NOW): HandleDeps => ({ ...w.deps, now: () => nowMs });
/** The one page every refused preview link gets. */
const EXPIRED_SENTENCE =
  "This preview link has expired or is not valid. To get a new one, open HQ, open this issue and send yourself a new test email. If someone sent you this link, ask them for a fresh one.";
const expired: ReadResult = { kind: "html", html: expiredPreviewPage(SITE) };
/** The exact words the bars end with, as the owner asked for them. */
const SAMPLES = "The referral count and the share and unsubscribe links below are samples.";
/** The exact words of the draft bar, for a link that stops working on the given day. */
const draftBar = (day: string) => `DRAFT PREVIEW. Private and not published. This link stops working on ${day}. ${SAMPLES}`;
/** The note at the very bottom of every preview page, as the owner asked for it. */
const END_NOTE = "End of preview. The referral count and the share and unsubscribe links above are samples.";
/** The end note as the page writes it (a paragraph just before the closing body tag). */
const END_NOTE_HTML = /<p style="([^"]*)">End of preview\. The referral count and the share and unsubscribe links above are samples\.<\/p>\n<\/body>/;

const BAD_NUMBERS = [0, -1, -49, 1.5, NaN, Infinity, -Infinity, 2 ** 53, 2 ** 64, "49", null, undefined, {}];

Deno.test("rule a: an issue number that is not a positive whole number goes to the archive, touching nothing", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 1 });
  for (const bad of BAD_NUMBERS) {
    // No link, or an empty one (which counts as none): the archive, even with a cookie.
    assert.deepEqual(await ask(w, { issueNumber: bad as number, cookieToken: "tok" }), go("/newsletter"), String(bad));
    assert.deepEqual(await ask(w, { issueNumber: bad as number, cookieToken: "tok", preview: "" }), go("/newsletter"), String(bad));
    assert.deepEqual(await ask(w, { issueNumber: bad as number, cookieToken: "tok", preview: null }), go("/newsletter"), String(bad));
  }
  assert.deepEqual(w.calls, []);
});

Deno.test("item D: a preview link on an issue number that is no good gets the expired page, never a redirect, and nothing is read", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE.replace("TEASERMARK", "SECRETDRAFTTEXT")));
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 1 });
  for (const bad of BAD_NUMBERS) {
    // A good link, a bad one and one made of spaces (not empty, so given): the same page, with or without a cookie.
    for (const preview of [token(), "junk", "   "]) {
      for (const cookieToken of [undefined, "tok"]) {
        const reply = await ask(w, { issueNumber: bad as number, preview, cookieToken });
        assert.deepEqual(reply, expired, `${String(bad)} / ${preview.slice(0, 6)} / ${cookieToken}`);
        assert.ok(!html(reply).includes("SECRETDRAFTTEXT") && !html(reply).includes("TEASERMARK"));
      }
    }
  }
  assert.deepEqual(w.calls, []);
});

Deno.test("the address segment must be plain digits with no leading zero", () => {
  assert.equal(parseIssueParam("49"), 49);
  assert.equal(parseIssueParam("1"), 1);
  assert.equal(parseIssueParam("999999999999999"), 999999999999999);
  // Leading zeros are not the same address: they fall through to the archive redirect (they used to open issue 49).
  // "0" used to read as 0 and was refused one step later; it is now refused here. Same visitor outcome.
  for (const bad of ["049", "0049", "007", "00", "0", "", " 49", "49 ", "4 9", "49a", "a49", "1e3", "0x31", "-1", "+1", "4.9", "٤٩", "9".repeat(16), "9".repeat(400), undefined, null, 49, {}]) {
    assert.ok(Number.isNaN(parseIssueParam(bad)), String(bad));
  }
});

Deno.test("an address with a leading zero goes to the archive without a link and gets the expired page with one, and touches nothing", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 1 });
  for (const issueParam of ["049", "0049", "0", "forty-nine", "", "4.9"]) {
    for (const input of [{ issueParam, cookieToken: "tok" }, { issueParam, cookieToken: "tok", pv: "" }, { issueParam, cookieToken: "tok", pv: null }]) {
      const reply = await handleRead(handle(w), input);
      assert.equal(reply.status, 307, issueParam);
      assert.equal((reply as { location: string }).location, "/newsletter", issueParam);
    }
    // With a link (a good one, or not) the answer is a page: the same expired page, with the private headers.
    for (const pv of [token(), "junk", " "]) {
      const reply = await handleRead(handle(w), { issueParam, cookieToken: "tok", pv });
      assert.equal(reply.status, 200, `${issueParam} with a link`);
      assert.equal((reply as { body: string }).body, expiredPreviewPage(SITE), issueParam);
      assert.deepEqual(reply.headers, PRIVATE, issueParam);
    }
  }
  assert.deepEqual(w.calls, []);
});

Deno.test("rule b: a private preview shows the draft as it is written now, whole, with a bar on top", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  const page = html(await ask(w, { preview: token() }));

  // The whole issue, not the clip: sections that only the full issue has.
  for (const mark of ["TEASERMARK", "RECAPMARK", "WATERMARK", "NEWTOWNMARK", "CIVICMARK", "UPCOMINGMARK", "photo-three", "Event Roundup", "Civic &amp; Community"]) {
    assert.ok(page.includes(mark), `${mark} is not on the page`);
  }
  assert.ok(!page.includes("Read the Full Issue"));
  // The writer's own goodbye, as in the email.
  assert.ok(page.includes("Stop reading, start going."));

  // The bar: right after <body>, the exact words, the date of the last day in Tampa.
  const bar = draftBar("Thursday, December 24, 2026");
  assert.equal(bar, "DRAFT PREVIEW. Private and not published. This link stops working on Thursday, December 24, 2026. The referral count and the share and unsubscribe links below are samples.");
  assert.equal(SAMPLE_NOTE, SAMPLES);
  assert.equal(count(page, bar), 1);
  assert.ok(page.indexOf("<body>") >= 0 && page.indexOf(bar) > page.indexOf("<body>"));
  assert.match(page, /<body>\s*<div role="note" style="[^"]*">DRAFT PREVIEW\./);
  assert.ok(page.indexOf(bar) < page.indexOf("Tampa Pulse</h1>"), "the bar is under the header");
  assert.ok(!/[\u2013\u2014]/.test(bar));
  // The old wording is gone.
  assert.ok(!page.includes("This is a private preview, it is not published") && !page.includes("The link stops working on"));
  // In the flow of the page, never laid over the header; the last line is balanced, in the size and weight it always had.
  const style = page.match(/<div role="note" style="([^"]*)"/)![1];
  assert.ok(!/position:\s*(fixed|absolute|sticky)/.test(style), style);
  assert.match(style, /text-wrap:\s*balance;/);
  assert.match(style, /font-size: 14px;/);
  assert.match(style, /font-weight: 700;/);

  // Sample values, as in the test email.
  assert.ok(page.includes(`${SITE}/unsubscribe?token=test-preview-token`));
  assert.ok(page.includes(`${SITE}?ref=sample-subscriber-id`));
  assert.ok(page.includes("You have <strong>2</strong> referrals."));
  // The database was asked for the one row and nothing else.
  assert.deepEqual(w.calls, ["row:49"]);
});

Deno.test("rule b: the date is the day in Tampa, not in UTC", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  // 9:30 PM on Thursday December 24 in Tampa is already Friday the 25th in UTC.
  const expires = Date.parse("2026-12-25T02:30:00Z");
  const page = html(await ask(w, { preview: token(49, expires), nowMs: expires - DAY }));
  assert.ok(page.includes("This link stops working on Thursday, December 24, 2026."));
  assert.ok(!page.includes("December 25"));
  // Summer time too.
  const july = Date.parse("2026-07-10T03:30:00Z");
  const summer = html(await ask(w, { preview: token(49, july), nowMs: july - DAY }));
  assert.ok(summer.includes("This link stops working on Thursday, July 9, 2026."));
});

Deno.test("rule b: the preview follows the latest edit of the draft", async () => {
  const w = world();
  w.rows.set(49, draftRow(WRITER_ISSUE));
  assert.ok(!html(await ask(w, { preview: token() })).includes("EDITEDMARK"));
  w.rows.set(49, draftRow(WRITER_ISSUE.replace("Trust me on this one.", "EDITEDMARK on this one.")));
  assert.ok(html(await ask(w, { preview: token() })).includes("EDITEDMARK on this one."));
});

Deno.test("rule b: a preview needs no cookie and no subscriber", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  html(await ask(w, { preview: token() }));
  html(await ask(w, { preview: token(), cookieToken: "not-a-subscriber" }));
  assert.ok(!w.calls.some((call) => call.startsWith("sub:")));
});

Deno.test("rule b: an issue that is already published shows what was published, and says so", async () => {
  const w = world();
  w.rows.set(49, draftRow(WRITER_ISSUE.replace("Trust me on this one.", "LATEREDIT."), {
    status: "sent",
    published_at: "2026-12-04T13:00:00Z",
    published_markdown: WRITER_ISSUE.replace("Trust me on this one.", "PUBLISHEDTEXT."),
  }));
  const page = html(await ask(w, { preview: token() }));
  assert.ok(page.includes("PUBLISHEDTEXT."));
  assert.ok(!page.includes("LATEREDIT."));
  assert.ok(page.includes("PRIVATE PREVIEW. This issue is already published."));
  assert.ok(page.includes(`stops working on Thursday, December 24, 2026. ${SAMPLES}</div>`));
  assert.ok(!page.includes("it is not published") && !page.includes("Private and not published"));
  // A draft row that somehow carries published text still shows the draft.
  w.rows.set(49, draftRow(WRITER_ISSUE.replace("Trust me on this one.", "DRAFTTEXT."), { published_markdown: WRITER_ISSUE.replace("Trust me on this one.", "OLDPUBLISHED.") }));
  const again = html(await ask(w, { preview: token() }));
  assert.ok(again.includes("DRAFTTEXT.") && !again.includes("OLDPUBLISHED."));
});

Deno.test("rule b: a preview link that does not work gets the expired page, never a redirect and never any text", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE.replace("TEASERMARK", "SECRETDRAFTTEXT")));
  w.rows.set(50, draftRow(FULL_ISSUE));
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  const refused: [string, Partial<Parameters<typeof resolveRead>[1]>][] = [
    ["expired", { preview: token(49, NOW - 1) }],
    ["too far ahead", { preview: token(49, NOW + 9 * DAY) }],
    ["another issue", { preview: token(50) }],
    ["another key", { preview: token(49, NOW + DAY, "another-secret-0123456789abcdef-xyz") }],
    ["edited", { preview: token().replace(/.$/, (c) => (c === "0" ? "1" : "0")) }],
    ["junk", { preview: "hello" }],
    ["blank spaces", { preview: "   " }],
    ["cut short", { preview: token().slice(0, 40) }],
  ];
  for (const [name, input] of refused) {
    // With and without a cookie, subscriber or stranger: the same page.
    for (const cookieToken of [undefined, "tok", "stranger"]) {
      const reply = await ask(w, { ...input, cookieToken });
      assert.deepEqual(reply, expired, `${name} / ${cookieToken}`);
      assert.ok(!html(reply).includes("SECRETDRAFTTEXT"), name);
    }
  }
  // A link that does not check out reads nothing from the database at all.
  assert.deepEqual(w.calls, []);
  // Previews switched off on the site: a link is never good, and says the same thing.
  w.deps.previewKey = "short";
  assert.deepEqual(await ask(w, { preview: token() }), expired);
  w.deps.previewKey = undefined;
  assert.deepEqual(await ask(w, { preview: token() }), expired);
  assert.deepEqual(w.calls, []);
});

Deno.test("rule b: a link that is empty, missing or null counts as no link: the old behaviour", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  for (const preview of ["", null, undefined]) {
    // Not published, with a cookie: the archive. Without a cookie: the old issue page.
    assert.deepEqual(await ask(w, { preview, cookieToken: "tok" }), go("/newsletter"), String(preview));
    assert.deepEqual(await ask(w, { preview }), go("/newsletter/49"), String(preview));
  }
});

Deno.test("rule b: no row for a valid preview is the expired page too, even if the issue is published", async () => {
  const w = world();
  assert.deepEqual(await ask(w, { preview: token() }), expired);
  assert.deepEqual(w.calls, ["row:49"]);
  // Published after all, and the reader is a subscriber: a link that was given and does not open still says so.
  publish(w, WRITER_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  assert.deepEqual(await ask(w, { preview: token(), cookieToken: "tok" }), expired);
  assert.ok(!w.calls.includes("published") && !w.calls.some((call) => call.startsWith("sub:")));
  // Without the link, that same subscriber reads the page as ever.
  assert.ok(html(await ask(w, { cookieToken: "tok" })).includes(`${SITE}/unsubscribe?token=tok`));
});

Deno.test("the expired page is small, friendly, plain, and holds nothing but its own words", () => {
  const page = expiredPreviewPage(SITE);
  // Item A: the tab, the words and the button.
  assert.ok(page.includes("<title>Preview link expired | Tampa Pulse</title>"));
  assert.equal(count(page, "<title>"), 1);
  assert.ok(page.includes(">Preview link expired</h1>"));
  assert.equal(count(page, EXPIRED_SENTENCE), 1);
  assert.ok(page.includes(`>${EXPIRED_SENTENCE}</p>`));
  assert.ok(!/[\u2013\u2014]/.test(EXPIRED_SENTENCE));
  // The old, shorter sentence and the old button are gone.
  assert.ok(!page.includes("Open HQ and send yourself") && !page.includes("Go to Tampa Pulse"));
  // A way home, on this site, that says what it is: the public website, not HQ.
  assert.ok(page.includes(`<a href="${SITE}"`) && page.includes(">Visit the Tampa Pulse website</a>"));
  assert.equal(count(page, "<a "), 1);
  // And quieter than the orange pill it was: outlined, smaller, no orange fill. (The orange is only the header band.)
  const link = page.match(/<a href="[^"]*" style="([^"]*)">Visit the Tampa Pulse website<\/a>/)![1];
  assert.match(link, /border: 2px solid #14182B;/);
  assert.ok(!/background/.test(link) && !link.includes("#FF5A36"), link);
  const px = Number(link.match(/font-size: (\d+)px/)![1]);
  assert.ok(px >= 14 && px < 17, `the link is ${px}px, the sentence above it is 17px`);
  assert.equal(count(page, "#FF5A36"), 1);
  assert.ok(page.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.ok(page.includes('<meta name="viewport" content="width=device-width, initial-scale=1.0">'));
  // The site's cream and orange.
  assert.ok(page.includes("background: #FFF4E6") && page.includes("#FF5A36"));
  // Nothing that needs a script, a form or another site; no dashes.
  assert.ok(!/<script|<form|<iframe|<img|<link|http:\/\//i.test(page));
  assert.ok(!/[\u2013\u2014]/.test(page));
  assert.equal(count(page, "<html"), 1);
  assert.equal(count(page, "</html>"), 1);
  // The address of the site is text in an attribute: it cannot close it.
  const odd = expiredPreviewPage(`${SITE}/"><script>alert(1)</script>`);
  assert.ok(!/<script/i.test(odd));
  assert.ok(odd.includes(`href="${SITE}/&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"`));
  // It does not depend on anything but the address of the site.
  assert.equal(expiredPreviewPage(SITE), page);
});

Deno.test("a mock issue never shows, not even with a valid preview", async () => {
  const mistyped = [
    MOCK_ISSUE,
    MOCK_ISSUE.replace(/\n/g, "\r\n"),
    WRITER_ISSUE.replace("# Tampa Pulse\n", "# Tampa Pulse\n#### mock issue\n"),
    WRITER_ISSUE.replace("# Tampa Pulse\n", "# Tampa Pulse\n**MOCK ISSUE**\n"),
    WRITER_ISSUE.replace("## The Bay, Simplified", "## The Bay, Simplified (mock issue)"),
  ];
  for (const markdown of mistyped) {
    const w = world();
    w.rows.set(49, draftRow(markdown));
    // The expired page, which holds nothing of the issue.
    assert.deepEqual(await ask(w, { preview: token() }), expired, markdown.slice(0, 80));
    // Nor with the text only in the published copy, or only in the draft copy.
    w.rows.set(49, draftRow(WRITER_ISSUE, { status: "sent", published_markdown: markdown }));
    assert.deepEqual(await ask(w, { preview: token() }), expired);
    w.rows.set(49, draftRow(markdown, { status: "sent", published_markdown: WRITER_ISSUE }));
    assert.deepEqual(await ask(w, { preview: token() }), expired);
  }
  // A word further down the text does not make a mock.
  const w = world();
  w.rows.set(49, draftRow(WRITER_ISSUE.replace("Trust me on this one.", "A mock issue of a band.")));
  assert.ok(html(await ask(w, { preview: token() })).includes("A mock issue of a band."));
});

Deno.test("rule c: an issue that is not published goes to the archive, even for a subscriber", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  publish(w, FULL_ISSUE, 48);
  assert.deepEqual(await ask(w, { cookieToken: "tok" }), go("/newsletter"));
  assert.deepEqual(await ask(w, { cookieToken: "tok", issueNumber: 50 }), go("/newsletter"));
  // Item E: who the reader is comes first, then the list of published issues (only for a real subscriber).
  assert.deepEqual(w.calls, ["sub:tok", "published", "sub:tok", "published"]);
  // Somebody nobody knows is not even told whether the issue is published: they go to the old page, which sends them on.
  w.calls.length = 0;
  assert.deepEqual(await ask(w, { cookieToken: "nobody", issueNumber: 50 }), go("/newsletter/50"));
  assert.deepEqual(w.calls, ["sub:nobody"]);
});

Deno.test("rule d: a published issue without an active subscriber goes to the existing gate page", async () => {
  const w = world();
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  for (const cookieToken of [undefined, null, "", "stranger", "x".repeat(201), "x".repeat(100_000)]) {
    assert.deepEqual(await ask(w, { cookieToken }), go("/newsletter/49"), String(cookieToken).slice(0, 12));
  }
  // The database is only asked about tokens that could be one, and a token nobody owns gets no more than that.
  assert.deepEqual(w.calls, ["sub:stranger"]);
});

Deno.test("item E: the cookie's boundary is 200 characters: 200 asks who it is, 201 asks nothing at all", async () => {
  const w = world();
  publish(w, FULL_ISSUE);
  const at200 = "a".repeat(200);
  const at201 = "a".repeat(201);
  w.subscribers.set(at200, { id: "sub-200", referral_count: 5 });
  w.subscribers.set(at201, { id: "sub-201", referral_count: 5 });
  // Exactly 200: the subscriber is looked up and, being active, reads their page.
  const page = html(await ask(w, { cookieToken: at200 }));
  assert.ok(page.includes(`${SITE}?ref=sub-200`) && page.includes(`${SITE}/unsubscribe?token=${at200}"`));
  assert.deepEqual(w.calls, [`sub:${at200}`, "published"]);
  // 201: the gate, with zero reads of any kind, even though a subscriber with that very token exists.
  w.calls.length = 0;
  assert.deepEqual(await ask(w, { cookieToken: at201 }), go("/newsletter/49"));
  assert.deepEqual(w.calls, []);
  // The same on the whole request.
  assert.equal(redirect307(await handleRead(handle(w), { issueParam: "49", cookieToken: at201 })).location, "/newsletter/49");
  assert.deepEqual(w.calls, []);
  assert.ok(page200(await handleRead(handle(w), { issueParam: "49", cookieToken: at200 })).body.includes("sub-200"));
  assert.deepEqual(w.calls, [`sub:${at200}`, "published"]);
  // A cookie of 200 that nobody owns: asked about, then the gate, and the published issues are never read.
  w.calls.length = 0;
  assert.deepEqual(await ask(w, { cookieToken: "b".repeat(200) }), go("/newsletter/49"));
  assert.deepEqual(w.calls, [`sub:${"b".repeat(200)}`]);
});

Deno.test("item E: a cookie nobody owns reads nothing from the published issues, whatever the issue", async () => {
  const w = world();
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  for (const issueNumber of [49, 50, 1]) {
    // The gate for this very issue, and the old page decides the rest.
    assert.deepEqual(await ask(w, { issueNumber, cookieToken: "unknown" }), go(`/newsletter/${issueNumber}`));
    assert.ok(!w.calls.includes("published"), `issue ${issueNumber}: the list of published issues was read for an unknown token`);
  }
  assert.deepEqual(w.calls, ["sub:unknown", "sub:unknown", "sub:unknown"]);
  // Through the whole request too.
  w.calls.length = 0;
  for (const issueParam of ["49", "50"]) {
    assert.equal(redirect307(await handleRead(handle(w), { issueParam, cookieToken: "unknown" })).location, `/newsletter/${issueParam}`);
  }
  assert.deepEqual(w.calls, ["sub:unknown", "sub:unknown"]);
  // The old page for an issue nobody published sends the visitor on to the archive, so the visitor ends up in the
  // same place as before this change (which went to the archive at once). The old page is not changed by this feature.
  const old = read("site/app/newsletter/[issue]/page.tsx");
  assert.match(old, /const published = await getPublishedIssues\(\);\s*const row = published\.find\(\(p\) => p\.issue_number === issueNumber\);[^]*?if \(!row\) redirect\("\/newsletter"\);/);
  // An active subscriber on an issue nobody published still goes straight to the archive, as before.
  w.calls.length = 0;
  assert.deepEqual(await ask(w, { issueNumber: 50, cookieToken: "tok" }), go("/newsletter"));
  assert.deepEqual(w.calls, ["sub:tok", "published"]);
});

Deno.test("item E: a subscriber is looked up before the list of issues, and a lookup that fails still ends at the gate", async () => {
  const order: string[] = [];
  const w = world();
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  const getPublished = w.deps.getPublished;
  const findSubscriber = w.deps.findSubscriber;
  w.deps.getPublished = async () => (order.push("published"), await getPublished());
  w.deps.findSubscriber = async (t) => (order.push("subscriber"), await findSubscriber(t));
  html(await ask(w, { cookieToken: "tok" }));
  assert.deepEqual(order, ["subscriber", "published"]);
  // The lookup throws: the gate, and the list is not read.
  order.length = 0;
  w.deps.findSubscriber = async () => {
    order.push("subscriber");
    throw new Error("down");
  };
  assert.deepEqual(await quiet(() => ask(w, { cookieToken: "tok" })), go("/newsletter/49"));
  assert.deepEqual(order, ["subscriber"]);
});

Deno.test("no valid preview and no cookie: straight to the issue's own page, without reading the list of published issues", async () => {
  const w = world();
  publish(w, FULL_ISSUE);
  w.rows.set(49, draftRow(FULL_ISSUE));
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  // Nothing to look up for these: no cookie, an empty one, one too long to be a token.
  for (const cookieToken of [undefined, null, "", "x".repeat(201), "x".repeat(100_000)]) {
    assert.deepEqual(await ask(w, { cookieToken }), go("/newsletter/49"), String(cookieToken).slice(0, 12));
    assert.deepEqual(await ask(w, { cookieToken, preview: "" }), go("/newsletter/49"));
    assert.deepEqual(await ask(w, { cookieToken, preview: null }), go("/newsletter/49"));
  }
  // The same through the whole request, on an issue that is not published either.
  for (const issueParam of ["49", "50"]) {
    const reply = await handleRead(handle(w), { issueParam });
    assert.equal(reply.status, 307);
    assert.equal((reply as { location: string }).location, `/newsletter/${issueParam}`);
  }
  assert.deepEqual(w.calls, [], "the database was read for a visitor with no cookie");
  // A plausible cookie asks who the subscriber is, and when nobody owns it that is all that is read.
  assert.deepEqual(await ask(w, { cookieToken: "stranger" }), go("/newsletter/49"));
  assert.deepEqual(w.calls, ["sub:stranger"]);
});

Deno.test("rule e: an active subscriber reads the published issue with their own values", async () => {
  const w = world();
  publish(w, FULL_ISSUE);
  // The draft row has other text: it is not what a subscriber is shown.
  w.rows.set(49, draftRow(FULL_ISSUE.replace("TEASERMARK", "DRAFTONLY")));
  w.subscribers.set("tok-abc", { id: "sub-77", referral_count: 3 });
  const page = html(await ask(w, { cookieToken: "tok-abc" }));
  for (const mark of ["TEASERMARK", "RECAPMARK", "NEWTOWNMARK", "UPCOMINGMARK", "photo-three"]) assert.ok(page.includes(mark), mark);
  assert.ok(!page.includes("DRAFTONLY"));
  assert.ok(page.includes(`${SITE}/unsubscribe?token=tok-abc`));
  assert.ok(page.includes(`${SITE}?ref=sub-77`));
  assert.ok(page.includes("You have <strong>3</strong> referrals."));
  assert.ok(!page.includes("test-preview-token") && !page.includes("sample-subscriber-id"));
  // No preview bar for a subscriber.
  assert.ok(!page.includes("PREVIEW") && !page.includes('role="note"'));
  assert.ok(!w.calls.includes("row:49"));

  // A missing count is none; one is singular.
  w.subscribers.set("tok-abc", { id: "sub-77", referral_count: null });
  assert.ok(html(await ask(w, { cookieToken: "tok-abc" })).includes("You have <strong>0</strong> referrals."));
  w.subscribers.set("tok-abc", { id: "sub-77", referral_count: 1 });
  assert.ok(html(await ask(w, { cookieToken: "tok-abc" })).includes("You have <strong>1</strong> referral. "));
});

Deno.test("rule e: a token with odd characters cannot break out of the unsubscribe link", async () => {
  const w = world();
  publish(w, WRITER_ISSUE);
  const odd = `a"b<c>&d e`;
  w.subscribers.set(odd, { id: "sub-1", referral_count: 0 });
  const page = html(await ask(w, { cookieToken: odd }));
  assert.ok(page.includes(`${SITE}/unsubscribe?token=${encodeURIComponent(odd)}"`));
  assert.ok(!page.includes(`a"b<c>`));
});

// The two rules the web page adds to the email's head, word for word as asked, then the three of the reading-progress bar
// (its box, its fill, and the printout rule), which sit after them in the same block.
const WEB_CSS = [
  '@media (min-width:640px){ table[bgcolor="#E9E3DA"] > tbody > tr > td > table { box-shadow:0 12px 40px rgba(20,24,43,.18); margin:24px auto 48px !important; } }',
  'table[bgcolor="#E9E3DA"] > tbody > tr > td > table > tbody > tr:last-child > td > div > p:last-child > a { display:inline-block; padding:12px 8px; }',
  "#tp-read-progress { position:fixed; top:0; left:0; width:100%; height:4px; z-index:2147483647; pointer-events:none; visibility:hidden; background:rgba(20,24,43,.16); }",
  "#tp-read-fill { width:100%; height:100%; background:#B93417; transform:scaleX(0); transform-origin:0 50%; will-change:transform; }",
  "@media print { #tp-read-progress { display:none !important; } }",
];
const WEB_STYLE_BLOCK = `  <style>\n${WEB_CSS.join("\n")}\n</style>\n</head>`;
const TITLE_49 = "Tampa Pulse Issue #49, December 04th to December 10th, 2026";

Deno.test("the subscriber's page and the preview page are the email layout plus a few small changes", async () => {
  const built = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown: FULL_ISSUE }, SITE);
  const w = world();
  publish(w, FULL_ISSUE);
  w.rows.set(49, draftRow(FULL_ISSUE));
  w.subscribers.set("sub-token", { id: "sub-id", referral_count: 3 });
  const plain = renderFullIssueHTML(built.parsed, SITE, `${SITE}/unsubscribe?token=sub-token`, 49, "sub-token", "sub-id", 3);

  // The changes, taken off again: the robots line, the title, the web-only styles, the reading-progress bar with its script
  // (and, for a preview, its bar, its end note and the "Draft: " at the start of the title).
  const undress = (page: string, titleStart = "") => {
    assert.equal(count(page, WEB_STYLE_BLOCK), 1, "the web styles are in the head once, as the last thing before </head>");
    assert.equal(count(page, READ_PROGRESS_HTML), 1, "the progress bar and its script are in the page once");
    return page
      .replace('\n  <meta name="robots" content="noindex, nofollow">', "")
      .replace(`<title>${titleStart}${TITLE_49}</title>`, "<title>Issue #49</title>")
      .replace(WEB_STYLE_BLOCK, "</head>")
      .replace(READ_PROGRESS_HTML, "");
  };
  const theirs = html(await ask(w, { cookieToken: "sub-token" }));
  assert.equal(undress(theirs), plain);
  assert.notEqual(theirs, plain);
  // The subscriber's page has no bar, no end note and the plain title.
  assert.ok(!theirs.includes('role="note"') && !theirs.includes("End of preview") && !theirs.includes("Draft:"));
  assert.ok(theirs.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.equal(count(theirs, "<title>"), 1);
  assert.ok(theirs.includes(`<title>${TITLE_49}</title>`));
  assert.ok(theirs.indexOf('name="robots"') < theirs.indexOf("<title>"));
  assert.ok(theirs.indexOf('name="robots"') > theirs.indexOf("<head>"));
  // The web styles come after the email's own style block, inside the head.
  assert.ok(theirs.indexOf(WEB_STYLE_BLOCK) > theirs.indexOf("</style>"));
  assert.ok(theirs.indexOf(WEB_STYLE_BLOCK) < theirs.indexOf("<body>"));

  // The preview: the same, with sample values, and one bar.
  const sample = renderFullIssueHTML(built.parsed, SITE, `${SITE}/unsubscribe?token=test-preview-token`, 49, "test-preview-token", "sample-subscriber-id", 2);
  const preview = html(await ask(w, { preview: token() }));
  const withoutBar = undress(preview, "Draft: ")
    .replace(/<body>\n<div role="note"[^>]*>[^<]*<\/div>/, "<body>")
    .replace(END_NOTE_HTML, "</body>");
  assert.equal(withoutBar, sample);
});

Deno.test("what the issue says cannot add markup, and dollar signs survive", async () => {
  const w = world();
  const hostile = FULL_ISSUE.replace(
    "Trust me on this one.",
    () => `Cost: $& $' $1 $$ <script>alert(1)</script> <img src=x onerror=y> "q" & Co`,
  );
  w.rows.set(49, draftRow(hostile));
  const page = html(await ask(w, { preview: token() }));
  assert.ok(page.includes("Cost: $&amp; $&#39; $1 $$ &lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=y&gt; &quot;q&quot; &amp; Co"));
  // The one script on the page is the progress bar's, put in by the page wrapper; nothing the issue says adds another.
  assert.equal(count(page, "<script"), 1);
  assert.equal(count(page, READ_PROGRESS_HTML), 1);
  assert.ok(!/<img src=x/.test(page));
  // Two <style> blocks: the email's own, and the web page's rules (the two as asked, and the progress bar's). No other head element is added.
  assert.equal(count(page, "<style>"), 2);
  assert.equal(count(page, "<title>"), 1);
  assert.equal(count(page, 'name="robots"'), 1);
});

Deno.test("the title, the robots line and the bar are written with function replacements and escaped", () => {
  const shell = `<!DOCTYPE html><html><head>\n  <title>Issue #49</title></head><body><p>$& $1 $' $$ x</p></body></html>`;
  const hostile = `A $& B $1 $' $$ <script>x</script> "q"`;
  const out = wrapReadPage(shell, { title: hostile, bar: `<div>${hostile}</div>` });
  // Title: text, escaped, with every dollar sign kept as typed.
  assert.ok(out.includes(`<title>A $&amp; B $1 $&#39; $$ &lt;script&gt;x&lt;/script&gt; &quot;q&quot;</title>`));
  assert.ok(!out.includes("<title>Issue #49</title>"));
  // The bar comes in as given (it is built, and escaped, by the page), dollar signs and all.
  assert.ok(out.includes(`<body><div>${hostile}</div><p>$& $1 $' $$ x</p>`));
  assert.ok(out.includes(`<head>\n  <meta name="robots" content="noindex, nofollow">\n  <title>`));
  // No bar, no change after <body>.
  assert.ok(wrapReadPage(shell, { title: "T" }).includes("<body><p>"));
  // The web styles: both rules, once, written as asked (a "$" in the selector is not a replacement pattern), last in the head.
  assert.equal(count(out, "<style>"), 1);
  assert.ok(out.includes(WEB_CSS[0]) && out.includes(WEB_CSS[1]));
  assert.ok(out.includes(`</title>${WEB_STYLE_BLOCK}`));
  assert.ok(out.indexOf("<style>") < out.indexOf("</head>"));
  assert.ok(!/[\u2013\u2014]/.test(WEB_CSS.join("")));
  // An end note goes in just before the closing body tag, as given (dollar signs and all), and only when asked for.
  const ended = wrapReadPage(shell, { title: "T", end: `<p>END $& $1 $' $$</p>` });
  assert.ok(ended.includes(`<p>$& $1 $' $$ x</p><p>END $& $1 $' $$</p>\n</body></html>`));
  assert.equal(count(ended, "END"), 1);
  assert.equal(wrapReadPage(shell, { title: "T" }).includes("END"), false);
  // With a bar too: the bar after <body>, the note before </body>, nothing else moved.
  const both = wrapReadPage(shell, { title: "T", bar: "<div>BAR</div>", end: "<p>END</p>" });
  assert.ok(both.includes("<body><div>BAR</div><p>$& $1 $' $$ x</p><p>END</p>\n</body></html>"));
  // No closing body tag: the note is added at the end rather than lost.
  assert.ok(wrapReadPage("<html><head></head><body><p>x</p>", { title: "T", end: "<p>END</p>" }).endsWith("<p>x</p>\n<p>END</p>"));
});

Deno.test("item C: the tap area rule finds the footer links by where they sit, whatever the site address looks like", () => {
  // The rule is: column table > last row > its div > the LAST paragraph > links. Check that the email's markup really has
  // that shape: the column table inside the page's outer table, the footer as its last row, the links in the last paragraph.
  // (The browser side of this, 4 drafts at 4 widths, is measured in headless Edge, not here.)
  const rule = WEB_CSS[1];
  assert.equal(rule.split(" { ")[0], 'table[bgcolor="#E9E3DA"] > tbody > tr > td > table > tbody > tr:last-child > td > div > p:last-child > a');
  assert.ok(!/href/.test(rule), "the rule must not look at any address");
  for (const site of ["https://www.mytampapulse.com", "https://mytampapulse.com", "https://mytampapulse.com/", "http://localhost:3999", "https://staging.example.org/some/path"]) {
    for (const markdown of [FULL_ISSUE, WRITER_ISSUE]) {
      const parsed = parseIssue(49, markdown);
      const full = renderFullIssueHTML(parsed, site, `${site}/unsubscribe?token=t`, 49, "t", "s", 1);
      assert.match(full, /<table [^>]*bgcolor="#E9E3DA"[^>]*><tr><td align="center" style="padding: 0;">\s*(?:<!--[^]*?-->\s*)?<table [^>]*bgcolor="#ffffff"[^>]*max-width: 600px/, site);
      // The last row of the column is the footer: a div with the closing paragraph, then the paragraph with the three links.
      const lastRow = full.slice(full.lastIndexOf("<tr>"));
      // (No paragraph inside a paragraph, and exactly two paragraphs in the div: the closing lines, then the links.)
      const footer = lastRow.match(/^<tr><td [^>]*><div style="text-align: center;">\s*<p [^>]*>(?:(?!<\/?p[\s>])[^])*<\/p>\s*<p [^>]*>((?:(?!<\/?p[\s>])[^])*)<\/p>\s*<\/div><\/td><\/tr>\s*<\/table>/);
      assert.ok(footer, `${site}: the footer is not the last row, with the links in its last paragraph`);
      const anchors = [...footer![1].matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[2], m[1]]);
      assert.deepEqual(anchors.map((a) => a[0]), ["Website", "Instagram", "Unsubscribe"], site);
      assert.equal(anchors[0][1], site);
      assert.equal(anchors[2][1], `${site}/unsubscribe?token=t`);
      assert.equal(count(footer![1], "<a "), 3);
      // Nothing after the footer paragraph can be taken for "the last paragraph": it is the only last-child paragraph in that row.
      assert.equal(count(lastRow.slice(0, lastRow.indexOf("</table>")), "<tr>"), 1);
    }
  }
});

Deno.test("item B: every preview ends with a small centred note, and the subscriber's page has none", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  // A draft, and an issue that is already published: both bars, both end notes.
  const draftPage = html(await ask(w, { preview: token() }));
  w.rows.set(49, draftRow(WRITER_ISSUE, { status: "sent", published_markdown: WRITER_ISSUE, published_at: "2026-12-04T13:00:00Z" }));
  const livePage = html(await ask(w, { preview: token() }));
  for (const [name, page] of [["draft", draftPage], ["published", livePage]] as const) {
    assert.equal(count(page, END_NOTE), 1, name);
    assert.equal(count(page, "End of preview"), 1, name);
    // Just before </body>, the last thing on the page, after the whole email layout.
    const found = page.match(END_NOTE_HTML);
    assert.ok(found, `${name}: the note is not the last thing before the closing body tag`);
    assert.ok(page.endsWith(`${found![0]}\n</html>`), name);
    assert.ok(page.indexOf(END_NOTE) > page.lastIndexOf("</table>"), `${name}: the note is not below the layout`);
    // 14px, a muted ink colour, 20px above and below, never wider than 600px, centred; no background of its own.
    const style = found![1];
    assert.match(style, /font-size: 14px;/);
    assert.match(style, /color: #5A6072;/);
    assert.match(style, /padding: 20px 16px;/);
    assert.match(style, /max-width: 600px;/);
    assert.match(style, /margin: 0 auto;/);
    assert.match(style, /text-align: center;/);
    assert.ok(!/background/.test(style) && !/position:/.test(style), style);
    // Plain words, no dashes, and one bar only.
    assert.ok(!/[\u2013\u2014]/.test(END_NOTE));
    assert.equal(count(page, 'role="note"'), 1, name);
  }
  // The same words in both bars' last sentence, once each, below the issue's own header.
  assert.equal(count(draftPage, SAMPLES), 1);
  assert.equal(count(livePage, SAMPLES), 1);
  // The subscriber's view: none of it, and it ends as the email layout does.
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  const mine = html(await ask(w, { cookieToken: "tok" }));
  assert.ok(!mine.includes("End of preview") && !mine.includes("samples.") && !mine.includes('role="note"'));
  assert.ok(mine.endsWith("</table>\n</body>\n</html>"));
});

Deno.test("item B: the draft preview's tab says Draft, the published preview's tab and the subscriber's tab do not", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  const tab = (page: string) => page.match(/<title>([^<]*)<\/title>/)![1];
  assert.equal(tab(html(await ask(w, { preview: token() }))), `Draft: ${TITLE_49}`);
  // Everything the title already did stays: escaping, hyphens for long dashes, one title only.
  w.rows.set(49, draftRow(FULL_ISSUE.replace("### December 04th to December 10th, 2026", `### December 04th \u2013 <b>10th</b> & "Co", 2026`)));
  const odd = html(await ask(w, { preview: token() }));
  assert.equal(tab(odd), "Draft: Tampa Pulse Issue #49, December 04th - &lt;b&gt;10th&lt;/b&gt; &amp; &quot;Co&quot;, 2026");
  assert.equal(count(odd, "<title>"), 1);
  // A published issue (the PRIVATE PREVIEW bar) and a subscriber: the plain title, as before.
  w.rows.set(49, draftRow(FULL_ISSUE, { status: "sent", published_markdown: FULL_ISSUE, published_at: "2026-12-04T13:00:00Z" }));
  assert.equal(tab(html(await ask(w, { preview: token() }))), TITLE_49);
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  assert.equal(tab(html(await ask(w, { cookieToken: "tok" }))), TITLE_49);
});

Deno.test("item B: the PRIVATE PREVIEW bar keeps its own true words, ends with the same sentence and balances its lines like the draft bar", async () => {
  const w = world();
  w.rows.set(49, draftRow(WRITER_ISSUE, { status: "sent", published_markdown: WRITER_ISSUE, published_at: "2026-12-04T13:00:00Z" }));
  const live = html(await ask(w, { preview: token() }));
  const bar = live.match(/<div role="note" style="([^"]*)">([^<]*)<\/div>/)!;
  assert.equal(bar[2], `PRIVATE PREVIEW. This issue is already published. This link is a private preview and stops working on Thursday, December 24, 2026. ${SAMPLES}`);
  assert.match(bar[1], /text-wrap:\s*balance;/);
  assert.match(bar[1], /font-size: 14px;/);
  assert.match(bar[1], /font-weight: 700;/);
  w.rows.set(49, draftRow(WRITER_ISSUE));
  const draft = html(await ask(w, { preview: token() }));
  const draftStyle = draft.match(/<div role="note" style="([^"]*)"/)![1];
  assert.equal(draftStyle, bar[1], "both bars look the same");
  // Both end with the very same sentence.
  assert.ok(bar[2].endsWith(SAMPLES) && draft.includes(`${SAMPLES}</div>`));
});

Deno.test("the tab title is the issue number and the issue's own date line, with long dashes turned into hyphens and everything escaped", async () => {
  const w = world();
  const withDate = (line: string) => FULL_ISSUE.replace("### December 04th to December 10th, 2026", line);
  const title = async (markdown: string) => {
    w.rows.set(49, draftRow(markdown));
    return html(await ask(w, { preview: token() })).match(/<title>([^<]*)<\/title>/)![1];
  };
  // A draft preview's tab starts with "Draft: " (item B); the rest is the title the page always had.
  assert.equal(await title(FULL_ISSUE), "Draft: Tampa Pulse Issue #49, December 04th to December 10th, 2026");
  assert.equal(await title(withDate("### December 17th to December 23rd, 2026")), "Draft: Tampa Pulse Issue #49, December 17th to December 23rd, 2026");
  // A long dash in the date line is a hyphen in the title (the words this page adds have none).
  assert.equal(await title(withDate("### December 04th \u2013 December 10th, 2026")), "Draft: Tampa Pulse Issue #49, December 04th - December 10th, 2026");
  assert.equal(await title(withDate("### December 04th \u2014 10th, 2026")), "Draft: Tampa Pulse Issue #49, December 04th - 10th, 2026");
  // Text in the date line is text, not markup.
  assert.equal(await title(withDate(`### December 04th to <b>10th</b> & "Co", 2026`)), "Draft: Tampa Pulse Issue #49, December 04th to &lt;b&gt;10th&lt;/b&gt; &amp; &quot;Co&quot;, 2026");
  // The subscriber's tab is the plain title, and no title ever has a bar or a long dash.
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  assert.ok(html(await ask(w, { cookieToken: "tok" })).includes(`<title>${TITLE_49}</title>`));
  assert.ok(!/[\u2013\u2014]/.test(TITLE_49));
});

Deno.test("the bar holds only its own words and a date, whatever the header of the issue says", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE.replace("## The Bay, Simplified", `## The Bay <b>x</b> "q" & Co`)));
  const page = html(await ask(w, { preview: token() }));
  const bar = page.match(/<div role="note"[^>]*>([^<]*)<\/div>/)![1];
  assert.equal(bar, draftBar("Thursday, December 24, 2026"));
  assert.ok(page.includes("The Bay &lt;b&gt;x&lt;/b&gt; &quot;q&quot; &amp; Co"));
  assert.ok(!page.includes("<b>x</b>"));
});

Deno.test("trouble anywhere sends a reader to the old page, never an error (and a preview link to the expired page, never a redirect)", async () => {
  // The database throws on the row. With a link that was given: the expired page (item D), and the log says why.
  const a = world();
  a.deps.getRow = async () => {
    throw new Error("connection reset by 10.0.0.5 with secret-detail");
  };
  assert.deepEqual(await quiet(() => ask(a, { preview: token() })), expired);

  // On the list of published issues, and on the subscriber.
  const b = world();
  b.subscribers.set("tok", { id: "s", referral_count: 0 });
  b.deps.getPublished = async () => {
    throw new Error("down");
  };
  assert.deepEqual(await quiet(() => ask(b, { cookieToken: "tok" })), go("/newsletter/49"));
  const c = world();
  publish(c, FULL_ISSUE);
  c.deps.findSubscriber = async () => {
    throw new Error("down");
  };
  assert.deepEqual(await quiet(() => ask(c, { cookieToken: "tok" })), go("/newsletter/49"));

  // Text that cannot be made into a page (no dates, or not an issue at all).
  for (const bad of ["nothing here", "", "# Tampa Pulse\n", FULL_ISSUE.replace(/### December[^\n]*\n/, "")]) {
    const d = world();
    d.rows.set(49, draftRow(bad));
    // A good link on such a draft: the expired page, no redirect and none of the text (item D).
    assert.deepEqual(await quiet(() => ask(d, { preview: token() })), expired, JSON.stringify(bad.slice(0, 30)));
    assert.deepEqual(await quiet(() => ask(d, { preview: token(), cookieToken: "tok" })), expired);
    // Without a link there is nothing to show and nobody to send a page to: the old page, as before.
    assert.deepEqual(await quiet(() => ask(d, { cookieToken: "tok" })), go("/newsletter/49"));
    const e = world();
    publish(e, bad);
    e.subscribers.set("tok", { id: "s", referral_count: 0 });
    assert.deepEqual(await quiet(() => ask(e, { cookieToken: "tok" })), go("/newsletter/49"), JSON.stringify(bad.slice(0, 30)));
    // A link on an issue that is published with such text: the expired page as well.
    assert.deepEqual(await quiet(() => ask(e, { preview: token(), cookieToken: "tok" })), expired);
  }
  // The log says what happened without the page text, for the link case too.
  const messages: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void messages.push(args.map(String).join(" "));
  try {
    await ask(a, { preview: token() });
  } finally {
    console.error = original;
  }
  assert.ok(messages.length >= 1);
  assert.ok(messages.some((line) => line.includes("Could not show issue 49")));
});

Deno.test("item D: a good preview link on a draft that cannot be made into a page (no date line) is the expired page, never a redirect and never draft text", async () => {
  const w = world();
  const noDate = FULL_ISSUE.replace(/### December[^\n]*\n/, "").replace("TEASERMARK", "SECRETDRAFTTEXT");
  w.rows.set(49, draftRow(noDate));
  // The page cannot be built (the log says so: the failure path ran, not the "link does not check out" path).
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  let reply: ReadResult;
  try {
    reply = await ask(w, { preview: token() });
  } finally {
    console.error = original;
  }
  assert.ok(logged.some((line) => line.includes("Could not show issue 49 in the browser") && line.includes("no date")), logged.join("|").slice(0, 200));
  assert.equal(reply.kind, "html");
  assert.equal(html(reply), expiredPreviewPage(SITE));
  assert.ok(!html(reply).includes("SECRETDRAFTTEXT"));
  assert.deepEqual(w.calls, ["row:49"]);
  // Through the whole request: a 200 with the private headers, not a 307.
  const whole = page200(await quiet(() => handleRead(handle(w), { issueParam: "49", pv: token() })));
  assert.equal(whole.body, expiredPreviewPage(SITE));
  assert.deepEqual(whole.headers, PRIVATE);
  // The same draft without a link still goes to the old page, as before.
  assert.equal(redirect307(await quiet(() => handleRead(handle(w), { issueParam: "49" }))).location, "/newsletter/49");
});

Deno.test("item D: whatever the address, the link, the cookie, the database or the clock, a given preview link is answered with a page, never a redirect", async () => {
  const boom = (): never => {
    throw new Error("boom with secret-detail");
  };
  const noDate = FULL_ISSUE.replace(/### December[^\n]*\n/, "");
  type Setup = (w: ReturnType<typeof world>, deps: HandleDeps) => void;
  const worlds: [string, Setup][] = [
    ["a good draft", (w) => w.rows.set(49, draftRow(FULL_ISSUE))],
    ["no such issue", () => {}],
    ["a draft with no date line", (w) => w.rows.set(49, draftRow(noDate))],
    ["text that is not an issue", (w) => w.rows.set(49, draftRow("nothing here"))],
    ["a practice copy", (w) => w.rows.set(49, draftRow(MOCK_ISSUE))],
    ["the row read fails", (w) => (w.deps.getRow = async () => boom())],
    ["the row read throws at once", (w) => (w.deps.getRow = boom)],
    ["the list of published issues fails", (w) => { w.rows.set(49, draftRow(FULL_ISSUE)); publish(w, FULL_ISSUE); w.deps.getPublished = async () => boom(); }],
    ["the subscriber lookup fails", (w) => { w.rows.set(49, draftRow(FULL_ISSUE)); publish(w, FULL_ISSUE); w.deps.findSubscriber = async () => boom(); }],
    ["published, with the draft too", (w) => { w.rows.set(49, draftRow(FULL_ISSUE)); publish(w, FULL_ISSUE); }],
  ];
  const clocks: [string, boolean][] = [["a working clock", true], ["a clock that fails", false]];
  const links: [string, string][] = [
    ["the good link", token()],
    ["a link that ran out", token(49, NOW - 1)],
    ["a link for another issue", token(50)],
    ["junk", "junk"],
    ["spaces", " "],
    ["a very long link", "x".repeat(5000)],
  ];
  let checked = 0;
  let opened = 0;
  const original = console.error;
  console.error = () => {};
  try {
    for (const issueParam of ["49", "049", "0", "abc", "", "50", "1e3", "9".repeat(15), "9".repeat(16), "4.9"]) {
      for (const [worldName, setup] of worlds) {
        for (const [clockName, clockWorks] of clocks) {
          for (const [linkName, pv] of links) {
            for (const cookieToken of [undefined, "tok", "x".repeat(300)]) {
              const w = world();
              w.subscribers.set("tok", { id: "s1", referral_count: 1 });
              const deps = handle(w);
              setup(w, deps);
              Object.assign(deps, { ...w.deps, now: clockWorks ? deps.now : boom });
              const reply = await handleRead(deps, { issueParam, cookieToken, pv });
              const name = `${issueParam} / ${worldName} / ${clockName} / ${linkName} / ${String(cookieToken).slice(0, 4)}`;
              assert.equal(reply.status, 200, name);
              assert.deepEqual(reply.headers, PRIVATE, name);
              const body = (reply as { body: string }).body;
              assert.ok(!body.includes("secret-detail") && !body.includes("at file:"), name);
              if (body === expiredPreviewPage(SITE)) {
                assert.ok(!body.includes("NEWTOWNMARK"), name);
              } else {
                // The only other page is the draft itself, and only for the good link on issue 49 with a working clock and a good draft.
                opened++;
                assert.ok(issueParam === "49" && linkName === "the good link" && clockWorks, name);
                assert.ok(worldName === "a good draft" || worldName === "published, with the draft too" || worldName === "the list of published issues fails" || worldName === "the subscriber lookup fails", name);
                assert.ok(body.includes("DRAFT PREVIEW.") && body.includes("NEWTOWNMARK"), name);
              }
              checked++;
            }
          }
        }
      }
    }
  } finally {
    console.error = original;
  }
  // 10 addresses x 10 worlds x 2 clocks x 6 links x 3 cookies: every case was really run.
  assert.equal(checked, 10 * worlds.length * clocks.length * links.length * 3);
  assert.ok(opened > 0, "the good link never opened the draft");
});

// ── The old output has not moved ─────────────────────────────────────

// Fingerprints of what the code made BEFORE this change (sha-256 of the HTML, and the approval hash).
// The real email's links now end in /read, so that one piece is put back before comparing.
const BEFORE: Record<string, { hash: string; preview: string; full: string; clip: string; testClip: string }> = {
  writer: {
    hash: "e0f40cac2f2dc93dcc5337474dbbd3495dff95c44ac97e2a0034fb750e40ae32",
    preview: "48d4cdb2006951bbbebaebeb6d5626d78e5640e25a7a80b0f2eb2cc0de4b0dec",
    full: "56ba98d1266e8ac09864891ad79acf07f224f4b94fad4c26befa5b9b41d42448",
    clip: "3ee5c31f5c457c77b4f9bb104b0a9b9ce3c04e9aa68972d87cb780622f79906e",
    testClip: "2f8a62b6017b44cc8d7307fe356c76f5669a8deb59ae8e21259dd0ad616af511",
  },
  full: {
    hash: "df14f0f547dc959a15a0704b6a7564dbbca54c7e88576e677d282652c16f2380",
    preview: "d4644c542246c52443ba1beef452c6cd83653805e408fed02ecd63b3ee314c57",
    full: "0d87548be6cfbe06140544baac5cd08e922e52f2983c50579fb6698c991cff1c",
    clip: "e7c9e8060aedf92eede03cc9728f907cd48a5d36eb38be0fdcce3aa79b76d1ef",
    testClip: "1674f4672a995192a136ba2ba1624a7f41fba236baa9bc03936629f01183905e",
  },
  mock: {
    hash: "e171cf5523d76f8314cc9679296e27273c68cda3c0a5d28f953d2318ef85cbb2",
    preview: "576a88139599078d71dfb6d51606649883ce52f48b01d14c9426ce966553747f",
    full: "aead0fdddf17c7cbe0d311793ac4c71f2cc0200eeb99af6778024ee5c1a6bd30",
    clip: "5aba6791f90628a18d78b310a9fc448ade8874b6dc88e41329d6668cd9a49342",
    testClip: "740201f6acdc623624138d10ceb38ed561efcfe8111cd6a8a7d7252cd8324411",
  },
};
const BEFORE_CLOSER = "82f5f62dd8d2ebff6a4b4c596e890def0010556a23a826fcfb331b57f433a9f7";

// The approval preview and its hash were changed ON PURPOSE (and nothing else above was): its text said the website shows the
// issue "in its own, plainer layout" and that the button opens a plainer website version. That is no longer true, the button
// opens this same bold layout at /newsletter/N/read, so those sentences were reworded. The old values stay in BEFORE above, because
// the test below puts the old words back and checks the old fingerprints come out again.
const AFTER: Record<string, { hash: string; preview: string }> = {
  writer: {
    hash: "dbdf09705c5e40a0b4f57308345396bec843327a40cbb2759e0ced562a77478e",
    preview: "c758085a07adab425ea9587c1a4aa49180019ec23704c50de21f52402e62465c",
  },
  full: {
    hash: "0442e79c95cecc6ff1ee1be572aa3c6250e25bf3b02229aaadd7769ed95d6554",
    preview: "9a96b708761f539ff983208afc193c7c58592eee7d856b1f0d617eb28c097483",
  },
  mock: {
    hash: "5a804430a7fee5e0a1b2ef1ed71e2df032f5cdaaec3f5f9aa0ad4473abef9d84",
    preview: "96812fb9f3474844145151f1ed482c716aa6bb4a1e087a08d4192b4e5b4fc734",
  },
};

Deno.test("byte for byte: the full issue and the emails are what they were before; the approval preview moved only as intended", async () => {
  const inputs: Record<string, string> = { writer: WRITER_ISSUE, full: FULL_ISSUE, mock: MOCK_ISSUE };
  for (const [name, markdown] of Object.entries(inputs)) {
    const built = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown }, SITE);
    const args = [built.parsed, SITE, `${SITE}/unsubscribe?token=sub-token`, 49, "sub-token", "sub-id", 3] as const;
    const before = BEFORE[name];
    // The preview and its hash are the new, deliberately reworded ones (see AFTER).
    assert.equal(built.hash, AFTER[name].hash, `${name}: the approval hash moved`);
    assert.equal(sha(built.previewHtml), AFTER[name].preview, `${name}: the preview moved`);
    assert.notEqual(built.hash, before.hash, `${name}: the reworded preview must change the hash`);
    assert.equal(sha(renderFullIssueHTML(...args)), before.full, `${name}: the full issue moved`);
    assert.equal(sha(String((built.parsed as { closer?: string }).closer ?? "")), BEFORE_CLOSER, `${name}: the goodbye moved`);
    // The real email and the test copy differ from before in the link target only.
    const back = (text: string) => text.replaceAll("&to=/newsletter/49/read", "&to=/newsletter/49");
    assert.equal(sha(back(renderNewsletterHTML(...args))), before.clip, `${name}: the email moved`);
    assert.equal(sha(back(renderNewsletterHTML(...args, { testCopy: true }))), before.testClip, `${name}: the test copy moved`);
    assert.ok(renderNewsletterHTML(...args).includes("&to=/newsletter/49/read"));
  }
});

// The sentences of the approval preview that were reworded, new then old, for issue 49.
const REWORDED = {
  mockLinks: [
    "would open the full issue in the reader's browser, in the same bold layout as the email, but a mock is never put online.",
    "would open the full issue on the website, but a mock is never put online.",
  ],
  realLinks: [
    "open the whole issue in the reader's browser, in the same bold layout as the email, at /newsletter/49/read. A subscriber can read it there once the issue is approved and goes online at the time you pick.",
    "open the full issue on the website, which goes online at the time you pick.",
  ],
  title: ["(readers get this same layout in their browser)", "(the website shows it in its own layout)"],
  note: [
    "A subscriber who taps Read the Full Issue gets this same text in this same bold layout, in their browser, once the issue is approved and online.",
    "It is the text a reader gets on the website after tapping Read the Full Issue, where it is set in the website's own, plainer layout.",
  ],
} as const;

Deno.test("the approval preview differs from the old one ONLY in the reworded sentences, and the old words give the old fingerprints back", async () => {
  const inputs: [string, string, (keyof typeof REWORDED)[]][] = [
    ["writer", WRITER_ISSUE, ["realLinks", "title", "note"]],
    ["full", FULL_ISSUE, ["realLinks", "title", "note"]],
    ["mock", MOCK_ISSUE, ["mockLinks"]],
  ];
  for (const [name, markdown, changed] of inputs) {
    const built = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown }, SITE);
    // Put the old words back, one reworded sentence at a time: each new sentence is in the preview exactly once.
    let old = built.previewHtml;
    for (const key of changed) {
      const [now, before] = REWORDED[key];
      assert.equal(count(old, now), 1, `${name}: ${key} is not in the preview exactly once`);
      old = old.split(now).join(before);
    }
    // What is left is byte for byte the old preview: same fingerprint, and the same approval hash computed from it.
    assert.equal(sha(old), BEFORE[name].preview, `${name}: something other than the reworded sentences changed`);
    const hashOfOld = sha(JSON.stringify(["tp-nl-v1", 49, "2026-12-04", markdown.replace(/\r\n/g, "\n"), built.subject, old]));
    assert.equal(hashOfOld, BEFORE[name].hash, `${name}: the old preview no longer gives the old hash`);
    // Line by line: only the lines that hold those sentences differ, and nothing was added or removed.
    const a = old.split("\n");
    const b = built.previewHtml.split("\n");
    assert.equal(a.length, b.length, `${name}: lines were added or removed`);
    assert.equal(a.filter((line, i) => line !== b[i]).length, changed.length, `${name}: wrong number of changed lines`);
    // The old, untrue wording is gone from the new preview.
    for (const key of changed) assert.equal(count(built.previewHtml, REWORDED[key][1]), 0, `${name}: old ${key} is still there`);
    assert.ok(!/plainer|in its own layout/.test(built.previewHtml), name);
    // And what the approver relies on is still there.
    assert.equal(count(built.previewHtml, `id="website-version"`), 1);
    assert.ok(built.previewHtml.includes(">Jump to the full issue</a> (the whole text, further down this page)"));
    assert.ok(!/[\u2013\u2014]/.test(changed.map((key) => REWORDED[key][0]).join("")));
    assert.ok(built.previewHtml.includes("Last day it can be sent: <strong>Sunday, December 6, 2026</strong>"));
    assert.ok(built.previewHtml.includes("First comes the email as it will arrive: a short clip of the issue (with sample referral and unsubscribe links)."));
  }
});

Deno.test("a hostile subscriber id, token and unsubscribe address cannot add markup to the full issue or to the email", () => {
  const hostile = `"><script>x</script>`;
  const escaped = `&quot;&gt;&lt;script&gt;x&lt;/script&gt;`;
  const parsed = parseIssue(49, FULL_ISSUE);
  const calm = "X";
  const calmUnsubscribe = `${SITE}/unsubscribe?token=${calm}`;
  const hostileUnsubscribe = `${SITE}/unsubscribe?token=${hostile}`;

  const pages: [string, string, string][] = [
    ["the full issue", renderFullIssueHTML(parsed, SITE, hostileUnsubscribe, 49, hostile, hostile, 1), renderFullIssueHTML(parsed, SITE, calmUnsubscribe, 49, calm, calm, 1)],
    ["the real email", renderNewsletterHTML(parsed, SITE, hostileUnsubscribe, 49, hostile, hostile, 1), renderNewsletterHTML(parsed, SITE, calmUnsubscribe, 49, calm, calm, 1)],
    [
      "the test copy",
      renderNewsletterHTML(parsed, SITE, hostileUnsubscribe, 49, hostile, hostile, 1, { testCopy: true }),
      renderNewsletterHTML(parsed, SITE, calmUnsubscribe, 49, calm, calm, 1, { testCopy: true }),
    ],
  ];
  for (const [name, bad, good] of pages) {
    // No tag of the attacker's, and no quote of the attacker's that is still a quote.
    assert.ok(!/<script/i.test(bad), `${name}: a script tag`);
    assert.ok(!bad.includes(hostile), `${name}: the raw text is in the page`);
    assert.ok(bad.includes(escaped), `${name}: the text is not there at all`);
    // The strongest check: the hostile text only ever shows up escaped, and with it swapped for a harmless
    // value the page is IDENTICAL to the page made from harmless values (nothing broke out of any attribute).
    assert.equal(bad.split(escaped).join(calm), good, `${name}: the structure of the page changed`);
    // All three places are covered: the sign-in link (token), the referral link (id) and the unsubscribe link.
    assert.ok(count(bad, escaped) >= 3, `${name}: only ${count(bad, escaped)} places`);
  }
  // Each of the three values on its own, in the places it goes.
  const only = (token: string, id: string, unsub: string) => ({
    clip: renderNewsletterHTML(parsed, SITE, unsub, 49, token, id, 1),
    full: renderFullIssueHTML(parsed, SITE, unsub, 49, token, id, 1),
  });
  const justToken = only(hostile, calm, calmUnsubscribe);
  assert.ok(justToken.clip.includes(`/api/auth/sub?token=${escaped}&to=/newsletter/49/read"`));
  assert.ok(!/<script/i.test(justToken.clip) && !/<script/i.test(justToken.full));
  const justId = only(calm, hostile, calmUnsubscribe);
  assert.ok(justId.full.includes(`href="${SITE}?ref=${escaped}"`));
  assert.ok(justId.full.includes(`word-break: break-all;">${SITE}?ref=${escaped}</p>`));
  assert.ok(!/<script/i.test(justId.full));
  const justUnsubscribe = only(calm, calm, hostileUnsubscribe);
  assert.ok(justUnsubscribe.full.includes(`<a href="${SITE}/unsubscribe?token=${escaped}"`));
  assert.ok(!/<script/i.test(justUnsubscribe.full) && !/<script/i.test(justUnsubscribe.clip));
  // Through the page itself (a hostile id from the database, and an odd token in the cookie).
  const wrapped = wrapReadPage(justId.full, { title: "T" });
  assert.ok(!/<script/i.test(wrapped));
});

Deno.test("parseIssue is what buildIssue makes its page from, goodbye included", async () => {
  const built = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown: WRITER_ISSUE }, SITE);
  assert.deepEqual(parseIssue(49, WRITER_ISSUE), built.parsed);
  assert.deepEqual(parseIssue(49, WRITER_ISSUE.replace(/\n/g, "\r\n")), built.parsed);
  assert.match(parseIssue(49, WRITER_ISSUE).closer ?? "", /Stop reading, start going\./);
});

// ── The test email ───────────────────────────────────────────────────

const READ = (pv: string) => `${SITE}/newsletter/49/read?pv=${pv}`;
const previewLinksIn = (mail: string) => [...mail.matchAll(/\/newsletter\/49\/read\?pv=([0-9]+\.[0-9a-f]{64})/g)].map((m) => m[1]);
const OLD_LINE = "TEST COPY: this button and every other link to the full issue open it only after you approve it. Until then they land on the archive page.";
const NEW_LINE = "TEST COPY: this button opens a private preview of the full issue in your browser. The link works for 7 days.";

Deno.test("a test copy with a key opens a private preview of the full issue, from every full-issue link", async () => {
  const ctx = await approvedDraft(2, FULL_ISSUE);
  const deps = { ...ctx.deps, previewKey: KEY };
  assert.deepEqual(await sendTest(deps, { id: "web-49", to: "founder@example.org" }), { state: "tested" });
  const [mail] = ctx.mailer.calls;
  assert.equal(mail.subject, "[TEST] Issue #49");

  // The same link in every place the clip opens the full issue.
  const links = count(mail.html, `class="cta-btn"`);
  assert.ok(links >= 15, `only ${links} links`);
  const found = previewLinksIn(mail.html);
  assert.equal(found.length, links);
  assert.equal(new Set(found).size, 1);
  const pv = found[0];
  assert.equal(count(mail.html, `<a href="${READ(pv)}" class="cta-btn"`), links);
  assert.ok(!mail.html.includes("/api/auth/sub"));
  assert.ok(!mail.html.includes("test-preview-token&to="));

  // It is signed for this issue, with the fake clock, and lasts exactly a week.
  assert.equal(verifyPreview(KEY, 49, pv, ctx.clock.t), true);
  assert.equal(pv.split(".")[0], String(ctx.clock.t + PREVIEW_MS));
  assert.equal(verifyPreview(KEY, 50, pv, ctx.clock.t), false);
  assert.equal(verifyPreview(KEY, 49, pv, ctx.clock.t + PREVIEW_MS + 1), false);

  // The line under the button says so, once, instead of the old one.
  assert.equal(count(mail.html, NEW_LINE), 1);
  assert.ok(NEW_LINE.includes(`${PREVIEW_DAYS} days`));
  assert.ok(!mail.html.includes(OLD_LINE) && !mail.html.includes("lands on the archive page"));
  assert.ok(!/[\u2013\u2014]/.test(NEW_LINE));
  // The rest is the test copy as before: the sample unsubscribe and referral link.
  assert.ok(mail.html.includes(`${SITE}/unsubscribe?token=test-preview-token`));
  assert.ok(mail.html.includes("?ref=sample-subscriber-id"));

  // Nothing was published, recorded or sent to anyone else.
  assert.equal(ctx.store.sends.size, 0);
  assert.equal(ctx.store.issues.get(49)!.status, "draft");
  assert.equal(ctx.store.issues.get(49)!.published_at, null);
  assert.equal(ctx.mailer.calls.length, 1);

  // And the link really does open the draft, whole.
  const w = world();
  w.rows.set(49, ctx.store.issues.get(49)!);
  const page = html(await ask(w, { preview: pv, nowMs: ctx.clock.t }));
  assert.ok(page.includes("DRAFT PREVIEW.") && page.includes("NEWTOWNMARK"));
});

Deno.test("a test copy without a usable key keeps the old link and the old words", async () => {
  for (const previewKey of [undefined, "", "   ", "x".repeat(31)]) {
    const ctx = await approvedDraft(1);
    assert.deepEqual(await sendTest({ ...ctx.deps, previewKey }, { id: "web-49", to: "founder@example.org" }), { state: "tested" });
    const [mail] = ctx.mailer.calls;
    assert.ok(mail.html.includes(`${SITE}/api/auth/sub?token=test-preview-token&to=/newsletter/49/read`), String(previewKey));
    assert.equal(count(mail.html, OLD_LINE), 1);
    assert.ok(!mail.html.includes("?pv=") && !mail.html.includes(NEW_LINE));
  }
});

Deno.test("a mock's test copy never gets a preview link, key or no key", async () => {
  const ctx = await approvedDraft(1, MOCK_ISSUE);
  assert.deepEqual(await sendTest({ ...ctx.deps, previewKey: KEY }, { id: "web-49", to: "founder@example.org" }), { state: "tested" });
  const [mail] = ctx.mailer.calls;
  assert.equal(mail.subject, "[TEST] [MOCK] Issue #49");
  assert.ok(!mail.html.includes("?pv=") && !mail.html.includes("/read?"));
  assert.ok(mail.html.includes("TEST COPY: this is a practice issue and is never put online, so this button will not open it."));
  assert.ok(!mail.html.includes(NEW_LINE) && !mail.html.includes(OLD_LINE));
  assert.ok(mail.html.includes(`${SITE}/api/auth/sub?token=test-preview-token&to=/newsletter/49/read`));
});

Deno.test("the real email never carries a preview link or the test words, with a key set or not", async () => {
  const ctx = await approvedDraft(3, FULL_ISSUE);
  const deps = { ...ctx.deps, previewKey: KEY };
  // A test copy goes first, as HQ does.
  assert.deepEqual(await sendTest(deps, { id: "web-49", to: "founder@example.org" }), { state: "tested" });
  ctx.mailer.delivered.length = 0;
  assert.equal((await sendIssue(deps, ctx.send)).state, "done");
  assert.equal(ctx.mailer.delivered.length, 3);
  for (const mail of ctx.mailer.delivered) {
    assert.ok(!mail.html.includes("pv=") && !mail.html.includes("TEST COPY") && !mail.html.includes("/read?"), mail.to);
    assert.equal(count(mail.html, `/api/auth/sub?token=`), count(mail.html, `class="cta-btn"`));
  }
  assert.ok(ctx.mailer.delivered[0].html.includes(`${SITE}/api/auth/sub?token=token-00001&to=/newsletter/49/read"`));
  // The page it opens: published, so this subscriber reads it, with their own token.
  const w = world();
  w.published.push({ issue_number: 49, issue_date: "2026-12-04", published_markdown: ctx.store.issues.get(49)!.published_markdown! });
  w.subscribers.set("token-00001", { id: "sub-00001", referral_count: 1 });
  const page = html(await ask(w, { cookieToken: "token-00001" }));
  assert.ok(page.includes("NEWTOWNMARK") && page.includes(`${SITE}/unsubscribe?token=token-00001`));
});

Deno.test("the approval preview and its hash are the same with or without a preview key", async () => {
  const without = await approvedDraft(3);
  const withKey = await approvedDraft(3);
  const keyed = { ...withKey.deps, previewKey: KEY };
  const a = (await currentDraft(without.deps))!;
  const b = (await currentDraft(keyed))!;
  assert.equal(b.html, a.html);
  assert.equal(b.hash, a.hash);
  assert.equal(b.hash, without.send.hash);
  assert.equal(sha(b.html), AFTER.writer.preview);
  assert.equal(b.hash, AFTER.writer.hash);
  assert.ok(!b.html.includes("pv=") && !b.html.includes("/read?") && !b.html.includes("TEST COPY"));
  // Sending a test copy in between changes nothing about what is approved.
  await sendTest(keyed, { id: "web-49", to: "founder@example.org" });
  const c = (await currentDraft(keyed))!;
  assert.equal(c.html, a.html);
  assert.equal(c.hash, a.hash);
  // And the approval still goes through with the key set.
  assert.equal((await sendIssue(keyed, withKey.send)).state, "done");
});

Deno.test("renderNewsletterHTML takes a preview link only for a test copy of a real issue", () => {
  const parsed = parseIssue(49, FULL_ISSUE);
  const mock = parseIssue(49, MOCK_ISSUE);
  const args = (p: typeof parsed) => [p, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0] as const;
  const url = `${SITE}/newsletter/49/read?pv=${token()}`;
  const link = (u: string) => `<a href="${u}" class="cta-btn"`;
  const normal = renderNewsletterHTML(...args(parsed));
  const links = count(normal, `class="cta-btn"`);

  // A test copy: the link everywhere, the new words.
  const test = renderNewsletterHTML(...args(parsed), { testCopy: true, fullIssueUrl: url });
  assert.equal(count(test, link(url)), links);
  assert.equal(count(test, `class="cta-btn"`), links);
  assert.ok(!test.includes("/api/auth/sub"));
  assert.equal(count(test, NEW_LINE), 1);
  // A real email ignores it, whatever is passed.
  assert.equal(renderNewsletterHTML(...args(parsed), { fullIssueUrl: url }), normal);
  assert.equal(renderNewsletterHTML(...args(parsed), { testCopy: false, fullIssueUrl: url }), normal);
  // Nothing given: the old test copy.
  assert.ok(renderNewsletterHTML(...args(parsed), { testCopy: true }).includes(OLD_LINE));
  assert.equal(renderNewsletterHTML(...args(parsed), { testCopy: true, fullIssueUrl: "" }), renderNewsletterHTML(...args(parsed), { testCopy: true }));
  // A mock is never put online, so it never gets one, and keeps its words.
  const practice = renderNewsletterHTML(...args(mock), { testCopy: true, fullIssueUrl: url });
  assert.equal(practice, renderNewsletterHTML(...args(mock), { testCopy: true }));
  assert.ok(!practice.includes("pv="));
  // The address is text in an attribute: it cannot close it.
  const hostile = renderNewsletterHTML(...args(parsed), { testCopy: true, fullIssueUrl: `${SITE}/x"><script>alert(1)</script>` });
  assert.ok(!/<script/i.test(hostile));
  assert.ok(hostile.includes(`href="${SITE}/x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;" class="cta-btn"`));
});

// ── The whole request: handleRead ────────────────────────────────────

/** What every answer of this address must carry, written out here on purpose and not read from the library. */
const PRIVATE = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'sha256-ogaClTISOro9oqFlIs7vJ4rYB2VRINhywwc6/Spcyy4='; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const page200 = (reply: Awaited<ReturnType<typeof handleRead>>) => {
  assert.equal(reply.status, 200, JSON.stringify(reply).slice(0, 200));
  return reply as Extract<typeof reply, { status: 200 }>;
};
const redirect307 = (reply: Awaited<ReturnType<typeof handleRead>>) => {
  assert.equal(reply.status, 307, JSON.stringify(reply).slice(0, 200));
  return reply as Extract<typeof reply, { status: 307 }>;
};

Deno.test("handleRead: the private headers are exactly these, and a page and a redirect both carry all of them", async () => {
  assert.deepEqual({ ...PRIVATE_HEADERS }, PRIVATE);
  assert.ok(Object.isFrozen(PRIVATE_HEADERS));
  assert.equal(PRIVATE["Content-Security-Policy"], READ_PAGE_CSP);
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 1 });
  const replies = {
    subscriber: await handleRead(handle(w), { issueParam: "49", cookieToken: "tok" }),
    preview: await handleRead(handle(w), { issueParam: "49", pv: token() }),
    expired: await handleRead(handle(w), { issueParam: "49", pv: token(49, NOW - 1) }),
    stranger: await handleRead(handle(w), { issueParam: "49" }),
    unpublished: await handleRead(handle(w), { issueParam: "50", cookieToken: "tok" }),
    badNumber: await handleRead(handle(w), { issueParam: "forty-nine", cookieToken: "tok" }),
    // Item D: with a link that was given, a bad number is a page (the expired one), not a redirect.
    badNumberWithLink: await handleRead(handle(w), { issueParam: "forty-nine", cookieToken: "tok", pv: token() }),
  };
  assert.deepEqual(
    Object.fromEntries(Object.entries(replies).map(([name, reply]) => [name, reply.status])),
    { subscriber: 200, preview: 200, expired: 200, stranger: 307, unpublished: 307, badNumber: 307, badNumberWithLink: 200 }
  );
  for (const [name, reply] of Object.entries(replies)) assert.deepEqual(reply.headers, PRIVATE, name);
  assert.equal(redirect307(replies.stranger).location, "/newsletter/49");
  assert.equal(redirect307(replies.unpublished).location, "/newsletter");
  assert.equal(redirect307(replies.badNumber).location, "/newsletter");
  assert.equal(page200(replies.badNumberWithLink).body, expiredPreviewPage(SITE));
  // Each answer has its own copy of the headers: changing one changes nothing else.
  page200(replies.subscriber).headers["Cache-Control"] = "public";
  assert.equal(PRIVATE_HEADERS["Cache-Control"], "private, no-store, max-age=0");
  assert.equal(page200(replies.preview).headers["Cache-Control"], "private, no-store, max-age=0");
  assert.equal((await handleRead(handle(w), { issueParam: "49", cookieToken: "tok" })).headers["Cache-Control"], "private, no-store, max-age=0");
});

Deno.test("handleRead: a preview signed for a day from now opens, and the same link shows the expired page once the clock passes it", async () => {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  const pv = token(49, NOW + DAY);
  // On the fake clock: now, a day later to the millisecond, then one millisecond more.
  const open = page200(await handleRead(handle(w, NOW), { issueParam: "49", pv }));
  assert.ok(open.body.includes("DRAFT PREVIEW.") && open.body.includes("NEWTOWNMARK"));
  assert.ok(open.body.includes("This link stops working on Friday, December 18, 2026."));
  assert.ok(page200(await handleRead(handle(w, NOW + DAY), { issueParam: "49", pv })).body.includes("DRAFT PREVIEW."));
  const late = page200(await handleRead(handle(w, NOW + DAY + 1), { issueParam: "49", pv }));
  assert.equal(late.body, expiredPreviewPage(SITE));
  assert.ok(!late.body.includes("NEWTOWNMARK") && !late.body.includes("DRAFT PREVIEW"));
  assert.deepEqual(late.headers, PRIVATE);
  // The clock is read, not guessed: a link that claims more than 8 days ahead of the fake clock is refused too.
  const early = page200(await handleRead(handle(w, NOW - 8 * DAY), { issueParam: "49", pv }));
  assert.equal(early.body, expiredPreviewPage(SITE));
  // And a clock at zero (the mistake of not passing the time on) refuses every real link.
  assert.equal(page200(await handleRead(handle(w, 0), { issueParam: "49", pv })).body, expiredPreviewPage(SITE));
});

Deno.test("handleRead: a bad link on a PUBLISHED issue is the same expired page, even for a signed-in subscriber", async () => {
  const w = world();
  publish(w, FULL_ISSUE);
  w.rows.set(49, draftRow(FULL_ISSUE, { status: "sent", published_markdown: FULL_ISSUE, published_at: "2026-12-04T13:00:00Z" }));
  w.subscribers.set("tok", { id: "s1", referral_count: 1 });
  const bad = [token(49, NOW - 1), token(50), "junk", "   "];
  const answers = new Set<string>();
  for (const pv of bad) {
    for (const cookieToken of [undefined, "tok"]) {
      const reply = page200(await handleRead(handle(w), { issueParam: "49", pv, cookieToken }));
      answers.add(reply.body);
      assert.deepEqual(reply.headers, PRIVATE);
    }
  }
  assert.deepEqual([...answers], [expiredPreviewPage(SITE)], "the reply is the same for every reason");
  // It holds nothing of the issue, its date or the reason the link failed.
  const gone = page200(await handleRead(handle(w), { issueParam: "49", pv: "junk" })).body;
  for (const mark of ["TEASERMARK", "NEWTOWNMARK", "Issue #49", "December", "signature", "key"]) assert.ok(!gone.includes(mark), mark);
  // And the same subscriber, with no link, reads their page as ever.
  const mine = page200(await handleRead(handle(w), { issueParam: "49", cookieToken: "tok" }));
  assert.ok(mine.body.includes(`${SITE}/unsubscribe?token=tok`) && !mine.body.includes("PREVIEW"));
});

Deno.test("handleRead: what the subscriber lookup gives is what the page shows, a missing count included", async () => {
  const w = world();
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "sub-9", referral_count: null });
  const mine = page200(await handleRead(handle(w), { issueParam: "49", cookieToken: "tok" }));
  assert.ok(mine.body.includes("You have <strong>0</strong> referrals."));
  assert.ok(mine.body.includes(`${SITE}?ref=sub-9`));
  w.subscribers.set("tok", { id: "sub-9", referral_count: 4 });
  assert.ok(page200(await handleRead(handle(w), { issueParam: "49", cookieToken: "tok" })).body.includes("You have <strong>4</strong> referrals."));
  // The link in the address is never taken for a cookie, and the cookie is never taken for a link.
  assert.equal(redirect307(await handleRead(handle(w), { issueParam: "49", pv: undefined, cookieToken: undefined })).location, "/newsletter/49");
  assert.equal(page200(await handleRead(handle(w), { issueParam: "49", pv: "tok" })).body, expiredPreviewPage(SITE));
  // The link was not looked up as a subscriber: only the two cookie requests above asked who "tok" is.
  assert.equal(w.calls.filter((call) => call === "sub:tok").length, 2);
  // A cookie is not a preview link either: a good link in the cookie opens no draft.
  const draftOnly = world();
  draftOnly.rows.set(49, draftRow(FULL_ISSUE.replace("TEASERMARK", "DRAFTSECRET")));
  const viaCookie = redirect307(await handleRead(handle(draftOnly), { issueParam: "49", cookieToken: token() }));
  // Nobody owns that cookie: the old page for this issue, which (nothing is published) sends on to the archive.
  assert.equal(viaCookie.location, "/newsletter/49");
  assert.ok(!draftOnly.calls.includes("row:49") && !draftOnly.calls.includes("published"));
});

Deno.test("handleRead: trouble of any kind is a redirect to the issue's page or the archive when no preview link was given, with the private headers, never a throw", async () => {
  const boom = (): never => {
    throw new Error("connection reset by 10.0.0.5 with secret-detail");
  };
  const seen: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void seen.push(args.map(String).join(" "));
  try {
    type Setup = (w: ReturnType<typeof world>, deps: HandleDeps) => void;
    const cases: [string, Setup, { issueParam: string; cookieToken?: string; pv?: string | null }, string][] = [
      ["the list of published issues fails", (w) => { w.subscribers.set("tok", { id: "s", referral_count: 0 }); w.deps.getPublished = async () => boom(); }, { issueParam: "49", cookieToken: "tok" }, "/newsletter/49"],
      ["the subscriber lookup fails", (w) => { publish(w, FULL_ISSUE); w.deps.findSubscriber = async () => boom(); }, { issueParam: "49", cookieToken: "tok" }, "/newsletter/49"],
      ["a lookup throws at once, not in a promise", (w) => { publish(w, FULL_ISSUE); w.deps.findSubscriber = boom; }, { issueParam: "49", cookieToken: "tok" }, "/newsletter/49"],
      ["the clock fails and there is no link", (_w, deps) => { deps.now = boom; }, { issueParam: "49" }, "/newsletter/49"],
      ["the clock fails and the link is empty", (_w, deps) => { deps.now = boom; }, { issueParam: "49", pv: "" }, "/newsletter/49"],
      ["the text cannot be made into a page, for a subscriber", (w) => { publish(w, "nothing here"); w.subscribers.set("tok", { id: "s", referral_count: 0 }); }, { issueParam: "49", cookieToken: "tok" }, "/newsletter/49"],
      ["a bad number and the database fails", (w) => (w.deps.getPublished = async () => boom()), { issueParam: "abc", cookieToken: "tok" }, "/newsletter"],
    ];
    for (const [name, setup, input, to] of cases) {
      const w = world();
      const deps = handle(w);
      setup(w, deps);
      Object.assign(deps, { ...w.deps, now: deps.now });
      const reply = redirect307(await handleRead(deps, input));
      assert.equal(reply.location, to, name);
      assert.deepEqual(reply.headers, PRIVATE, name);
      assert.ok(!JSON.stringify(reply).includes("secret-detail") && !JSON.stringify(reply).includes("at file:"), `${name}: leaks`);
    }
    // Item D: the same kinds of trouble with a preview link that was given: a page (the expired one) with the private
    // headers, never a redirect, and still never a throw, a stack or any text of the issue.
    const withLink: [string, Setup, { issueParam: string; cookieToken?: string; pv?: string | null }][] = [
      ["the row read fails on a good preview", (w) => (w.deps.getRow = async () => boom()), { issueParam: "49", pv: token() }],
      ["the row read throws at once", (w) => (w.deps.getRow = boom), { issueParam: "49", pv: token() }],
      ["the clock fails", (_w, deps) => { deps.now = boom; }, { issueParam: "49", pv: token() }],
      ["the clock fails and the link is junk", (_w, deps) => { deps.now = boom; }, { issueParam: "49", pv: "junk" }],
      ["the text cannot be made into a page", (w) => w.rows.set(49, draftRow("nothing here")), { issueParam: "49", pv: token() }],
      ["no date line in the draft", (w) => w.rows.set(49, draftRow(FULL_ISSUE.replace(/### December[^\n]*\n/, "").replace("TEASERMARK", "SECRETDRAFTTEXT"))), { issueParam: "49", pv: token() }],
      ["a bad number and the database fails", (w) => (w.deps.getPublished = async () => boom()), { issueParam: "abc", cookieToken: "tok", pv: token() }],
      ["a leading zero", () => {}, { issueParam: "049", cookieToken: "tok", pv: token() }],
      ["a bad number and a clock that fails", (_w, deps) => { deps.now = boom; }, { issueParam: "", pv: " " }],
    ];
    for (const [name, setup, input] of withLink) {
      const w = world();
      const deps = handle(w);
      setup(w, deps);
      Object.assign(deps, { ...w.deps, now: deps.now });
      const reply = page200(await handleRead(deps, input));
      assert.equal(reply.body, expiredPreviewPage(SITE), name);
      assert.deepEqual(reply.headers, PRIVATE, name);
      assert.ok(!reply.body.includes("secret-detail") && !reply.body.includes("SECRETDRAFTTEXT") && !reply.body.includes("at file:"), `${name}: leaks`);
    }
  } finally {
    console.error = original;
  }
  assert.ok(seen.length >= 5, "the log says what happened");
  assert.ok(seen.some((line) => line.includes("Full issue page error")) || seen.some((line) => line.includes("Could not show issue")));
  // The clock failing is the one case only handleRead sees (resolveRead is given the time), and it is logged there.
  assert.ok(seen.some((line) => line.includes("Full issue page error")));
});

Deno.test("handleRead: a test email's preview link opens through the whole request on the engine's clock", async () => {
  const ctx = await approvedDraft(2, FULL_ISSUE);
  const deps = { ...ctx.deps, previewKey: KEY };
  assert.deepEqual(await sendTest(deps, { id: "web-49", to: "founder@example.org" }), { state: "tested" });
  const pv = previewLinksIn(ctx.mailer.calls[0].html)[0];
  const w = world();
  w.rows.set(49, ctx.store.issues.get(49)!);
  const request = { issueParam: "49", pv };
  const open = page200(await handleRead(handle(w, ctx.clock.t), request));
  assert.deepEqual(open.headers, PRIVATE);
  assert.ok(open.body.includes("DRAFT PREVIEW.") && open.body.includes("NEWTOWNMARK") && open.body.includes(SAMPLES));
  assert.ok(open.body.includes(`<title>Draft: ${TITLE_49}</title>`) && open.body.includes(END_NOTE));
  // Six days later it still opens; after the week it is the expired page, not the archive.
  assert.ok(page200(await handleRead(handle(w, ctx.clock.t + 6 * DAY), request)).body.includes("DRAFT PREVIEW."));
  const after = page200(await handleRead(handle(w, ctx.clock.t + PREVIEW_MS + 1), request));
  assert.equal(after.body, expiredPreviewPage(SITE));
  // A link from the email for another issue does not open this one.
  assert.equal(page200(await handleRead(handle(w, ctx.clock.t), { issueParam: "50", pv })).body, expiredPreviewPage(SITE));
});

Deno.test("rule b: status sending, with published text, shows the PRIVATE PREVIEW bar and the published text, not the draft bar", async () => {
  const w = world();
  w.rows.set(49, draftRow(WRITER_ISSUE.replace("Trust me on this one.", "LATEREDIT."), {
    status: "sending",
    published_at: "2026-12-04T13:00:00Z",
    published_markdown: WRITER_ISSUE.replace("Trust me on this one.", "PUBLISHEDTEXT."),
  }));
  const page = html(await ask(w, { preview: token() }));
  assert.ok(page.includes("PUBLISHEDTEXT.") && !page.includes("LATEREDIT."));
  assert.ok(page.includes(`PRIVATE PREVIEW. This issue is already published. This link is a private preview and stops working on Thursday, December 24, 2026. ${SAMPLES}`));
  assert.ok(!page.includes("DRAFT PREVIEW") && !page.includes("it is not published") && !page.includes("Private and not published"));
  // Any status other than draft counts, as long as there is published text.
  for (const status of ["sent", "sending", "approved"]) {
    w.rows.set(49, draftRow(WRITER_ISSUE, { status, published_markdown: WRITER_ISSUE.replace("Trust me on this one.", "SAID."), published_at: "2026-12-04T13:00:00Z" }));
    const p = html(await ask(w, { preview: token() }));
    assert.ok(p.includes("PRIVATE PREVIEW.") && p.includes("SAID."), status);
  }
  // No published text yet: the draft, whatever the status.
  w.rows.set(49, draftRow(WRITER_ISSUE.replace("Trust me on this one.", "DRAFTONLYTEXT."), { status: "sending", published_markdown: null }));
  const none = html(await ask(w, { preview: token() }));
  assert.ok(none.includes("DRAFT PREVIEW.") && none.includes("DRAFTONLYTEXT."));
  w.rows.set(49, draftRow(WRITER_ISSUE.replace("Trust me on this one.", "DRAFTONLYTEXT."), { status: "sending", published_markdown: "" }));
  assert.ok(html(await ask(w, { preview: token() })).includes("DRAFT PREVIEW."));
});

Deno.test("subscriberFromRow: the database row as the page uses it", () => {
  assert.equal(subscriberFromRow(null), null);
  assert.equal(subscriberFromRow(undefined), null);
  assert.deepEqual(subscriberFromRow({ id: "abc", referral_count: 3 }), { id: "abc", referral_count: 3 });
  assert.deepEqual(subscriberFromRow({ id: "abc", referral_count: 0 }), { id: "abc", referral_count: 0 });
  // A missing count stays missing (the page shows none), whatever the database sent for it.
  assert.deepEqual(subscriberFromRow({ id: "abc", referral_count: null }), { id: "abc", referral_count: null });
  assert.deepEqual(subscriberFromRow({ id: "abc" }), { id: "abc", referral_count: null });
  // The id is text.
  assert.deepEqual(subscriberFromRow({ id: 12, referral_count: 1 }), { id: "12", referral_count: 1 });
});

// ── The route, the site-wide headers and the click count ─────────────

Deno.test("the route only connects the library to Next and the database: the rules and headers are not in it", () => {
  const route = read("site/app/newsletter/[issue]/read/route.ts");
  assert.match(route, /export const dynamic = "force-dynamic";/);
  assert.match(route, /export async function GET\(req: NextRequest, ctx: \{ params: Promise<\{ issue: string \}> \}\)/);
  // What it hands the library.
  assert.match(route, /handleRead\(deps, \{/);
  assert.match(route, /getRow: getIssueRow,/);
  assert.match(route, /getPublished: getPublishedIssues,/);
  assert.match(route, /previewKey: process\.env\.NEWSLETTER_SECRET,/);
  assert.match(route, /siteUrl: process\.env\.NEXT_PUBLIC_SITE_URL \|\| "https:\/\/mytampapulse\.com",/);
  assert.match(route, /now: \(\) => Date\.now\(\),/);
  assert.match(route, /cookieToken: req\.cookies\.get\("sp_token"\)\?\.value,/);
  assert.match(route, /pv: new URL\(req\.url\)\.searchParams\.get\("pv"\),/);
  // The library's answer becomes a Next response: a redirect built from this request's own address (so it can only stay on
  // this site) and a page; the library's headers go on both.
  assert.match(route, /NextResponse\.redirect\(new URL\(result\.location, req\.url\)\)/);
  assert.ok(!/NextResponse\.redirect\((?!new URL\(result\.location, req\.url\))/.test(route));
  assert.match(route, /for \(const \[name, value\] of Object\.entries\(result\.headers\)\) response\.headers\.set\(name, value\);/);
  assert.match(route, /new Response\(result\.body, \{ status: result\.status, headers: result\.headers \}\)/);
  // None of the rules and none of the headers are here any more: they live in the library, where they are tested.
  assert.ok(!/Cache-Control|X-Robots-Tag|Referrer-Policy|READ_PAGE_CSP|resolveRead|verifyPreview/.test(route));
  // No database client at load time: a build without the server keys must not fail on it.
  assert.ok(!/^const \w+ = createClient/m.test(route));
  assert.match(route, /function supabase\(\) \{\s*return createClient\(/);
  // It takes its subscriber the way the sign-in route does, and maps the row with the library's function.
  assert.match(route, /\.eq\("unsubscribe_token", token\)\s*\.eq\("status", "active"\)/);
  assert.match(route, /\.select\("id, referral_count"\)/);
  assert.match(route, /return subscriberFromRow\(data\);/);
  // The one-row reader gives nothing rather than a stack when the database fails (the library then shows the expired page).
  const store = read("site/lib/newsletter-store.ts");
  assert.match(
    store,
    /export async function getIssueRow\(issueNumber: number\): Promise<IssueRow \| null> \{\s*try \{\s*return await supabaseStore\.getIssue\(issueNumber\);\s*\} catch \(err\) \{\s*console\.error\(`Could not read issue \$\{issueNumber\}:`, err\);\s*return null;\s*\}\s*\}/
  );
});

Deno.test("the page's own policy lets in only what it needs, and next.config sends the same text for this address only", async () => {
  assert.deepEqual(READ_PAGE_CSP.split("; "), [
    "default-src 'none'",
    "script-src 'sha256-ogaClTISOro9oqFlIs7vJ4rYB2VRINhywwc6/Spcyy4='",
    "style-src 'unsafe-inline'",
    "img-src https: data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ]);
  // Scripts: one source, the hash of the progress bar's script, and nothing looser (no unsafe-inline, no nonce, no eval).
  assert.equal(count(READ_PAGE_CSP, "script-src"), 1);
  assert.ok(!/script-src[^;]*('unsafe-|'nonce-|'strict-dynamic'|https:|\*)/.test(READ_PAGE_CSP));
  assert.equal(READ_PAGE_CSP.match(/script-src ([^;]*)/)![1], READ_PROGRESS_SCRIPT_SOURCE);
  const config = (await import(new URL("../../site/next.config.ts", import.meta.url).href)).default;
  const rules: { source: string; headers: { key: string; value: string }[] }[] = await config.headers();
  assert.equal(rules.length, 2);
  // The site-wide rule is untouched: same address, same policy, still narrow.
  assert.equal(rules[0].source, "/(.*)");
  const wide = Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]));
  assert.match(wide["Content-Security-Policy"], /^default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'/);
  assert.match(wide["Content-Security-Policy"], /frame-ancestors 'self' https:\/\/tampa-pulse-hq\.tampapulse\.workers\.dev$/);
  assert.ok(!wide["Content-Security-Policy"].includes("img-src https:"));
  assert.equal(wide["Referrer-Policy"], "strict-origin-when-cross-origin");
  for (const key of ["X-Content-Type-Options", "Strict-Transport-Security", "Permissions-Policy"]) assert.ok(wide[key], key);
  // One later rule, for the read page alone, that changes only two headers. Next lets a later rule replace an
  // earlier header of the same name, and a header the route sets itself is dropped when one is already there.
  // Any segment, not only digits: a percent-encoded number such as /newsletter/%35%32/read reaches the same route, and a
  // header rule that skipped it would leave that address with the site-wide policy (the route's own copy is dropped).
  assert.equal(rules[1].source, "/newsletter/:issue/read");
  assert.deepEqual(rules[1].headers, [
    { key: "Content-Security-Policy", value: READ_PAGE_CSP },
    { key: "Referrer-Policy", value: "no-referrer" },
  ]);
});

Deno.test("a click on the new link still counts for its issue in the sign-in route", () => {
  const sub = read("site/app/api/auth/sub/route.ts");
  const found = sub.match(/redirectPath\.match\((\/\^\\\/newsletter\\\/\(\\d\+\)\/)\)/);
  assert.ok(found, "the click counter's pattern changed");
  const issuePattern = new RegExp(found[1].slice(1, -1));
  // The path the real email sends it to.
  const mail = renderNewsletterHTML(parseIssue(49, WRITER_ISSUE), SITE, `${SITE}/unsubscribe?token=t`, 49, "tok", "s", 0);
  const link = new URL(mail.match(/<a href="([^"]*\/api\/auth\/sub[^"]*)" class="cta-btn"/)![1]);
  const to = link.searchParams.get("to")!;
  assert.equal(to, "/newsletter/49/read");
  // The route only follows a path on its own site, then counts it.
  const target = new URL(to, link.href);
  assert.ok(to.startsWith("/") && target.origin === link.origin && !target.pathname.startsWith("//"));
  assert.equal((target.pathname + target.search).match(issuePattern)?.[1], "49");
  assert.equal("/newsletter/1234/read".match(issuePattern)?.[1], "1234");
  // The route is still the one that sets the cookie and that is not touched.
  assert.match(sub, /response\.cookies\.set\("sp_token", token/);
});

Deno.test("HQ gives the engine the preview key, and the new library needs nothing installed", () => {
  assert.match(read("site/app/api/newsletter/hq/route.ts"), /previewKey: process\.env\.NEWSLETTER_SECRET,/);
  for (const name of ["newsletter-read", "newsletter-engine"]) {
    const imports = [...read(`site/lib/${name}.ts`).matchAll(/^import[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
    assert.ok(imports.every((from) => from.startsWith("./") || from.startsWith("node:")), `${name} imports ${imports.join(", ")}`);
  }
  const lib = read("site/lib/newsletter-read.ts");
  assert.ok(!/from ["']next/.test(lib) && !/from ["']@\//.test(lib));
  // The words this feature adds have no long or short dashes.
  for (const path of ["site/lib/newsletter-read.ts", "site/app/newsletter/[issue]/read/route.ts"]) {
    assert.ok(!/[\u2013\u2014]/.test(read(path)), path);
  }
});

// ── The reading-progress bar ─────────────────────────────────────────
//
// A thin bar across the top of the window that fills as the reader scrolls. Only the issue's own web page has it (the
// subscriber's page and both kinds of private preview); the email, the older /newsletter/<n> page and the "expired" page never do.
// The browser side of this (a real window, real scrolling, the real headers) is measured in headless Edge, not here; here are the
// markup, the policy, the hash, the script's logic on a stand-in window, and the things that must stay out.

/** The page's script elements, whole (tag and text). */
const scriptTags = (page: string) => [...page.matchAll(/<script\b[^>]*>[^]*?<\/script>/gi)].map((m) => m[0]);
/** What a policy calls a script: 'sha256-' and the base 64 of the SHA-256 of its exact text. Written here, not read from the library. */
const sourceOf = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
const scriptSourceOf = (csp: string) => csp.match(/script-src ([^;]*)/)![1];
/** The pinned hash of the script as written. If the script changes on purpose, a test below prints the new one to paste here, in the two policy literals above and in site/next.config.ts. */
const PINNED_SCRIPT_SOURCE = "'sha256-ogaClTISOro9oqFlIs7vJ4rYB2VRINhywwc6/Spcyy4='";
/** Every opening tag of a page with the one progress script and the style blocks taken out: where an event handler such as onerror could hide. */
const tagsOf = (page: string) => page.replace(READ_PROGRESS_HTML, "").replace(/<style>[^]*?<\/style>/gi, "").match(/<[a-zA-Z][^>]*>/g) ?? [];
const HANDLER = /\son[a-z]+\s*=|javascript:/i;

/** The page of each kind, as handleRead sends it. */
async function allKindsOfPage() {
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  publish(w, FULL_ISSUE);
  w.subscribers.set("tok", { id: "s1", referral_count: 1 });
  const subscriber = page200(await handleRead(handle(w), { issueParam: "49", cookieToken: "tok" }));
  const draft = page200(await handleRead(handle(w), { issueParam: "49", pv: token() }));
  w.rows.set(49, draftRow(FULL_ISSUE, { status: "sent", published_markdown: FULL_ISSUE, published_at: "2026-12-04T13:00:00Z" }));
  const live = page200(await handleRead(handle(w), { issueParam: "49", pv: token() }));
  return { subscriber, draft, live };
}

Deno.test("progress bar: the subscriber's page and both kinds of private preview have it once, decorative, and above the preview's notice", async () => {
  const kinds = await allKindsOfPage();
  for (const [name, reply] of Object.entries(kinds)) {
    const page = reply.body;
    assert.equal(count(page, READ_PROGRESS_HTML), 1, name);
    assert.equal(count(page, 'id="tp-read-progress"'), 1, name);
    assert.equal(count(page, 'id="tp-read-fill"'), 1, name);
    // Hidden from screen readers: it only decorates.
    assert.ok(page.includes('<div id="tp-read-progress" aria-hidden="true"><div id="tp-read-fill"></div></div>'), name);
    // Right at the top of the body: first on a subscriber's page, straight after the notice on a preview's. It never sits inside the notice.
    assert.match(page, /<body>(?:\n<div role="note" style="[^"]*">[^<]*<\/div>)?\n<div id="tp-read-progress" aria-hidden="true"><div id="tp-read-fill"><\/div><\/div>\n<script>/, name);
    // Its rules are in the head, with the other web-only styles, after the email's own.
    assert.equal(count(page, WEB_STYLE_BLOCK), 1, name);
    assert.ok(page.indexOf("#tp-read-progress {") < page.indexOf("<body>"), name);
  }
  // A preview's notice is still the one bar of words, in flow, with all of its text; the progress bar takes no room from it.
  for (const name of ["draft", "live"] as const) {
    const page = kinds[name].body;
    assert.equal(count(page, 'role="note"'), 1, name);
    assert.ok(page.includes(`${SAMPLES}</div>`), name);
    const note = page.match(/<div role="note" style="([^"]*)"/)![1];
    assert.ok(!/position:/.test(note), note);
    assert.match(note, /padding: 10px 12px;/, "the notice keeps its 10px of space above its words, which is more than the 4px bar covers");
  }
  assert.ok(!kinds.subscriber.body.includes('role="note"'));
});

Deno.test("progress bar: 4px, fixed to the top, above everything, never takes a tap, brand dark orange on a pale track, hidden when printed, no motion", () => {
  assert.deepEqual(WEB_CSS.slice(2), [
    "#tp-read-progress { position:fixed; top:0; left:0; width:100%; height:4px; z-index:2147483647; pointer-events:none; visibility:hidden; background:rgba(20,24,43,.16); }",
    "#tp-read-fill { width:100%; height:100%; background:#B93417; transform:scaleX(0); transform-origin:0 50%; will-change:transform; }",
    "@media print { #tp-read-progress { display:none !important; } }",
  ]);
  const page = wrapReadPage("<html><head></head><body><p>x</p></body></html>", { title: "T", progress: true });
  const css = page.match(/<style>[^]*?<\/style>/)![0];
  for (const rule of WEB_CSS.slice(2)) assert.ok(css.includes(rule), rule);
  // The fill is RUST from the email's own colours, the darkest of its oranges and the one that is easy to see on the page's #E9E3DA
  // (about 4.6 to 1; the bright orange #FF5A36 has about 2.4 to 1).
  assert.match(read("site/lib/newsletter-email.ts"), /^const RUST = "#B93417";/m);
  assert.match(read("site/lib/newsletter-email.ts"), /^const ORANGE = "#FF5A36";/m);
  // It is filled by scaling, from the left, and nothing is animated: no transition, no animation, no keyframes, so nothing for "reduce motion" to turn off.
  const mine = WEB_CSS.slice(2).join("\n");
  assert.ok(!/transition|animation|keyframes|scroll-timeline|animation-timeline/i.test(mine));
  assert.ok(!/[\u2013\u2014]/.test(mine));
  // Hidden until the script says the page can scroll, so a browser that never runs the script never shows a bar that stays empty.
  assert.match(mine, /#tp-read-progress \{[^}]*visibility:hidden;/);
  // No bar and no script unless asked for: the wrapper's older callers get exactly what they got.
  const plain = wrapReadPage("<html><head></head><body><p>x</p></body></html>", { title: "T" });
  assert.ok(plain.includes("<body><p>x</p>") && !plain.includes("<script") && !plain.includes('id="tp-read-'));
  assert.ok(page.includes(`<body>${READ_PROGRESS_HTML}<p>x</p>`));
});

Deno.test("progress bar: not on the expired page, not in any email, not on the older issue page", async () => {
  // The expired page: a small card, no bar, no script, no print rule. Every refused link gets it, through the whole request too.
  const gone = expiredPreviewPage(SITE);
  assert.ok(!/tp-read|<script|@media print|aria-hidden/.test(gone));
  const w = world();
  w.rows.set(49, draftRow(FULL_ISSUE));
  const refused = page200(await handleRead(handle(w), { issueParam: "49", pv: token(49, NOW - 1) }));
  assert.equal(refused.body, gone);
  assert.ok(!refused.body.includes("tp-read") && scriptTags(refused.body).length === 0);

  // The email: byte for byte what the unchanged code made. These hashes were taken from the library BEFORE the bar was added
  // (the clip that is sent, the same with a test copy's note, and the whole-issue layout the page is built from). They only change
  // when someone changes the email on purpose: then take the new hashes from the output of this test.
  const PINNED: Record<string, string> = {
    "writer.clip": "28c9f0b80279a9c17d146bbe54553e83052a05abaf7eafa3d6ae6f21b6bb4737",
    "writer.clip.testCopy": "04a9446d3cb4a8f8038cd3660b52feed54d6bebfcd63dd0bf3f3a69d81e93ea3",
    "writer.fullLayout": "10c03edf2cf9996a7ffdd65e9dccbe1fef6bb7bab83fd8924a622e68039a4b60",
    "full.clip": "4358e27f651ac6242ee9740912e7fdfae149a4f53248834876aababda98402cb",
    "full.clip.testCopy": "f2e7fbd2ecac45c9a18f2ea98d26efa68a371951349ba57e1b418386f48670ae",
    "full.fullLayout": "31734b80dd1c332527725238b2d4a5abe794ebfdd6251087cb511cdb3efb8e6d",
  };
  const made: Record<string, string> = {};
  for (const [name, markdown] of [["writer", WRITER_ISSUE], ["full", FULL_ISSUE]] as const) {
    const parsed = parseIssue(49, markdown);
    const args = [parsed, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0] as const;
    const mails = {
      clip: renderNewsletterHTML(...args),
      "clip.testCopy": renderNewsletterHTML(...args, { testCopy: true }),
      fullLayout: renderFullIssueHTML(...args),
    };
    for (const [kind, mail] of Object.entries(mails)) {
      made[`${name}.${kind}`] = sha(mail);
      assert.ok(!/tp-read|<script|@media print|aria-hidden/.test(mail), `${name}.${kind} has a progress bar or a script`);
    }
  }
  assert.deepEqual(made, PINNED);

  // The email is made by code that does not know about the bar, and neither does the older issue page or the engine that sends.
  for (const path of ["site/lib/newsletter-email.ts", "site/lib/newsletter-engine.ts", "site/lib/newsletter-parser.ts", "site/app/newsletter/[issue]/page.tsx"]) {
    assert.ok(!/tp-read|READ_PROGRESS|<script/.test(read(path)), path);
  }
  assert.ok(!/newsletter-read/.test(read("site/lib/newsletter-email.ts")));
});

Deno.test("progress bar: the policy names the page's one script by its hash, and the hash is of the script really in the page, in all three places", async () => {
  // The script as written: one line, plain ASCII (so the hash is the same on every machine and every line-ending setting), and
  // nothing that could end the script element early.
  assert.ok(!/[\r\n]/.test(READ_PROGRESS_SCRIPT), "the script must be one line");
  assert.ok(/^[\x20-\x7e]+$/.test(READ_PROGRESS_SCRIPT), "the script must be plain ASCII");
  assert.ok(!/<\/script|<!--/i.test(READ_PROGRESS_SCRIPT));
  assert.equal(READ_PROGRESS_SCRIPT, READ_PROGRESS_SCRIPT.trim());
  // Made from the very text that is put in the page, and the same as the pinned one. If this fails the script changed: paste the
  // new hash into the two policy literals in this file and tests/newsletter/read-route.test.ts, PINNED_SCRIPT_SOURCE here, and site/next.config.ts.
  assert.equal(READ_PROGRESS_SCRIPT_SOURCE, sourceOf(READ_PROGRESS_SCRIPT));
  assert.equal(READ_PROGRESS_SCRIPT_SOURCE, PINNED_SCRIPT_SOURCE, `the script changed: its hash is now ${sourceOf(READ_PROGRESS_SCRIPT)}`);
  assert.equal(READ_PROGRESS_HTML.includes(`<script>${READ_PROGRESS_SCRIPT}</script>`), true);

  // (a) the policy header the whole request sends, (b) next.config's copy, (c) the hash of the script inside each page that is served.
  const config = (await import(new URL("../../site/next.config.ts", import.meta.url).href)).default;
  const rules: { source: string; headers: { key: string; value: string }[] }[] = await config.headers();
  const configCsp = rules.find((rule) => rule.source === "/newsletter/:issue/read")!.headers.find((h) => h.key === "Content-Security-Policy")!.value;
  const kinds = await allKindsOfPage();
  for (const [name, reply] of Object.entries(kinds)) {
    const sent = reply.headers["Content-Security-Policy"];
    const tags = scriptTags(reply.body);
    assert.equal(tags.length, 1, `${name}: exactly one script element`);
    assert.ok(tags[0].startsWith("<script>") && tags[0].endsWith("</script>"), `${name}: a plain script tag, no attributes`);
    const inPage = tags[0].slice("<script>".length, -"</script>".length);
    assert.equal(inPage, READ_PROGRESS_SCRIPT, name);
    assert.equal(scriptSourceOf(sent), sourceOf(inPage), `${name}: the header's hash is not the hash of the script in the page (it is ${sourceOf(inPage)})`);
    assert.equal(scriptSourceOf(configCsp), sourceOf(inPage), `${name}: next.config.ts's hash is not the hash of the script in the page (it is ${sourceOf(inPage)})`);
    assert.equal(sent, READ_PAGE_CSP, name);
    assert.equal(sent, PRIVATE["Content-Security-Policy"], name);
  }
  assert.equal(configCsp, READ_PAGE_CSP);
  assert.equal(configCsp, PRIVATE["Content-Security-Policy"]);
  // Nothing else was loosened: the old policy with only the script's source added after default-src.
  assert.equal(
    configCsp.replace(` script-src ${PINNED_SCRIPT_SOURCE};`, ""),
    "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  // The site-wide policy and every other rule of next.config.ts are untouched by this feature.
  assert.equal(rules.length, 2);
  assert.ok(!rules[0].headers.some((h) => h.value.includes("sha256-")));
});

Deno.test("progress bar: nothing the issue says can add a script or an event handler; the one script and the bar come from the page wrapper", async () => {
  const forged = `<div id="tp-read-progress" aria-hidden="true"><div id="tp-read-fill"></div></div><script>${READ_PROGRESS_SCRIPT}</script>`;
  const hostile = FULL_ISSUE
    .replace("Trust me on this one.", () => `Trust me. ${forged} </body><script>alert(1)</script> </style><script>alert(2)</script> <img src=x onerror=alert(3)> <a href="javascript:alert(4)" onclick="alert(5)">x</a>`)
    .replace("### ⭐ Community Pick", () => `### ⭐ Community Pick: Fred <script>alert(6)</script> <b onmouseover="alert(7)">`)
    .replace("IMAGEONE sunset](https://images.unsplash.com/photo-one)", () => `IMAGEONE "onerror="alert(8)" <script>alert(9)</script>](https://images.unsplash.com/photo-one" onerror="alert(10))`);
  const w = world();
  w.rows.set(49, draftRow(hostile));
  publish(w, hostile);
  w.subscribers.set("tok", { id: "s1", referral_count: 0 });
  const pages = {
    subscriber: html(await ask(w, { cookieToken: "tok" })),
    preview: html(await ask(w, { preview: token() })),
  };
  for (const [name, page] of Object.entries(pages)) {
    // Exactly one script element, and it is ours; exactly one bar.
    assert.equal(scriptTags(page).length, 1, name);
    assert.equal(count(page, "<script"), 1, name);
    assert.equal(count(page, "</script>"), 1, name);
    assert.equal(count(page, READ_PROGRESS_HTML), 1, name);
    assert.equal(count(page, 'id="tp-read-progress"'), 1, name);
    assert.equal(count(page, 'id="tp-read-fill"'), 1, name);
    // The attempt is only text on the page: the forged bar and script are escaped, so they are shown and never run.
    assert.ok(page.includes("&lt;div id=&quot;tp-read-progress&quot;"), name);
    assert.ok(page.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), name);
    // No event handler and no javascript: address in any tag, anywhere (the one script and the style blocks are taken out).
    const bad = tagsOf(page).filter((tag) => HANDLER.test(tag));
    assert.deepEqual(bad, [], name);
    assert.equal(count(page, "<body>"), 1, name);
    assert.equal(count(page, "</body>"), 1, name);
    // Take the wrapper's bar and script away and no script and no bar id is left: they were not in the issue's markup.
    const without = page.split(READ_PROGRESS_HTML).join("");
    assert.ok(!/<script/i.test(without) && !without.includes('id="tp-read-progress"') && !without.includes('id="tp-read-fill"'), name);
  }
  // And before the wrapper, the email layout itself has neither, whatever the text says.
  const layout = renderFullIssueHTML(parseIssue(49, hostile), SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0);
  assert.ok(!/<script/i.test(layout) && !layout.includes('id="tp-read-progress"'));
  assert.deepEqual(tagsOf(layout).filter((tag) => HANDLER.test(tag)), []);
  // The wrapper's own pieces are escaped or fixed: a hostile title cannot break out, and dollar signs in the page survive the bar going in.
  const shell = `<!DOCTYPE html><html><head>\n  <title>Issue #49</title></head><body><p>$& $1 $' $$ x</p></body></html>`;
  const out = wrapReadPage(shell, { title: `</title><script>alert(1)</script>`, progress: true });
  assert.equal(count(out, "<script"), 1);
  assert.ok(out.includes(`<body>${READ_PROGRESS_HTML}<p>$& $1 $' $$ x</p></body>`));
});

Deno.test("progress bar: the script is plain old JavaScript that asks for nothing, and cannot throw", () => {
  const script = READ_PROGRESS_SCRIPT;
  // Nothing newer than an old iPhone knows: no arrow functions, let, const, classes, template strings, optional chaining, spread.
  assert.ok(!/=>|\blet\b|\bconst\b|\bclass\b|`|\?\.|\?\?|\.\.\.|\basync\b|\bawait\b|\bimport\b/.test(script));
  assert.ok(script.startsWith("(function(){try{") && script.endsWith("}catch(x){}})();"));
  // No requests, no storage, no cookies, no analytics, no code from text, no page writing.
  assert.ok(!/fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|[Cc]ookie|\beval\b|\bFunction\(|\bImage\b|\.src\b|innerHTML|outerHTML|insertAdjacent|document\.write|location|history|navigator|gtag|analytics/.test(script));
  // It reads what it needs and writes only the fill's transform and the bar's visibility.
  assert.deepEqual([...new Set([...script.matchAll(/\.style\.(\w+)/g)].map((m) => m[1]))].sort(), ["transform", "visibility", "webkitTransform"]);
  assert.deepEqual([...script.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]), ["tp-read-progress", "tp-read-fill"]);
});

/** Runs the script on a stand-in window and page, and gives back the stand-in so a test can scroll it and fire its events. */
function runProgress(o: { y?: number; doc?: number; win?: number; raf?: boolean; observer?: boolean; noBar?: boolean; noFill?: boolean; throwing?: boolean } = {}) {
  const fill = { style: {} as Record<string, string> };
  const bar = { style: {} as Record<string, string> };
  const queue: (() => void)[] = [];
  const events: Record<string, { fn: () => void; options?: unknown }[]> = {};
  const watched: unknown[] = [];
  const listen = (where: string) => (type: string, fn: () => void, options?: unknown) => {
    if (o.throwing) throw new Error("no listeners today");
    (events[`${where}:${type}`] ??= []).push({ fn, options });
  };
  const docEl = { scrollHeight: o.doc ?? 3000, clientHeight: o.win ?? 800, scrollTop: 0 };
  const body = { scrollHeight: o.doc ?? 3000 };
  const doc = {
    documentElement: docEl,
    body,
    getElementById: (id: string) => {
      if (o.throwing) throw new Error("no elements today");
      if (id === "tp-read-progress") return o.noBar ? null : bar;
      if (id === "tp-read-fill") return o.noFill ? null : fill;
      return null;
    },
    addEventListener: listen("document"),
  };
  let observer: (() => void) | null = null;
  const win: Record<string, unknown> = {
    pageYOffset: o.y ?? 0,
    innerHeight: o.win ?? 800,
    addEventListener: listen("window"),
    setTimeout: (fn: () => void) => void queue.push(fn),
  };
  if (o.raf !== false) win.requestAnimationFrame = (fn: () => void) => void queue.push(fn);
  if (o.observer) {
    win.ResizeObserver = class {
      constructor(fn: () => void) {
        observer = fn;
      }
      observe(el: unknown) {
        watched.push(el);
      }
    };
  }
  new Function("document", "window", READ_PROGRESS_SCRIPT)(doc, win);
  const frame = () => queue.splice(0).forEach((fn) => fn());
  const scale = () => {
    const found = String(fill.style.transform ?? "").match(/^scaleX\(([0-9.e-]+)\)$/);
    return found ? Number(found[1]) : NaN;
  };
  const at = (y: number) => {
    win.pageYOffset = y;
    events["window:scroll"]?.forEach((e) => e.fn());
    frame();
    return scale();
  };
  return { fill, bar, queue, events, watched, docEl, body, win, frame, scale, at, fire: (key: string) => events[key]?.forEach((e) => e.fn()), ping: () => observer?.() };
}

Deno.test("progress bar script: empty at the top, half way half full, exactly full at the bottom, and never outside 0 to 1", () => {
  const page = runProgress({ doc: 3000, win: 800 });
  // It looks at once (before anything is scrolled), and the bar is shown because the page can scroll.
  assert.equal(page.queue.length, 1);
  page.frame();
  assert.equal(page.scale(), 0);
  assert.equal(page.fill.style.webkitTransform, "scaleX(0)");
  assert.equal(page.bar.style.visibility, "visible");
  // 3000 high in an 800 window scrolls 2200.
  assert.equal(page.at(0), 0);
  assert.equal(page.at(1100), 0.5);
  assert.equal(page.at(550), 0.25);
  assert.equal(page.at(2200), 1);
  assert.equal(page.at(0), 0, "and back up again");
  // A phone that stops a pixel short of the end still shows full; ten pixels short does not.
  assert.equal(page.at(2199), 1);
  assert.equal(page.at(2198.5), 1);
  assert.ok(page.at(2190) < 1 && page.at(2190) > 0.99);
  // Rubber-banding past either end on a phone.
  assert.equal(page.at(-60), 0);
  assert.equal(page.at(2260), 1);
  // Odd numbers never give a bad value.
  assert.equal(page.at(NaN), 0);
});

Deno.test("progress bar script: a page that fits the window shows no fill and no bar, and a taller page brings it back when the page grows", () => {
  const page = runProgress({ doc: 800, win: 800 });
  page.frame();
  assert.equal(page.scale(), 0);
  assert.equal(page.bar.style.visibility, "hidden");
  // Fractions of a pixel of overflow are not a scrollable page.
  page.docEl.scrollHeight = 800.6;
  page.body.scrollHeight = 800.6;
  assert.equal(page.at(0), 0);
  assert.equal(page.bar.style.visibility, "hidden");
  // The pictures arrive and the page grows (a picture's load event, caught on its way down): the bar shows, and the same spot is a smaller share.
  page.docEl.scrollHeight = 1800;
  page.body.scrollHeight = 1800;
  page.fire("document:load");
  page.frame();
  assert.equal(page.bar.style.visibility, "visible");
  assert.equal(page.at(500), 0.5);
  // The pictures do not come (the page gets shorter): at the old bottom it is full, and it never goes over.
  page.docEl.scrollHeight = 1300;
  page.body.scrollHeight = 1300;
  page.fire("document:error");
  page.frame();
  assert.equal(page.scale(), 1);
});

Deno.test("progress bar script: it listens for scrolling, turning, loading and the page changing height, and does the work once a frame", () => {
  const page = runProgress({ observer: true });
  page.frame();
  const names = Object.keys(page.events).sort();
  assert.deepEqual(names, [
    "document:DOMContentLoaded",
    "document:error",
    "document:load",
    "window:load",
    "window:orientationchange",
    "window:pageshow",
    "window:resize",
    "window:scroll",
  ]);
  // Scrolling does not block the page (passive); pictures' load and error events do not bubble, so they are caught on the way down.
  assert.deepEqual(page.events["window:scroll"].map((e) => e.options), [{ passive: true }]);
  assert.deepEqual(page.events["document:load"].map((e) => e.options), [true]);
  assert.deepEqual(page.events["document:error"].map((e) => e.options), [true]);
  // It also watches the page's own height, where the browser can.
  assert.equal(page.watched.length, 2);
  assert.ok(page.watched.includes(page.docEl) && page.watched.includes(page.body));
  // A hundred scroll events in one frame make one piece of work.
  for (let i = 0; i < 100; i++) page.events["window:scroll"][0].fn();
  assert.equal(page.queue.length, 1);
  page.frame();
  assert.equal(page.queue.length, 0);
  // The page changing height (the observer), turning the phone and coming back from another page all start the work again.
  page.docEl.scrollHeight = 4000;
  page.body.scrollHeight = 4000;
  page.ping();
  assert.equal(page.queue.length, 1);
  page.frame();
  assert.equal(page.at(1600), 0.5);
  for (const key of ["window:resize", "window:orientationchange", "window:load", "window:pageshow", "document:DOMContentLoaded"]) {
    page.fire(key);
    assert.equal(page.queue.length, 1, key);
    page.frame();
  }
});

Deno.test("progress bar script: a browser without requestAnimationFrame or ResizeObserver still works, and trouble of any kind is swallowed", () => {
  // No animation frames: a short timer instead.
  const old = runProgress({ raf: false, observer: false, doc: 2000, win: 1000 });
  assert.equal(old.queue.length, 1);
  assert.equal(old.at(500), 0.5);
  assert.equal(old.watched.length, 0);
  // Nothing to find, nothing to do: no listeners and no error.
  for (const missing of [{ noBar: true }, { noFill: true }, { noBar: true, noFill: true }]) {
    const none = runProgress(missing);
    assert.deepEqual(none.events, {});
    assert.equal(none.queue.length, 0);
  }
  // A page or window that throws at every turn cannot make the script throw.
  assert.doesNotThrow(() => runProgress({ throwing: true }));
  const odd = runProgress();
  odd.frame();
  odd.docEl.scrollHeight = undefined as unknown as number;
  odd.body.scrollHeight = undefined as unknown as number;
  odd.win.innerHeight = undefined;
  assert.doesNotThrow(() => odd.at(10));
  // The frame callback that throws (a style that cannot be set) is caught too.
  const frozen = runProgress();
  Object.defineProperty(frozen.fill, "style", { get() { throw new Error("no style"); } });
  assert.doesNotThrow(() => frozen.frame());
  assert.doesNotThrow(() => {
    frozen.win.pageYOffset = 100;
    frozen.events["window:scroll"][0].fn();
    frozen.frame();
  });
});
