import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildArchiveIssues, parseNewsletterMarkdown, shownMedia } from "../../site/lib/newsletter-parser.ts";
import { buildIssue, renderFullIssueHTML, renderNewsletterHTML } from "../../site/lib/newsletter-email.ts";
import { getMarvSignoff } from "../../site/lib/marv-signoffs.ts";
import { FULL_ISSUE, SITE, WRITER_ISSUE } from "./helpers.ts";

const row = (markdown: string, extra: { issue_number?: number; issue_date?: string } = {}) => ({
  issue_number: 49,
  issue_date: "2026-12-04",
  markdown,
  ...extra,
});

// The email that is sent is a clip of the issue; the full email is the whole issue
// in the same layout (it is what the preview shows under the clip).
const email = (markdown: string) =>
  renderNewsletterHTML(parseNewsletterMarkdown(49, markdown), SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0);
const fullEmail = (markdown: string) =>
  renderFullIssueHTML(parseNewsletterMarkdown(49, markdown), SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0);
const bytes = (text: string) => new TextEncoder().encode(text).length;
/** Every link in the email that opens the full issue on the site. */
const FULL_ISSUE_LINK = `<a href="${SITE}/api/auth/sub?token=t&to=/newsletter/49/read" class="cta-btn"`;
const count = (text: string, part: string) => text.split(part).length - 1;
/** The preview's whole-issue section, which starts where the clip ends. */
const websiteVersion = (preview: string) => preview.slice(preview.indexOf(`id="website-version"`));
/** The issue with its Community Pick given a name, as the writer's pick has when it is a person. */
const NAMED_PICK = FULL_ISSUE.replace("### ⭐ Community Pick", "### ⭐ Community Pick: Fred Hearns");

Deno.test("the writer's output parses with every section it writes", () => {
  const p = parseNewsletterMarkdown(49, WRITER_ISSUE);
  assert.equal(p.title, "Issue #49");
  assert.equal(p.subtitle, "The Bay, Simplified");
  assert.equal(p.dateRange, "December 04th to December 10th, 2026");
  assert.match(p.greeting, /^Tampa's got a lot going on this week\./);
  assert.match(p.proTip, /^The Riverwalk Winter Market is the big one/);
  assert.equal(p.weekAtAGlance.length, 7);
  assert.equal(p.weatherIntro, "Classic Tampa week. Here's the breakdown.");
  assert.equal(p.weatherTable.length, 7);
  assert.equal(p.proTips.length, 5);
  assert.equal(p.digest.length, 5);
  assert.equal(p.hiddenGems.length, 3);
  // The heading is the whole title here, so no separate one is shown (as today).
  assert.equal(p.communityPickTitle, "");
  assert.match(p.communityPickBody[0], /pho spot/);
  assert.equal(p.eventRoundup.length, 5);
  assert.equal(p.signoff, getMarvSignoff(49));
  assert.match(p.footer, /^\*Tampa Pulse/);
});

Deno.test("the optional sections parse too", () => {
  const p = parseNewsletterMarkdown(49, FULL_ISSUE);
  assert.deepEqual(p.bannerImage, { alt: "Winter Gala", src: "/promo/gala.jpg", href: "https://tickets.example.com/gala" });
  assert.equal(p.inTodaysPulse.length, 2);
  assert.match(p.recap, /RECAPMARK/);
  assert.equal(p.onTheWater.length, 1);
  assert.equal(p.images.length, 3);
  assert.equal(p.localBusiness.length, 1);
  assert.equal(p.civic.length, 1);
  assert.equal(p.upcomingFeatures.length, 1);
  assert.equal(p.digest.length, 5);
  assert.equal(p.weekAtAGlance.length, 7);
});

Deno.test("Windows line endings give the same result", () => {
  const crlf = FULL_ISSUE.replace(/\n/g, "\r\n");
  assert.deepEqual(parseNewsletterMarkdown(49, crlf), parseNewsletterMarkdown(49, FULL_ISSUE));
});

Deno.test("archive entries come from published rows, newest first", () => {
  const list = buildArchiveIssues([
    { issue_number: 49, issue_date: "2026-12-04", published_markdown: WRITER_ISSUE },
    { issue_number: 50, issue_date: "2026-12-11", published_markdown: WRITER_ISSUE },
  ]);
  assert.deepEqual(list.map((i) => [i.number, i.id, i.date, i.eventCount]), [
    [50, "i-50", "Dec 11, 2026", 5],
    [49, "i-49", "Dec 4, 2026", 5],
  ]);
  assert.equal(list[0].title, "Riverwalk Winter Market. Here's what else Tampa's got this week");
  assert.match(list[0].image, /^https:\/\/images\.unsplash\.com\//);
  assert.deepEqual(buildArchiveIssues([]), []);
});

// Event titles are scraped from other sites and land in every section.
const SCRIPT = "<script>alert(1)</script>";
const BREAKOUT = `"><img onerror=alert(2) src=x>`;
const HOSTILE = FULL_ISSUE
  .replaceAll("Riverwalk Winter Market", `${SCRIPT} **Bold Market**`)
  .replaceAll("Ybor Lantern Walk", `${BREAKOUT} "Quoted" Walk`)
  .replaceAll("MARK", `MARK ${SCRIPT} ${BREAKOUT}`)
  .replaceAll("IMAGEONE sunset", `IMAGEONE " onerror="alert(3)`)
  .replaceAll("Winter Gala", `Gala" onerror="alert(4)`)
  .replaceAll("Sunny, breezy", `${SCRIPT} breezy`)
  .replaceAll("pho spot", `pho ${BREAKOUT} spot`)
  .replaceAll("December 10th, 2026", `December 10th, 2026 ${SCRIPT}`);

Deno.test("scraped text comes out escaped in the email and the preview", async () => {
  const built = await buildIssue(row(HOSTILE), SITE);
  for (const [name, html] of [["email", email(HOSTILE)], ["full email", fullEmail(HOSTILE)], ["preview", built.previewHtml]]) {
    assert.ok(!/<script/i.test(html), `${name} has a script tag`);
    assert.ok(!/<img onerror/i.test(html), `${name} has an injected image`);
    const tags = html.match(/<[^>]*>/g) ?? [];
    // An event handler would need to sit inside a tag outside any quoted value.
    for (const tag of tags) {
      assert.ok(!/\sonerror\s*=/i.test(tag.replace(/="[^"]*"/g, "=")), `${name} has a handler in ${tag}`);
    }
    assert.ok(html.includes("&lt;script&gt;"), `${name} should show the text`);
    assert.ok(html.includes("&quot;Quoted&quot;"), `${name} should keep the quotes as text`);
    assert.ok(html.includes("<strong>Bold Market</strong>"), `${name} should still render bold`);
  }
});

Deno.test("an issue with no date range is refused, not dated today", async () => {
  const noDate = WRITER_ISSUE.replace("### December 04th to December 10th, 2026\n", "");
  assert.throws(() => email(noDate), /date range/);
  await assert.rejects(() => buildIssue(row(noDate), SITE), /date range/);
});

Deno.test("a banner only links to https or to our own site", () => {
  const withBanner = (src: string, href: string) =>
    email(FULL_ISSUE.replace("[![Winter Gala](/promo/gala.jpg)](https://tickets.example.com/gala)", `[![Gala](${src})](${href})`));

  const good = withBanner("/promo/gala.jpg", "https://tickets.example.com/gala?a=1&b=2");
  assert.ok(good.includes(`<img src="${SITE}/promo/gala.jpg" alt="Gala"`));
  assert.ok(good.includes(`href="https://tickets.example.com/gala?a=1&amp;b=2"`));
  assert.ok(good.includes("Get Your Tickets"));

  for (const bad of ["javascript:alert(1", "http://insecure.example.com", "//evil.example.com", "/\\evil.example.com", "data:text/html,x"]) {
    assert.ok(!withBanner("/promo/gala.jpg", bad).includes("Get Your Tickets"), `href ${bad}`);
    assert.ok(!withBanner(bad, "https://ok.example.com").includes("Get Your Tickets"), `src ${bad}`);
  }
});

const BANNER = "[![Winter Gala](/promo/gala.jpg)](https://tickets.example.com/gala)";
const WARNING = "The banner is left out of the email and the website.";

// A mail client has no site to be relative to.
Deno.test("a banner that links to our own site gets the full address in the email and preview", async () => {
  const markdown = FULL_ISSUE.replace(BANNER, "[![Winter Gala](/promo/gala.jpg)](/all-white-party?a=1&b=2)");
  const built = await buildIssue(row(markdown), SITE);
  for (const html of [email(markdown), built.previewHtml]) {
    assert.ok(html.includes(`href="${SITE}/all-white-party?a=1&amp;b=2"`));
    assert.ok(!html.includes(`href="/all-white-party`), "a link that goes nowhere in an inbox");
  }
});

Deno.test("a banner that is left out is called out in the preview, with its addresses", async () => {
  const cases: [string, string][] = [
    ["/promo/gala.jpg", "http://tickets.example.com/gala"],
    ["/promo/gala.jpg", "//evil.example.com/gala"],
    ["/promo/gala.jpg", "www.eventbrite.com/e/gala"],
    ["http://img.example.com/a.jpg", "https://ok.example.com"],
  ];
  for (const [src, href] of cases) {
    const markdown = FULL_ISSUE.replace(BANNER, `[![Winter Gala](${src})](${href})`);
    const { previewHtml, parsed } = await buildIssue(row(markdown), SITE);
    assert.equal(shownMedia(parsed).banner, undefined, `${src} ${href}`);
    assert.ok(previewHtml.includes(WARNING), `no warning for ${src} ${href}`);
    assert.ok(previewHtml.includes(`Link: ${href}`), `link not named: ${href}`);
    assert.ok(previewHtml.includes(`Picture: ${src}`), `picture not named: ${src}`);
    // Named as text only: nothing to click or load.
    assert.ok(!previewHtml.includes(`href="${href}"`) || href === "https://ok.example.com");
    assert.ok(!previewHtml.includes(`src="${src}"`) || src === "/promo/gala.jpg");
  }

  const good = await buildIssue(row(FULL_ISSUE), SITE);
  assert.ok(!good.previewHtml.includes(WARNING));
  assert.deepEqual(shownMedia(good.parsed).banner, good.parsed.bannerImage);
  const none = await buildIssue(row(WRITER_ISSUE), SITE);
  assert.ok(!none.previewHtml.includes(WARNING));
});

Deno.test("a picture with an unsafe address is left out everywhere and keeps its place", async () => {
  const markdown = FULL_ISSUE.replace("https://images.unsplash.com/photo-two", "http://images.example.com/two.jpg");
  const { previewHtml, parsed } = await buildIssue(row(markdown), SITE);
  assert.deepEqual(shownMedia(parsed).images.map((i) => i?.alt), ["IMAGEONE sunset", undefined, "IMAGETHREE pier"]);
  assert.ok(previewHtml.includes("Left out of the website, its address is not an https link: IMAGETWO skyline (http://images.example.com/two.jpg)"));
  assert.ok(!previewHtml.includes(`src="http://images.example.com/two.jpg"`));
  assert.deepEqual(shownMedia(parseNewsletterMarkdown(49, WRITER_ISSUE)).images, [undefined, undefined, undefined]);
});

Deno.test("the preview shows the line under the title, as the issue page does", async () => {
  const usual = await buildIssue(row(WRITER_ISSUE), SITE);
  assert.ok(usual.previewHtml.includes("December 04th to December 10th, 2026 &middot; The Bay, Simplified"));

  const edited = await buildIssue(row(WRITER_ISSUE.replace("## The Bay, Simplified", "## SUBTITLEMARK <b>")), SITE);
  assert.ok(edited.previewHtml.includes("&middot; SUBTITLEMARK &lt;b&gt;"));

  // With no subtitle the page falls back to the usual one.
  const missing = await buildIssue(row(WRITER_ISSUE.replace("## The Bay, Simplified\n", "")), SITE);
  assert.ok(missing.previewHtml.includes("&middot; The Bay, Simplified"));
});

// The writer hands over real characters (see writer_reddit_test.py), and each
// one is escaped exactly once.
Deno.test("an ampersand or angle bracket in the text shows as itself in the email", () => {
  const html = email(WRITER_ISSUE.replace("Jazz on the Lawn", "Food & drink > beer"));
  assert.ok(html.includes("Food &amp; drink &gt; beer"));
  assert.ok(!/&amp;(amp|gt|lt);/.test(html));
});

// What the whole issue says that the clip leaves for the full issue.
const ONLY_IN_FULL = [
  "RECAPMARK",
  "WATERMARK",
  "Morning fog, then sunny",
  "<strong>Jazz on the Lawn</strong> at Armature Works, Sunday December 06 at 3:00 PM",
  "Tampa Riverwalk by bike",
  // The first Digest and Hidden Gems headlines are hooks in the clip; the rest of those sections is not.
  "Safety Harbor pier at sunset",
  "Hair of the Dog",
  "Ybor City coffee tuck",
  "Oldsmar Sunday flea market",
  "NEWTOWNMARK",
  "CIVICMARK",
  "UPCOMINGMARK",
  "Friday December 04</b> @ Florida Avenue",
  "photo-three",
  "The kind of thing that reminds you",
];
// What the clip, the email that is sent, does say.
const IN_THE_CLIP = [
  "TEASERMARK",
  "Trust me on this one.",
  "photo-one",
  "photo-two",
  "This Week at a Glance",
  "Riverwalk Winter Market at Curtis Hixon Park",
  "The best pho spot nobody mentions</strong> is getting a lot of buzz",
  "Unsubscribe",
];

Deno.test("the email is a clip of the issue, and the preview holds that clip and the whole issue", async () => {
  const built = await buildIssue(row(FULL_ISSUE), SITE);
  const preview = built.previewHtml;
  const clip = email(FULL_ISSUE);
  const full = fullEmail(FULL_ISSUE);
  assert.equal(built.subject, "Issue #49");
  assert.equal(built.preheader, "December 04th to December 10th, 2026");

  for (const part of IN_THE_CLIP) {
    assert.ok(clip.includes(part), `the clip is missing ${part}`);
    assert.ok(full.includes(part), `the full issue is missing ${part}`);
    assert.ok(preview.includes(part), `the preview is missing ${part}`);
  }
  // The later sections are not in the email. They are in the full issue, and so under it in the preview.
  for (const part of ONLY_IN_FULL) {
    assert.ok(!clip.includes(part), `the clip has ${part}, which belongs to the full issue`);
    assert.ok(full.includes(part), `the full issue is missing ${part}`);
    assert.ok(websiteVersion(preview).includes(part), `the preview's full issue is missing ${part}`);
    assert.ok(!preview.slice(0, preview.indexOf(`id="website-version"`)).includes(part), `the preview's clip has ${part}`);
  }
  // The writer never makes forecast numbers up, so a table with every day filled in has no warning.
  assert.ok(!preview.includes("Check these numbers"));
  assert.ok(!preview.includes("made-up"));
  assert.ok(!preview.includes("Forecast gaps"));

  // The preview is the clip as the email, with sample links, then the whole issue under it.
  assert.ok(preview.includes(`<base target="_blank">`));
  assert.ok(preview.includes("Preview of Issue #49. Subject: Issue #49"));
  assert.ok(preview.includes(`${SITE}/newsletter/49`));
  assert.ok(preview.includes("Sunday, December 6, 2026"));
  assert.ok(preview.includes("Full text of Issue #49 (readers get this same layout in their browser)"));
  assert.ok(!preview.includes("Full issue, as it opens in the browser"));
  assert.ok(!/<script/i.test(preview));
  // One page: the full issue is a section of it, not a second document.
  assert.equal(count(preview, "<html"), 1);
  assert.equal(count(preview, "<body"), 1);
  assert.equal(count(preview, "</html>"), 1);
  assert.equal(count(preview, "</body>"), 1);
  // No second preheader either: the hidden line appears once.
  assert.equal(count(preview, "mso-hide: all"), 1);
  // The full part is as wide as the email.
  assert.ok(/id="website-version"[\s\S]*max-width: 600px/.test(preview));
});

Deno.test("the preview's notes are true of the clip: what the email is, and where the links go", async () => {
  const preview = (await buildIssue(row(FULL_ISSUE), SITE)).previewHtml;
  assert.ok(preview.includes("emails each subscriber a short clip of it with a Read the Full Issue button"));
  assert.ok(preview.includes("First comes the email as it will arrive: a short clip of the issue"));
  assert.ok(preview.includes("(the Community Pick picture, the Also in the full issue rows, Keep reading)"));
  assert.ok(preview.includes("every one of them jumps to the full text lower on this page"));
  assert.ok(!/emails it to its subscribers/.test(preview));
  assert.ok(!/only jumps to the end of this page/.test(preview));
  // The preview does not claim anything is only on the website: the whole issue is in it.
  assert.ok(!/only on the website|only appear on the website/i.test(preview));
  // One answer to when the issue goes online: at the time the approver picks, said both times.
  assert.ok(preview.includes("Approve: at the time you pick, the website puts the full issue online at"));
  assert.ok(preview.includes("goes online at the time you pick. In this preview every one of them jumps to the full text lower on this page."));
  assert.ok(!/when you approve/.test(preview));
  // The button opens the same bold layout in the browser, not a plainer website version.
  assert.ok(preview.includes("open the whole issue in the reader's browser, in the same bold layout as the email, at /newsletter/49/read."));
  assert.ok(!/plainer|in its own layout/.test(preview));
});

Deno.test("the preview's note boxes stay inside the email's column, and the full issue has an orange bar and a jump link", async () => {
  const preview = (await buildIssue(row(FULL_ISSUE), SITE)).previewHtml;
  const note = preview.slice(preview.indexOf("<body>"), preview.indexOf("</div>", preview.indexOf("<body>")));
  const bar = preview.slice(preview.indexOf(`id="website-version"`), preview.indexOf("</div>", preview.indexOf(`id="website-version"`)));
  // Padding is inside the 600 px, not added to it (the boxes used to stick out 24 px on each side).
  assert.ok(/box-sizing: border-box; max-width: 600px/.test(note), "the note box can stick out");
  assert.ok(/box-sizing: border-box; max-width: 600px/.test(bar), "the bar over the full issue can stick out");
  // The bar over the full issue is unmistakably orange, not another black note.
  assert.ok(bar.includes("background: #FF5A36"));
  assert.ok(bar.includes("Full text of Issue #49 (readers get this same layout in their browser)"));
  assert.ok(!bar.includes("background: #1a1a1a"));
  // A dark frame so it cannot be read as the end of the orange email header above it.
  assert.ok(/border: 4px solid #[0-9A-Fa-f]{6}/.test(bar));
  // The note has a link to it, which stays on this page (the preview opens other links in a new tab).
  assert.ok(note.includes(`<a href="#website-version" target="_self" style=`));
  assert.ok(note.includes(">Jump to the full issue</a>"));
  assert.equal(count(preview, `id="website-version"`), 1);
});

Deno.test("the preview warns about forecast days that say Forecast unavailable, and only about those", async () => {
  const unavailable = "| Fri | ❓ | -- | Forecast unavailable |";
  const warning = "Some forecast days say Forecast unavailable because the weather service did not answer. Check the table before approving.";
  const withRow = (line: string) => FULL_ISSUE.replace("| Fri | ☀️ | 72°/56° | Mostly sunny |", line);
  assert.ok(FULL_ISSUE.includes("| Fri | ☀️ | 72°/56° | Mostly sunny |"));
  const note = (html: string) => html.slice(0, html.indexOf(`id="website-version"`));

  // A table with every day filled in has no warning, and the old made-up-values one is gone for good.
  const fine = (await buildIssue(row(FULL_ISSUE), SITE)).previewHtml;
  assert.ok(!fine.includes(warning));
  assert.ok(!/Check these numbers|made-up/.test(fine));
  // No table at all is not a gap either.
  const none = (await buildIssue(row(WRITER_ISSUE.replace(/\| Day[\s\S]*?\n\n/, "\n")), SITE)).previewHtml;
  assert.ok(!none.includes("Forecast gaps"));

  // Each way a day can be missing (the words, or the dashes in the temperatures) gives the warning, once.
  for (const line of [unavailable, "| Fri | ❓ | --/-- | Forecast unavailable |", "| Fri | ☀️ | -- | Sunny |", "| Fri | ☀️ | 72°/56° | forecast UNAVAILABLE today |"]) {
    const html = (await buildIssue(row(withRow(line)), SITE)).previewHtml;
    assert.equal(count(note(html), warning), 1, line);
    assert.ok(!/Check these numbers|made-up/.test(html), line);
  }
  // It is for the founder: the clip and the full issue never carry it.
  assert.ok(!email(withRow(unavailable)).includes("Forecast gaps"));
  assert.ok(!fullEmail(withRow(unavailable)).includes("Forecast gaps"));
});

Deno.test("the preview says which picture is the Community Pick's photo, and how many pictures the issue has", async () => {
  const note = (html: string) => html.slice(0, html.indexOf(`id="website-version"`));
  const pictures = (count: number) => {
    const all = ["![IMAGEONE sunset](https://images.unsplash.com/photo-one)", "![IMAGETWO skyline](https://images.unsplash.com/photo-two)", "![IMAGETHREE pier](https://images.unsplash.com/photo-three)", "![IMAGEFOUR bay](https://images.unsplash.com/photo-four)"];
    // The issue as FULL_ISSUE has it, with the first `count` pictures it was given (none of them are left in place).
    let markdown = FULL_ISSUE.replace(/!\[IMAGE(?:ONE|TWO|THREE)[^\n]*\n\n---\n\n/g, "");
    if (count > 0) markdown = markdown.replace("### 📋 Digest", `${all.slice(0, count).join("\n\n---\n\n")}\n\n---\n\n### 📋 Digest`);
    return markdown;
  };
  // Three pictures, as the writer gives them: nothing to say.
  const three = (await buildIssue(row(FULL_ISSUE), SITE)).previewHtml;
  assert.ok(!/This issue has/.test(note(three)));

  const four = await buildIssue(row(pictures(4)), SITE);
  assert.equal(four.parsed.images.length, 4);
  assert.equal(count(note(four.previewHtml), "This issue has 4 pictures; the second one is shown as the Community Pick photo."), 1);
  const two = await buildIssue(row(pictures(2)), SITE);
  assert.equal(two.parsed.images.length, 2);
  assert.equal(count(note(two.previewHtml), "This issue has 2 pictures; the second one is shown as the Community Pick photo."), 1);

  // With fewer than two there is no second picture, and the note does not claim one.
  const one = await buildIssue(row(pictures(1)), SITE);
  assert.equal(one.parsed.images.length, 1);
  assert.ok(note(one.previewHtml).includes("This issue has 1 picture and no second one, so the Community Pick will have no photo."));
  assert.ok(!/1 pictures/.test(one.previewHtml));
  const zero = await buildIssue(row(pictures(0)), SITE);
  assert.ok(note(zero.previewHtml).includes("This issue has no pictures, so the Community Pick will have no photo."));
  assert.ok(!note(zero.previewHtml).includes("the second one is shown"));
  // It is a note for the founder only.
  assert.ok(!email(pictures(4)).includes("This issue has"));
});

Deno.test("the clip's sections come in order, the Community Pick after the Week at a Glance and never first", () => {
  const clip = email(NAMED_PICK);
  const order = [
    "Tampa Pulse",
    "In Today's Pulse",
    "Pro Tip",
    "This Week at a Glance",
    "Community Pick",
    "Also in the full issue",
    "Opens in your browser",
    "Keep These Handy",
    "Share the Pulse",
    "Unsubscribe",
  ];
  const at = order.map((part) => clip.indexOf(part));
  order.forEach((part, i) => assert.ok(at[i] >= 0 && (i === 0 || at[i] > at[i - 1]), `${part} is missing or out of order`));
  // Of all the sections that have a heading, the pick is the fourth.
  const headings = clip.match(/In Today's Pulse|&#128161; Pro Tip|This Week at a Glance|&#9733; Community Pick|Also in the full issue/g);
  assert.deepEqual(headings, ["In Today's Pulse", "&#128161; Pro Tip", "This Week at a Glance", "&#9733; Community Pick", "Also in the full issue"]);

  // With no Week at a Glance written, the pick still has the cover, greeting and Pro Tip before it.
  const noGlance = email(NAMED_PICK.replace(/### This Week at a Glance[\s\S]*?\n\n---\n\n/, ""));
  assert.ok(!noGlance.includes("This Week at a Glance"));
  assert.ok(noGlance.indexOf("Community Pick") > noGlance.indexOf("Pro Tip"));
  assert.ok(noGlance.indexOf("Community Pick") > noGlance.indexOf("In Today's Pulse"));
});

Deno.test("the full issue comes in the issue's order, the Community Pick between the Hidden Gems and the Event Roundup", () => {
  const mail = fullEmail(FULL_ISSUE);
  // First mention of each, so nothing further up (such as the cover) may name the pick.
  const order = ["In Today's Pulse", "This Week at a Glance", "7-Day Weather Whisper", "On the Water", "Pro Tips", "Digest", "Hidden Gems", "Community Pick", "New in Town", "Event Roundup", "photo-three", "Unsubscribe"];
  const at = order.map((part) => mail.indexOf(part));
  order.forEach((part, i) => assert.ok(at[i] >= 0 && (i === 0 || at[i] > at[i - 1]), `${part} is missing or out of order`));
  // The full issue has no pointer to itself.
  assert.ok(!mail.includes("Read the Full Issue"));
  assert.ok(!mail.includes("/api/auth/sub"));
});

Deno.test("the clip shows the Community Pick's name, photo and first paragraph only, then a link to the rest", () => {
  const clip = email(NAMED_PICK);
  assert.ok(clip.includes(">Fred Hearns</h2>"));
  // The person's photo is whole: no crop parameters, unlike the cover picture.
  assert.ok(clip.includes(`<img src="https://images.unsplash.com/photo-two" alt="IMAGETWO skyline"`));
  assert.ok(clip.includes(`photo-one?w=1200&amp;h=800&amp;fit=crop`));
  assert.ok(!clip.includes("photo-two?"));
  // The first paragraph is in; the second is for the full issue.
  assert.ok(clip.includes("is getting a lot of buzz (240 upvotes, 88 comments). Found it behind a laundromat on Hillsborough."));
  assert.ok(!clip.includes("The kind of thing that reminds you"));
  assert.ok(fullEmail(NAMED_PICK).includes("The kind of thing that reminds you"));
  // Keep reading, to the same place as the big button.
  assert.ok(clip.includes(`${FULL_ISSUE_LINK} style="color: #B93417; text-decoration: underline;">Keep reading about Fred Hearns →</a>`));
  // Without a name the link still says what it is about.
  assert.ok(email(FULL_ISSUE).includes(">Keep reading about the Community Pick →</a>"));
  // The full issue tells all of it and has no such link.
  assert.ok(!fullEmail(NAMED_PICK).includes("Keep reading"));

  // The name is text: it cannot add markup to the heading or to the link.
  const hostile = email(FULL_ISSUE.replace("### ⭐ Community Pick", `### ⭐ Community Pick: Fred <script>x</script> "Q" & Co`));
  assert.ok(!/<script/i.test(hostile));
  assert.ok(hostile.includes("Keep reading about Fred &lt;script&gt;x&lt;/script&gt; &quot;Q&quot; &amp; Co →"));
  assert.ok(hostile.includes(">Fred &lt;script&gt;x&lt;/script&gt; &quot;Q&quot; &amp; Co</h2>"));

  // An issue with no pick written keeps no picture or link for it in the clip.
  const none = FULL_ISSUE.replace(/### ⭐ Community Pick[\s\S]*?\n\n---\n\n/, "");
  assert.ok(!email(none).includes("Keep reading"));
  assert.ok(!email(none).includes("photo-two"));
  assert.ok(fullEmail(none).includes("photo-two"));
});

Deno.test("the clip has one big button to the full issue, and every link to it is the same", () => {
  const clip = email(NAMED_PICK);
  assert.equal(count(clip, "Read the Full Issue →"), 1);
  assert.ok(clip.includes("Opens in your browser"));
  assert.ok(!clip.includes("Read the Full Issue on the web"));
  // The button: a full-width table, the link a block with padding, bold orange.
  const button = clip.match(new RegExp(`<table[^>]*width="100%"[^>]*><tr><td align="center" bgcolor="#FF5A36"[^>]*>${FULL_ISSUE_LINK.replace(/[?.]/g, "\\$&")} style="display: block;[^"]*font-weight: 900;[^"]*">`));
  assert.ok(button, "no wide button");
  assert.ok(button[0].includes("mso-padding-alt"));
  // Everything in the clip that opens the full issue does it the same way: the button, the slim link
  // under the Issue # bar, the pick's photo, the Keep reading link, the "+ N more" line and one row
  // for each section listed (the recap, the weather and eight more in this issue).
  const links = 1 + 1 + 1 + 1 + 1 + 10;
  assert.equal(count(clip, FULL_ISSUE_LINK), links);
  assert.equal(count(clip, "/api/auth/sub?token="), links);
  assert.equal(count(clip, `/api/auth/sub?token=t&to=/newsletter/49/read"`), links);
  // Not one of them still goes to the old page, which shows only the archive gate.
  assert.equal(count(clip, `&to=/newsletter/49"`), 0);
  // With no pick there is no photo and no Keep reading link; the rest stays.
  assert.equal(count(email(FULL_ISSUE.replace(/### ⭐ Community Pick[\s\S]*?\n\n---\n\n/, "")), FULL_ISSUE_LINK), links - 2);
  // The other buttons are what they were.
  assert.ok(clip.includes("Share your link →"));
  assert.ok(clip.includes("Follow @thetampapulse →"));
});

Deno.test("the whole clip is tappable: the slim link, the pick's photo, the rows and the more line all open the full issue, in readable colours", async () => {
  const clip = email(NAMED_PICK);
  const link = (style: string) => `${FULL_ISSUE_LINK} style="${style}"`;
  // Under the Issue # bar, before the yellow line, in dark ink on cream.
  assert.ok(clip.includes(`${link("color: #14182B; text-decoration: underline;")}>Tap to read the full issue →</a>`));
  assert.ok(clip.indexOf("Tap to read the full issue →") > clip.indexOf("Issue #49 &middot;"));
  assert.ok(clip.indexOf("Tap to read the full issue →") < clip.indexOf("In Today's Pulse"));
  // The pick's photo is a link, around the whole picture, with no border.
  assert.ok(clip.includes(`${link("display: block; border: 0; color: #14182B; text-decoration: none;")}><img src="https://images.unsplash.com/photo-two" alt="IMAGETWO skyline"`));
  // The first picture is not: it is not the pick's.
  assert.ok(!clip.includes(`${link("display: block; border: 0; color: #14182B; text-decoration: none;")}><img src="https://images.unsplash.com/photo-one`));
  // Each row of "Also in the full issue" links its name (and the line under it).
  for (const name of ["Last week&#39;s Recap", "7-Day Weather", "On the Water", "Marv&#39;s Tampa Pro Tips", "Digest", "Hidden Gems", "New in Town", "Civic &amp; Community", "Upcoming Features", "Event Roundup"]) {
    assert.ok(clip.includes(`${link("display: block; padding: 11px 0; color: #14182B; text-decoration: none;")}><span style="color: #14182B;">${name}</span>`), `the ${name} row is not a link`);
  }
  // The tap target is the whole row (the padding is on the link), not just the lines of text.
  assert.ok(!/<td valign="top" style="padding: 11px 0;[^"]*">[^<]*<a href="[^"]*" class="cta-btn" style="display: block/.test(clip), "the padding is outside the link");
  // The "+ N more" line is a link too.
  assert.ok(clip.includes(`${link("color: #B93417; text-decoration: underline;")}>+ 1 more event in the full issue</a>`));
  // No link of the clip is left to a browser's own colour: each has its colour written in.
  for (const tag of clip.match(new RegExp(`${FULL_ISSUE_LINK.replace(/[?.]/g, "\\$&")}[^>]*>`, "g")) ?? []) {
    assert.ok(/style="[^"]*color: #[0-9A-Fa-f]{6}/.test(tag), `no colour on ${tag}`);
    assert.ok(!/color: (?:#0000ee|blue|#0000FF)/i.test(tag), `a blue link: ${tag}`);
  }

  // The preview turns every one of them into a jump to the full text.
  const preview = (await buildIssue(row(NAMED_PICK), SITE)).previewHtml;
  const jumps = count(preview, `<a href="#website-version" target="_self" class="cta-btn"`);
  assert.equal(jumps, count(clip, FULL_ISSUE_LINK));
  assert.equal(count(preview, "/api/auth/sub"), 0);
  assert.ok(preview.includes(`<a href="#website-version" target="_self" class="cta-btn" style="display: block; border: 0; color: #14182B; text-decoration: none;"><img`));
  assert.ok(preview.includes(`<a href="#website-version" target="_self" class="cta-btn" style="color: #14182B; text-decoration: underline;">Tap to read the full issue →</a>`));
  assert.ok(preview.includes(`target="_self" class="cta-btn" style="color: #B93417; text-decoration: underline;">+ 1 more event in the full issue</a>`));
  // The full issue under it has no link to itself.
  assert.ok(!websiteVersion(preview).includes(`class="cta-btn"`));
  assert.ok(!fullEmail(NAMED_PICK).includes("Tap to read the full issue"));
});

Deno.test("a Community Pick of one paragraph is shown whole in the clip, with no Keep reading link", () => {
  // The pick's second paragraph taken out: what is left is one paragraph, and the clip tells all of it.
  const single = NAMED_PICK.replace(/\n>\n> \*The kind of thing[^\n]*\*\n/, "\n");
  assert.ok(!single.includes("The kind of thing that reminds you"), "the test did not cut the second paragraph");
  assert.equal(parseNewsletterMarkdown(49, single).communityPickBody.flatMap((p) => p.split(/\n\s*\n/)).filter((p) => p.trim()).length, 1);
  const clip = email(single);
  assert.ok(clip.includes(">Fred Hearns</h2>"));
  assert.ok(clip.includes("is getting a lot of buzz (240 upvotes, 88 comments). Found it behind a laundromat on Hillsborough."));
  assert.ok(!clip.includes("Keep reading"), "a pick that is already whole has nothing more to read");
  // The photo still opens the full issue, and the big button is there as always.
  assert.ok(clip.includes(`${FULL_ISSUE_LINK} style="display: block; border: 0; color: #14182B; text-decoration: none;"><img src="https://images.unsplash.com/photo-two"`));
  assert.equal(count(clip, "Read the Full Issue →"), 1);
  assert.equal(count(clip, FULL_ISSUE_LINK), 1 + 1 + 1 + 1 + 10, "the Keep reading link is the only one gone");
  // Two paragraphs still get it (the clip shows the first and points at the rest).
  assert.ok(email(NAMED_PICK).includes("Keep reading about Fred Hearns →"));
  // The full issue is the same either way.
  assert.ok(!fullEmail(single).includes("Keep reading"));
});

Deno.test("the clip leaves out the later sections but lists each one with how much is in it", () => {
  const clip = email(FULL_ISSUE);
  for (const part of ["Also in the full issue", "Last week&#39;s Recap", "7-Day Weather", "7 days", "On the Water", "1 update", "Marv&#39;s Tampa Pro Tips", "5 tips", "Digest", "5 stories", "Hidden Gems", "3 gems", "New in Town", "1 item", "Civic &amp; Community", "Upcoming Features", "1 feature", "Event Roundup", "5 events"]) {
    assert.ok(clip.includes(part), `the clip does not list ${part}`);
  }
  // Listed in the order the full issue has them.
  const order = ["7-Day Weather", "On the Water", "Marv&#39;s Tampa Pro Tips", "Digest", "Hidden Gems", "New in Town", "Civic &amp; Community", "Upcoming Features", "Event Roundup"];
  const listed = order.map((name) => clip.indexOf(`>${name}</span>`));
  listed.forEach((at, i) => assert.ok(at >= 0 && (i === 0 || at > listed[i - 1]), `${order[i]} is missing or out of order`));
  // Only what is in the full issue is listed: the writer's plain issue has no water, new in town, civic, upcoming or recap.
  const plain = email(WRITER_ISSUE);
  for (const part of ["Digest", "5 stories", "Hidden Gems", "3 gems", "Event Roundup", "5 events", "5 tips"]) assert.ok(plain.includes(part), part);
  for (const part of [">On the Water</span>", ">New in Town</span>", "Civic &amp; Community</span>", ">Upcoming Features</span>", "Recap</span>"]) {
    assert.ok(!plain.includes(part), `the plain issue lists ${part}`);
  }
  // A single item is "1 story", not "1 stories".
  const one = email(WRITER_ISSUE.replace(/(### 📋 Digest\n\n- .*\n)(?:- .*\n)+/, "$1"));
  assert.ok(one.includes("1 story"));
  assert.ok(!one.includes("1 stories"));
  // An issue with nothing after the Week at a Glance has no empty list, only the button.
  const [header, greeting, proTip, glance, , , , , , , closer, footer] = WRITER_ISSUE.split("\n---\n").map((part) => part.trim());
  const bare = email([header, greeting, proTip, glance, closer, footer].join("\n\n---\n\n") + "\n");
  assert.ok(!bare.includes("Also in the full issue"));
  assert.ok(!bare.includes("Community Pick"));
  assert.ok(bare.includes("Read the Full Issue →"));
});

// What an "Also in the full issue" row shows under its name: the grey line.
const HOOK_STYLE = `<span style="display: block; margin-top: 2px; font-size: 14px; line-height: 1.4; font-weight: 400; color: #5A6072;">`;
const hookAfter = (clip: string, name: string) => {
  const start = clip.indexOf(`>${name}</span>`);
  assert.ok(start >= 0, `${name} is not listed`);
  const rest = clip.slice(start + name.length + 8);
  return rest.startsWith(HOOK_STYLE) ? rest.slice(HOOK_STYLE.length, rest.indexOf("</span>")) : null;
};

Deno.test("each section in the 'Also in the full issue' list shows its first bold headline under its name", () => {
  const clip = email(FULL_ISSUE);
  // The first item with a bold headline, in grey, stars gone; the counts stay where they were.
  assert.equal(hookAfter(clip, "Marv&#39;s Tampa Pro Tips"), "Riverwalk Winter Market");
  assert.equal(hookAfter(clip, "Digest"), "The best pho spot nobody mentions");
  assert.equal(hookAfter(clip, "Hidden Gems"), "Seminole Heights food crawl");
  assert.equal(hookAfter(clip, "Event Roundup"), "Riverwalk Winter Market");
  assert.ok(clip.includes(">5 tips</td>") && clip.includes(">5 stories</td>") && clip.includes(">3 gems</td>") && clip.includes(">5 events</td>"));
  // Sections whose items have no bold headline get no line, and neither do the recap and the weather.
  for (const name of ["On the Water", "New in Town", "Civic &amp; Community", "Upcoming Features", "7-Day Weather", "Last week&#39;s Recap"]) {
    assert.equal(hookAfter(clip, name), null, `${name} has a hook line`);
  }
  // Only the first headline of each section, in the clip; the later ones are for the full issue.
  assert.ok(!clip.includes("Ybor City coffee tuck"));
  assert.equal(count(clip, HOOK_STYLE), 4);
  // The full issue has no such list.
  assert.ok(!fullEmail(FULL_ISSUE).includes(HOOK_STYLE));

  // The first item with a bold headline counts, even when the items before it have none; an emoji before it is not shown.
  const later = FULL_ISSUE.replace("- 🔥 **The best pho spot nobody mentions**.", "- Plain first line.\n- 🔥 **The best pho spot nobody mentions**.");
  assert.equal(hookAfter(email(later), "Digest"), "The best pho spot nobody mentions");

  // Text, not markup; long headlines are cut at a word, near 80 characters, with an ellipsis.
  const hostile = email(FULL_ISSUE.replace("**The best pho spot nobody mentions**", `**<b>Pho</b> & "Co" nobody mentions**`));
  assert.equal(hookAfter(hostile, "Digest"), "&lt;b&gt;Pho&lt;/b&gt; &amp; &quot;Co&quot; nobody mentions");
  const long = "The best pho spot nobody mentions is hiding behind a laundromat on Hillsborough Avenue near the interstate";
  const cut = hookAfter(email(FULL_ISSUE.replace("**The best pho spot nobody mentions**", `**${long}**`)), "Digest") ?? "";
  assert.equal(cut, "The best pho spot nobody mentions is hiding behind a laundromat on Hillsborough…");
  assert.ok(cut.length <= 81 && long.startsWith(cut.slice(0, -1)));
  assert.ok(!cut.includes("**"));
  // Exactly 80 characters is kept whole, and a comma or full stop before the cut does not stay.
  const exact = "A".repeat(10) + " " + "b".repeat(69);
  assert.equal(exact.length, 80);
  assert.equal(hookAfter(email(FULL_ISSUE.replace("**The best pho spot nobody mentions**", `**${exact}**`)), "Digest"), exact);
  const comma = hookAfter(email(FULL_ISSUE.replace("**The best pho spot nobody mentions**", `**${"word ".repeat(15)}one, two, three, four**`)), "Digest") ?? "";
  assert.ok(comma.endsWith("…") && !/[,.\s]…$/.test(comma), comma);
  // A word longer than the cut is cut where it stands.
  const solid = hookAfter(email(FULL_ISSUE.replace("**The best pho spot nobody mentions**", `**${"x".repeat(100)}**`)), "Digest") ?? "";
  assert.equal(solid, `${"x".repeat(80)}…`);
  // The cut never leaves a small joining word hanging ("without buying a…"), and never splits an emoji.
  const dangling = hookAfter(email(FULL_ISSUE.replace("**The best pho spot nobody mentions**", `**${"word ".repeat(15)}a ticket for the show tonight**`)), "Digest") ?? "";
  assert.ok(dangling.endsWith("…") && !/\b(a|an|the|and|or|of|to|in|on|at|for|with|by|from|as)…$/i.test(dangling), dangling);
  const emoji = hookAfter(email(FULL_ISSUE.replace("**The best pho spot nobody mentions**", `**${"😀".repeat(100)}**`)), "Digest") ?? "";
  assert.equal(emoji, `${"😀".repeat(80)}…`);
  // A headline of 72 characters now fits whole.
  const ticket = "You can walk three big light displays this week without buying a ticket.";
  assert.equal(hookAfter(email(FULL_ISSUE.replace("**The best pho spot nobody mentions**", `**${ticket}**`)), "Digest"), ticket);
});

Deno.test("the week at a glance shows the first six lines and says how many more are in the full issue", () => {
  const lines = Array.from({ length: 9 }, (_, i) => `${i + 1}. GLANCEMARK${i + 1} at Pier. Friday December 04`).join("\n");
  const markdown = FULL_ISSUE.replace(/(### This Week at a Glance\n\n)(?:\d\. .*\n?)+/, (_, heading) => `${heading}${lines}\n`);
  const clip = email(markdown);
  for (let i = 1; i <= 6; i++) assert.ok(clip.includes(`GLANCEMARK${i} `), `line ${i} is missing`);
  for (let i = 7; i <= 9; i++) assert.ok(!clip.includes(`GLANCEMARK${i} `), `line ${i} should wait for the full issue`);
  // The line says "events" (not "days and events") and is a link to the full issue.
  assert.ok(clip.includes(`${FULL_ISSUE_LINK} style="color: #B93417; text-decoration: underline;">+ 3 more events in the full issue</a>`));
  assert.ok(!clip.includes("days and events"));
  for (let i = 1; i <= 9; i++) assert.ok(fullEmail(markdown).includes(`GLANCEMARK${i} `), `the full issue is missing line ${i}`);
  assert.ok(!fullEmail(markdown).includes("more events in the full issue"));
  // One over reads right too ("1 more event"), and six or fewer say nothing.
  const seven = FULL_ISSUE.replace(/(### This Week at a Glance\n\n)(?:\d\. .*\n?)+/, (_, heading) => `${heading}${lines.split("\n").slice(0, 7).join("\n")}\n`);
  assert.ok(email(seven).includes(">+ 1 more event in the full issue</a>"));
  assert.ok(!email(seven).includes("1 more events"));
  const six = email(FULL_ISSUE.replace(/(### This Week at a Glance\n\n)(?:\d\. .*\n?)+/, (_, heading) => `${heading}${lines.split("\n").slice(0, 6).join("\n")}\n`));
  assert.ok(!six.includes("more event") && !six.includes("more day"));
});

// The words of a line of the issue, lower case: what the reader sees, apart from punctuation.
const wordsOf = (text: string) => text.toLowerCase().replace(/[’']/g, "").match(/[a-z0-9]+/g) ?? [];
const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " ", "&zwnj;": "" };
const visibleWords = (html: string) =>
  wordsOf(
    html
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<head[\s\S]*?<\/head>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&[#a-z0-9]+;/gi, (entity) => ENTITIES[entity.toLowerCase()] ?? " "),
  );

/**
 * The lines of the issue that the page does not show. A line counts as shown when
 * at least three in four of its words are on the page, in order (every run of four
 * words for a long line). The calendar and the table split their lines up, so
 * those are judged by words alone.
 */
function missingLines(markdown: string, html: string): string[] {
  const words = visibleWords(html);
  const page = ` ${words.join(" ")} `;
  const set = new Set(words);
  const missing: string[] = [];
  let section = "";
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#{2,3} /.test(line)) section = line.replace(/^#+ /, "");
    // Pictures and the banner are checked by their own tests; a table's header row is not shown.
    if (!line || line === "---" || line.startsWith("#") || line.startsWith("![") || line.startsWith("[![") || /^\|[\s:|-]+\|$/.test(line) || /^\|\s*Day\s*\|/i.test(line)) continue;
    const clean = line.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`>|]/g, " ").replace(/^\s*(?:[-•]|\d+\.)\s+/, "");
    const w = wordsOf(clean);
    if (!w.length) continue;
    const loose = w.filter((x) => set.has(x)).length / w.length;
    let share = loose;
    if (w.length >= 4 && !/glance/i.test(section) && !line.startsWith("|")) {
      let hit = 0;
      for (let i = 0; i + 4 <= w.length; i++) if (page.includes(` ${w.slice(i, i + 4).join(" ")} `)) hit++;
      share = hit / (w.length - 3);
    }
    if (share < 0.75) missing.push(line);
  }
  return missing;
}

Deno.test("the preview shows every line of the issue, though the email is only a clip of it", async () => {
  for (const markdown of [FULL_ISSUE, NAMED_PICK, WRITER_ISSUE]) {
    // buildIssue's parsed issue carries the goodbye the issue wrote, as in the sent email.
    const { previewHtml, parsed } = await buildIssue(row(markdown), SITE);
    assert.deepEqual(missingLines(markdown, websiteVersion(previewHtml)), [], "the preview's full issue misses lines");
    const full = renderFullIssueHTML(parsed, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0);
    assert.deepEqual(missingLines(markdown, full), [], "the full email misses lines");
    // The check can tell: the clip alone leaves lines out.
    assert.ok(missingLines(markdown, email(markdown)).length > 3, "the clip should not hold the whole issue");
  }
});

Deno.test("the clip's size does not depend on how long the later sections are, and stays under 45,000 bytes", () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `- 🎄 **Filler headline number ${i}.** ${"A long sentence about nothing in particular, written to take room. ".repeat(4)}`).join("\n");
  const grown = (n: number) =>
    NAMED_PICK
      .replace("### 📋 Digest\n\n", `### 📋 Digest\n\n${filler(n)}\n`)
      .replace("### 💎 Hidden Gems\n\n", `### 💎 Hidden Gems\n\n${filler(n)}\n`)
      .replace("### 🌊 On the Water\n\n", `### 🌊 On the Water\n\n${filler(n)}\n`)
      .replace("### 🎉 What's Happenin'. Event Roundup\n\n", `### 🎉 What's Happenin'. Event Roundup\n\n${filler(n)}\n`)
      // The Community Pick's later paragraphs and the issue's own list of lines may grow too.
      .replace("*The kind of thing that reminds you", `${"More about the pick, in a long paragraph. ".repeat(60)}\n>\n> *The kind of thing that reminds you`);
  const small = bytes(email(grown(1)));
  const large = bytes(email(grown(60)));
  assert.ok(small < 45_000, `${small} bytes`);
  assert.ok(large < 45_000, `${large} bytes`);
  // Only the counts ("1 story", "61 stories") change.
  assert.ok(Math.abs(large - small) < 60, `${small} against ${large} bytes`);
  // The whole issue has no such limit, and is far bigger.
  assert.ok(bytes(fullEmail(grown(60))) > large + 100_000);
});

Deno.test("the issue's own goodbye is in the email that is sent, in place of the stock line", async () => {
  const stock = "I write this every week"; // the stock line for issue 49 (14 and up rotate)
  const sent = async (markdown: string) => {
    const { parsed, previewHtml } = await buildIssue(row(markdown), SITE);
    return [renderNewsletterHTML(parsed, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0), previewHtml, renderFullIssueHTML(parsed, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0)];
  };
  assert.ok(getMarvSignoff(49).startsWith(stock));

  const [clip, preview, full] = await sent(FULL_ISSUE.replace("Stop reading, start going.", "Stop <b>reading</b>, **start** going."));
  for (const html of [clip, preview, full]) {
    assert.ok(html.includes("That&#39;s the week, Tampa. Stop &lt;b&gt;reading&lt;/b&gt;, <strong>start</strong> going."));
    assert.ok(html.includes("Marv 🚀"));
    assert.ok(!html.includes(stock), "two goodbyes");
  }
  // In the clip it follows the big button; in the full issue it follows the last picture.
  assert.ok(clip.indexOf("That&#39;s the week") > clip.indexOf("Opens in your browser"));
  assert.ok(full.indexOf("That&#39;s the week") > full.indexOf("photo-three"));
  // The preview has it twice, once in each, and the one in the full issue is after the last picture.
  assert.equal(count(preview, "That&#39;s the week"), 2);
  assert.ok(preview.lastIndexOf("That&#39;s the week") > preview.indexOf("photo-three"));
  // An issue that wrote none still gets signed off.
  for (const html of await sent(FULL_ISSUE.replace(/\nThat's the week[\s\S]*?Marv 🚀\n/, "\n"))) {
    assert.ok(!html.includes("the week, Tampa"));
    assert.ok(html.includes(stock));
  }
});

Deno.test("in the preview every link to the full issue jumps to the full text under it, the real email keeps its links", async () => {
  const built = await buildIssue(row(NAMED_PICK), SITE);
  const preview = built.previewHtml;
  const clip = email(NAMED_PICK);
  const links = count(clip, FULL_ISSUE_LINK);
  assert.ok(links >= 2, "the button and the Keep reading link");

  // All of them are rewritten, not just the first.
  const jump = `<a href="#website-version" target="_self" class="cta-btn"`;
  assert.equal(count(preview, jump), links);
  assert.ok(preview.includes(`${jump} style="display: block;`));
  assert.ok(preview.includes(`${jump} style="color: #B93417; text-decoration: underline;">Keep reading about Fred Hearns →</a>`));
  assert.ok(preview.includes(`id="website-version"`));
  assert.equal(count(preview, `id="website-version"`), 1);
  // The target is on the page, after the links that point at it.
  assert.ok(preview.indexOf(`id="website-version"`) > preview.lastIndexOf(jump));
  // Nothing in the preview still leaves it for the site, and no sample token is left.
  assert.ok(!preview.includes("/api/auth/sub"));
  assert.ok(!preview.includes("preview-token"));
  assert.ok(!preview.includes("token=preview-token&to=/newsletter/49"));
  assert.ok(!preview.includes("token=preview-token&to=/newsletter/49/read"));

  // The email that really goes out opens the issue with the subscriber's own link.
  assert.ok(clip.includes(`/api/auth/sub?token=t&to=/newsletter/49/read"`));
  assert.ok(!clip.includes("#website-version"));
  assert.ok(!clip.includes(`target="_self"`));
  // Each subscriber's link carries their own token.
  const theirs = renderNewsletterHTML(parseNewsletterMarkdown(49, NAMED_PICK), SITE, `${SITE}/unsubscribe?token=abc`, 49, "abc", "s", 0);
  assert.equal(count(theirs, `<a href="${SITE}/api/auth/sub?token=abc&to=/newsletter/49/read" class="cta-btn"`), links);
});

Deno.test("a dollar sign or a link-like text in an issue cannot stop the preview rewriting all its links", async () => {
  const markdown = NAMED_PICK.replace("Trust me on this one.", () => "Cost: $& $' $1 $$ and the link text <a href=\"x\" class=\"cta-btn\">");
  const { previewHtml } = await buildIssue(row(markdown), SITE);
  assert.ok(previewHtml.includes("Cost: $&amp; $&#39; $1 $$ and the link text &lt;a href=&quot;x&quot; class=&quot;cta-btn&quot;&gt;"));
  // Every one of the clip's links to the full issue is a jump, none is missed or added.
  assert.equal(count(previewHtml, `<a href="#website-version" target="_self" class="cta-btn"`), count(email(markdown), FULL_ISSUE_LINK));
  assert.ok(count(previewHtml, `<a href="#website-version" target="_self" class="cta-btn"`) >= 15);
  assert.ok(!previewHtml.includes("/api/auth/sub"));
});

Deno.test("the email's layout never rewrites what the issue says", () => {
  const glance = [
    "Night Market, December 05, 06 and 07 @ Pier",
    "Winter Village, skating show on Wednesday December 09",
    "Jingle Night, free carols on Friday December 04 @ Curtis Hixon Park",
    "Saturday, December 05: a long day of markets",
  ].map((line, i) => `${i + 1}. ${line}`).join("\n");
  const markdown = FULL_ISSUE
    .replace(/(### This Week at a Glance\n\n)(?:\d\. .*\n?)+/, (_, heading) => `${heading}${glance}\n`)
    .replace("Tampa's got a lot going on this week.", "**This is a big week for the whole Bay. Do not miss it.** Tampa's busy.")
    .replace("**Tampa Riverwalk by bike**.", "**Coast Bike** rents")
    .replace("IMAGEONE sunset", "IMAGEONE sunset. Photo: A. Person, CC BY-SA 4.0.");
  // The top of the issue is in the clip; the Digest is for the full issue.
  const inClip = [
    "05, 06 and 07 @ Pier",
    "Skating show on Wednesday December 09",
    "Free carols on Friday December 04 @ Curtis Hixon Park",
    "Saturday, December 05: a long day of markets",
    "<strong>This is a big week for the whole Bay. Do not miss it.</strong>",
    `href="https://creativecommons.org/licenses/by-sa/4.0/"`,
  ];
  const clip = email(markdown);
  for (const kept of inClip) assert.ok(clip.includes(kept), `the clip is missing ${kept}`);
  const full = fullEmail(markdown);
  for (const kept of [...inClip, "<strong>Coast Bike</strong> rents"]) assert.ok(full.includes(kept), `the full issue is missing ${kept}`);
  assert.ok(!clip.includes("Coast Bike"));
});

Deno.test("dollar signs in issue text survive the preview", async () => {
  const text = "Deals $& $' $1 $$ tonight";
  const built = await buildIssue(row(FULL_ISSUE.replace("CIVICMARK park cleanup", () => text)), SITE);
  assert.ok(built.previewHtml.includes("Deals $&amp; $&#39; $1 $$ tonight"));
  assert.equal(built.previewHtml.match(/<\/body>/g)?.length, 1);
  // It is in the full issue under the clip, not in the clip.
  assert.ok(websiteVersion(built.previewHtml).includes("Deals $&amp; $&#39; $1 $$ tonight"));
  assert.ok(!email(FULL_ISSUE.replace("CIVICMARK park cleanup", () => text)).includes("Deals"));
});

Deno.test("the preview and hash are the same on every build, and follow a change that only the full issue shows", async () => {
  const first = await buildIssue(row(NAMED_PICK), SITE);
  const second = await buildIssue(row(NAMED_PICK), SITE);
  assert.equal(first.hash, second.hash);
  assert.equal(first.previewHtml, second.previewHtml);
  assert.equal(email(NAMED_PICK), email(NAMED_PICK));
  assert.equal(fullEmail(NAMED_PICK), fullEmail(NAMED_PICK));
  assert.match(first.hash, /^[0-9a-f]{64}$/);

  // The email does not show the Civic section or the pick's second paragraph, but the approval covers them.
  for (const [from, to] of [["CIVICMARK park cleanup", "CIVICMARK park cleanup, now bigger"], ["The kind of thing that reminds you", "The kind of thing that tells you"]]) {
    const changed = NAMED_PICK.replace(from, to);
    assert.equal(email(changed), email(NAMED_PICK), `the clip should not show ${from}`);
    const built = await buildIssue(row(changed), SITE);
    assert.notEqual(built.previewHtml, first.previewHtml);
    assert.notEqual(built.hash, first.hash);
  }
});

Deno.test("the hash is repeatable and covers number, date, text, subject and preview", async () => {
  const first = await buildIssue(row(WRITER_ISSUE), SITE);
  const second = await buildIssue(row(WRITER_ISSUE), SITE);
  assert.equal(first.hash, second.hash);
  assert.match(first.hash, /^[0-9a-f]{64}$/);
  const expected = createHash("sha256")
    .update(JSON.stringify(["tp-nl-v1", 49, "2026-12-04", WRITER_ISSUE, "Issue #49", first.previewHtml]))
    .digest("hex");
  assert.equal(first.hash, expected);

  const crlf = await buildIssue(row(WRITER_ISSUE.replace(/\n/g, "\r\n")), SITE);
  assert.equal(crlf.hash, first.hash);

  const changed = [
    await buildIssue(row(WRITER_ISSUE.replace("Jazz on the Lawn", "Jazz on the Roof")), SITE),
    // A change far down the issue.
    await buildIssue(row(WRITER_ISSUE.replace("Oldsmar Sunday flea market", "Oldsmar Saturday flea market")), SITE),
    // A change that shows nowhere in the preview still counts.
    await buildIssue(row(`${WRITER_ISSUE}\n`), SITE),
    await buildIssue(row(WRITER_ISSUE, { issue_date: "2026-12-11" }), SITE),
    await buildIssue(row(WRITER_ISSUE, { issue_number: 50 }), SITE),
    await buildIssue(row(WRITER_ISSUE), "https://www.mytampapulse.com"),
  ];
  const hashes = new Set([first.hash, ...changed.map((b) => b.hash)]);
  assert.equal(hashes.size, changed.length + 1);
});

// ── What the clip keeps of the greeting, the Pro Tip and the goodbye ──

/** The issue with its greeting paragraph (the one that starts "Tampa's got a lot going on") replaced. */
const withGreeting = (greeting: string) => FULL_ISSUE.replace(/Tampa's got a lot going on this week\.[^\n]*\n/, () => `${greeting}\n`);
const LONG_GREETING = [
  "LEDEMARK is the bold first sentence of this greeting.",
  "FIRSTMARK Alabama plays Cincinnati in the Gasparilla Bowl at Raymond James Stadium on Friday, with a 2:30 PM kickoff.",
  "Saturday night belongs to the boats on the Hillsborough River, and watching them costs nothing.",
  "SECONDMARK The Buccaneers take on the Saints in the same stadium Sunday at 1:00 PM.",
  "Across the bay, the Mega Night Christmas Market fills the St. Pete Pier with Asian street food for three days and charges no admission.",
  "THIRDMARK Lolita's Wine Market serves its final night Wednesday after nearly a decade, so go raise a glass.",
  "The quiet pick is the free cigar museum north of Ybor's main strip, open weekdays only.",
  "Full breakdown below.",
].join(" ");

Deno.test("the clip's greeting is its bold first sentence and one paragraph, and does not point at a breakdown below", async () => {
  const markdown = withGreeting(LONG_GREETING);
  const clip = email(markdown);
  assert.ok(clip.includes("LEDEMARK is the bold first sentence of this greeting.</p>"));
  assert.ok(clip.includes("font-weight: 800; letter-spacing: -0.2px; color: #14182B;\">LEDEMARK"), "the first sentence is not the bold line");
  // One paragraph after it, cut at a sentence end.
  assert.ok(clip.includes("FIRSTMARK Alabama plays Cincinnati"));
  assert.ok(clip.includes("watching them costs nothing.</p>"));
  for (const gone of ["SECONDMARK", "THIRDMARK", "quiet pick is the free cigar museum", "Full breakdown below"]) {
    assert.ok(!clip.includes(gone), `the clip still has ${gone}`);
  }
  // The full issue, and so the preview's full section, keeps all of it, in the order it was written.
  const full = fullEmail(markdown);
  for (const kept of ["LEDEMARK", "FIRSTMARK", "SECONDMARK", "THIRDMARK", "quiet pick is the free cigar museum", "Full breakdown below."]) {
    assert.ok(full.includes(kept), `the full issue is missing ${kept}`);
  }
  const { previewHtml } = await buildIssue(row(markdown), SITE);
  assert.ok(websiteVersion(previewHtml).includes("Full breakdown below."));
  assert.ok(!previewHtml.slice(0, previewHtml.indexOf(`id="website-version"`)).includes("Full breakdown below"));

  // When the paragraph that is kept is the one that ends so, the ending says what is true in a clip.
  const short = email(withGreeting("LEDEMARK is the bold first sentence of this greeting. FIRSTMARK a short second paragraph. Full breakdown below."));
  assert.ok(short.includes("FIRSTMARK a short second paragraph. The full breakdown is one tap away.</p>"));
  assert.ok(!short.includes("Full breakdown below"));
  // The same line with its stars is kept intact, and a greeting with other endings is not touched.
  assert.ok(email(withGreeting("LEDEMARK is the bold first sentence of this greeting. FIRSTMARK a short second paragraph, which is plain.")).includes("FIRSTMARK a short second paragraph, which is plain.</p>"));
  // A greeting of several paragraphs: the clip keeps the first one after the bold line only.
  const paragraphs = email(withGreeting("LEDEMARK is the bold first sentence of this greeting. FIRSTMARK is the next thing to know about the week, said in a few words.\n\nSECONDMARK is its own paragraph.\n\nTHIRDMARK is a last one. Full breakdown below."));
  assert.ok(paragraphs.includes("FIRSTMARK is the next thing") && !paragraphs.includes("SECONDMARK") && !paragraphs.includes("THIRDMARK"));
  // Nothing but the first sentence: just the bold line.
  const lone = email(withGreeting("LEDEMARK is the bold first sentence of this greeting."));
  assert.ok(lone.includes("LEDEMARK is the bold first sentence of this greeting.</p>"));
});

const TIP = "TIPONE is a short first sentence about parking, and it goes on a little. Park in the William F. Poe Garage for a flat $10, then walk south into the park and claim a spot along the river early. TIPTWO the VIP area is sold out, so do not plan around it. TIPTHREE bring a real layer for the riverbank.";
const withTip = (tip: string) => FULL_ISSUE.replace(/> \*The Riverwalk Winter Market is the big one this week\.[^\n]*\*/, () => `> *${tip}*`);

Deno.test("the clip shows the first reading block of the Pro Tip, cut at a sentence end, and the full issue shows all of it", async () => {
  const markdown = withTip(TIP);
  const clip = email(markdown);
  // Two sentences (the first is under 140 characters), not cut at "William F." and never mid-sentence.
  assert.ok(clip.includes("TIPONE is a short first sentence about parking, and it goes on a little. Park in the William F. Poe Garage for a flat $10, then walk south into the park and claim a spot along the river early.</p>"));
  assert.ok(!clip.includes("TIPTWO") && !clip.includes("TIPTHREE"));
  const full = fullEmail(markdown);
  assert.ok(full.includes("TIPTWO the VIP area is sold out, so do not plan around it. TIPTHREE bring a real layer for the riverbank.</p>"));
  // The preview shows the clip's tip first and the whole tip in the full issue.
  const { previewHtml } = await buildIssue(row(markdown), SITE);
  assert.ok(!previewHtml.slice(0, previewHtml.indexOf(`id="website-version"`)).includes("TIPTWO"));
  assert.ok(websiteVersion(previewHtml).includes("TIPTWO"));

  // Bold text is never cut in two: the block goes on to where the bold ends.
  const bold = email(withTip("Start early at the park, where the **big lawn. And the pier** fill up fast on Saturday, so plan to be there before nine in the morning to get a good spot by the water. TIPTWO is for later, and it is long enough to be a block of its own in the full issue."));
  assert.ok(bold.includes("<strong>big lawn. And the pier</strong> fill up fast on Saturday, so plan to be there before nine in the morning to get a good spot by the water.</p>"));
  assert.ok(!bold.includes("TIPTWO"));
  assert.equal(count(bold, "<strong>big lawn"), 1);

  // A tip that is short enough, or one long sentence, is shown whole.
  assert.ok(email(withTip("TIPONE is short. TIPTWO is short too.")).includes("TIPONE is short. TIPTWO is short too.</p>"));
  const oneSentence = `TIPONE ${"is one very long sentence with no full stop in it, ".repeat(4)}and it ends here.`;
  assert.ok(email(withTip(oneSentence)).includes(`${oneSentence}</p>`));
  // An issue with no Pro Tip has none in the clip either.
  assert.ok(!email(FULL_ISSUE.replace(/### 💡 Pro Tip[\s\S]*?\n\n---\n\n/, "")).includes("Pro Tip</p>"));
});

const CLOSER = "That's the week, Tampa. CLOSEMARK one is the first thing Marv says.\n\nCLOSEMARK two is another paragraph about the week.\n\nSee you next Thursday.\n\nMarv 🚀";

Deno.test("the clip's goodbye is the last two paragraphs of the issue's closer, and the full issue keeps all of it", async () => {
  const markdown = FULL_ISSUE.replace(/That's the week, Tampa\.[\s\S]*?Marv 🚀/, () => CLOSER);
  assert.ok(markdown.includes("CLOSEMARK two"), "the test did not change the closer");
  const { parsed, previewHtml } = await buildIssue(row(markdown), SITE);
  assert.equal((parsed as { closer?: string }).closer, CLOSER);
  const args = [parsed, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0] as const;
  const clip = renderNewsletterHTML(...args);
  const full = renderFullIssueHTML(...args);

  assert.ok(clip.includes("See you next Thursday.<br /><br />Marv 🚀</p>"));
  assert.ok(!clip.includes("CLOSEMARK") && !clip.includes("That&#39;s the week"));
  // It still follows the big button, and the ticket button still follows it.
  assert.ok(clip.indexOf("See you next Thursday.") > clip.indexOf("Opens in your browser"));
  assert.equal(count(clip, "Get Your Tickets →"), 2, "the banner's button and the one under the goodbye");
  assert.ok(clip.indexOf("Get Your Tickets →", clip.indexOf("See you next Thursday.")) > 0);
  // The full issue has the whole closer, and so has the preview's full section (and the clip above it has the short one).
  assert.ok(full.includes("That&#39;s the week, Tampa. CLOSEMARK one is the first thing Marv says.<br /><br />CLOSEMARK two is another paragraph about the week.<br /><br />See you next Thursday.<br /><br />Marv 🚀"));
  assert.ok(websiteVersion(previewHtml).includes("CLOSEMARK one") && websiteVersion(previewHtml).includes("CLOSEMARK two"));
  assert.ok(!previewHtml.slice(0, previewHtml.indexOf(`id="website-version"`)).includes("CLOSEMARK"));

  // A closer of one or two paragraphs is shown whole, and so is the stock goodbye an issue without one gets.
  const noCloser = await buildIssue(row(FULL_ISSUE.replace(/\nThat's the week[\s\S]*?Marv 🚀\n/, "\n")), SITE);
  assert.equal((noCloser.parsed as { closer?: string }).closer, undefined);
  const stock = renderNewsletterHTML(noCloser.parsed, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0);
  assert.ok(stock.includes("I write this every week hoping you actually go do something."));
  assert.ok(stock.includes("Keep it up.<br /><br />\u2014 Marv"));
  // Without the banner there is no ticket button under the goodbye, whatever the goodbye is.
  assert.ok(!email(FULL_ISSUE.replace(BANNER, "")).includes("Get Your Tickets"));
});

// ── The test copy ──

Deno.test("a test copy says its button works only after approval, and neither the real email nor the preview says it", async () => {
  const parsed = parseNewsletterMarkdown(49, NAMED_PICK);
  const args = [parsed, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0] as const;
  const line = "TEST COPY: this button and every other link to the full issue open it only after you approve it. Until then they land on the archive page.";
  const plain = renderNewsletterHTML(...args);
  const test = renderNewsletterHTML(...args, { testCopy: true });

  assert.ok(test.includes(line));
  assert.equal(count(test, "TEST COPY"), 1);
  assert.ok(!plain.includes("TEST COPY"));
  // Directly under "Opens in your browser", in the same block as the button, and it is the only difference.
  const opens = test.indexOf("Opens in your browser</p>");
  assert.ok(opens > test.indexOf("Read the Full Issue →"));
  const between = test.slice(opens, test.indexOf(line));
  assert.equal(count(between, "<p"), 1, `something sits between the two lines: ${between}`);
  assert.ok(!between.includes("</td>"));
  assert.equal(test.replace(/\n<p[^>]*>TEST COPY[^<]*<\/p>/, ""), plain);
  // Anything but a plain "true" is the real email.
  assert.equal(renderNewsletterHTML(...args, { testCopy: false }), plain);
  assert.equal(renderNewsletterHTML(...args, {}), plain);
  // The line is plain words, in the issue's own mail and no other.
  assert.ok(!/TEST COPY/.test(renderFullIssueHTML(...args)));
  const built = await buildIssue(row(NAMED_PICK), SITE);
  assert.ok(!built.previewHtml.includes("TEST COPY"));
  assert.ok(!/[\u2013\u2014]/.test(line), "a dash that is not a hyphen");
  // A mock is never put online, so its test copy does not promise the button works after approval.
  const mockLine = "TEST COPY: this is a practice issue and is never put online, so this button will not open it.";
  const mock = renderNewsletterHTML({ ...parsed, isMock: true }, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0, { testCopy: true });
  assert.ok(mock.includes(mockLine));
  assert.ok(!mock.includes("only after you approve it"));
  assert.ok(!/[\u2013\u2014]/.test(mockLine));
});

Deno.test("the clip's hand-off sentence becomes a tap away, in the lede or the paragraph, in any of its wordings", () => {
  // (The parser reads a greeting only when its first line is over 50 characters.)
  const SHORT = "LEDEMARK is a short bold lede for the week ahead in Tampa Bay.";
  const probe = withGreeting(`${SHORT} Full breakdown below.`);
  // Only if the greeting is where the test thinks it is.
  assert.equal(parseNewsletterMarkdown(49, probe).greeting.includes("LEDEMARK"), true, "the test did not replace the greeting");
  // The hand-off sits on the lede itself: the whole greeting is one short paragraph.
  const lede = email(probe);
  assert.ok(lede.includes("The full breakdown is one tap away."));
  assert.ok(!lede.includes("Full breakdown below"));
  // Other wordings, with and without the full stop.
  for (const wording of ["Details below.", "Full breakdown below", "The full rundown below.", "Full details below!"]) {
    const clip = email(withGreeting(`${SHORT} ${wording.replace("!", ".")}`));
    assert.ok(clip.includes("The full breakdown is one tap away."), `${wording} was not changed`);
    assert.ok(!/(breakdown|details|rundown) below/i.test(clip.slice(clip.indexOf("LEDEMARK"), clip.indexOf("LEDEMARK") + 220)), `${wording} is still in the clip`);
  }
  // A sentence that only contains the words is not touched, and the full email is never changed.
  const middle = email(withGreeting(`${SHORT} See the details below the bridge on Friday for more.`));
  assert.ok(middle.includes("See the details below the bridge on Friday for more."));
  assert.ok(fullEmail(probe).includes("Full breakdown below."));
});

Deno.test("the preview also warns when the forecast table is not seven days", async () => {
  const note = (html: string) => html.slice(0, html.indexOf(`id="website-version"`));
  const seven = (await buildIssue(row(FULL_ISSUE), SITE)).previewHtml;
  const days = parseNewsletterMarkdown(49, FULL_ISSUE).weatherTable.length;
  if (days === 7) assert.ok(!note(seven).includes("Forecast table."));
  // One day taken out of the table: the parser drops it, and the preview says so.
  const lines = FULL_ISSUE.split("\n");
  const first = lines.findIndex((l) => /^\| (Fri|Sat|Sun|Mon|Tue|Wed|Thu) \|/.test(l));
  assert.ok(first >= 0, "the test found no forecast row");
  const short = [...lines.slice(0, first), ...lines.slice(first + 1)].join("\n");
  const built = (await buildIssue(row(short), SITE)).previewHtml;
  const shortDays = parseNewsletterMarkdown(49, short).weatherTable.length;
  assert.equal(shortDays, days - 1);
  assert.ok(note(built).includes(`<strong>Forecast table.</strong> It has ${shortDays} days, not 7. Check the table before approving.`));
  // It is a note for the approver only, never in the email.
  assert.ok(!built.slice(built.indexOf(`id="website-version"`)).includes("Forecast table."));
  assert.ok(!email(short).includes("Forecast table."));
});

Deno.test("the clip keeps its phone rule and Outlook wrapper, and the share box has the link in the button and printed", () => {
  const clip = email(NAMED_PICK);
  // The big button gets smaller on a phone.
  assert.ok(clip.includes("@media (max-width: 420px)"));
  assert.ok(clip.includes(".tp-big { font-size: 22px !important; }"));
  assert.ok(clip.includes(`<span class="tp-big" style="color: #ffffff;">Read the Full Issue →</span>`));
  // Outlook gets a 600 px table of its own, opened and closed.
  assert.ok(clip.includes(`<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->`));
  assert.ok(clip.includes("<!--[if mso]></td></tr></table><![endif]-->"));
  assert.ok(clip.indexOf("<!--[if mso]><table") < clip.indexOf("Tampa Pulse</h1>"));
  assert.ok(clip.indexOf("<!--[if mso]></td></tr></table>") > clip.indexOf("Unsubscribe"));

  // The share button goes to the subscriber's own link, and the same link is written out under it.
  const referral = `${SITE}?ref=s`;
  const button = clip.match(/<a href="([^"]*)" style="display: inline-block;[^"]*"><span style="color: #ffffff;">Share your link →<\/span><\/a>/);
  assert.ok(button, "no Share your link button");
  assert.equal(button[1], referral);
  const printed = clip.match(/<p style="[^"]*word-break: break-all;">([^<]*)<\/p>/);
  assert.ok(printed, "the link is not written out");
  assert.equal(printed[1], referral);
  // The footer's own "[your referral link]" is the same link again.
  assert.ok(clip.includes(`<a href="${referral}" style="color: #B93417; text-decoration: underline;">your referral link</a>`));
  // Without a subscriber id it is the site's own address, in both places.
  const anonymous = renderNewsletterHTML(parseNewsletterMarkdown(49, NAMED_PICK), SITE, `${SITE}/unsubscribe?token=t`, 49, "t");
  assert.ok(anonymous.includes(`<a href="${SITE}" style="display: inline-block;`));
  assert.ok(anonymous.includes(`word-break: break-all;">${SITE}</p>`));
});
