import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildArchiveIssues, parseNewsletterMarkdown, shownMedia } from "../../site/lib/newsletter-parser.ts";
import { buildIssue, renderNewsletterHTML } from "../../site/lib/newsletter-email.ts";
import { getMarvSignoff } from "../../site/lib/marv-signoffs.ts";
import { FULL_ISSUE, SITE, WRITER_ISSUE } from "./helpers.ts";

const row = (markdown: string, extra: { issue_number?: number; issue_date?: string } = {}) => ({
  issue_number: 49,
  issue_date: "2026-12-04",
  markdown,
  ...extra,
});

const email = (markdown: string) =>
  renderNewsletterHTML(parseNewsletterMarkdown(49, markdown), SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0);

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
  for (const [name, html] of [["email", email(HOSTILE)], ["preview", built.previewHtml]]) {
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

Deno.test("the email holds every section, and the preview claims nothing is only on the website", async () => {
  const built = await buildIssue(row(FULL_ISSUE), SITE);
  const preview = built.previewHtml;
  const mail = email(FULL_ISSUE);
  assert.equal(built.subject, "Issue #49");
  assert.equal(built.preheader, "December 04th to December 10th, 2026");

  for (
    const part of [
      "RECAPMARK",
      "Morning fog, then sunny",
      "<strong>Jazz on the Lawn</strong> at Armature Works, Sunday December 06 at 3:00 PM",
      "Seminole Heights food crawl",
      "Ybor City coffee tuck",
      "Oldsmar Sunday flea market",
      "NEWTOWNMARK",
      "CIVICMARK",
      "UPCOMINGMARK",
      "Seminole Heights Art Night</div>",
      "Friday December 04</b> @ Florida Avenue",
      "photo-one",
      "photo-two",
      "photo-three",
      "Trust me on this one.",
      "The kind of thing that reminds you",
    ]
  ) {
    assert.ok(mail.includes(part), `the email is missing ${part}`);
    assert.ok(preview.includes(part), `preview is missing ${part}`);
  }
  assert.ok(!/only on the website|only appear on the website|more in the full issue/i.test(preview));
  // The warning about made-up forecasts is for the founder, not the readers.
  assert.ok(preview.includes("Check these numbers"));
  assert.ok(!mail.includes("Check these numbers"));

  // The email part of the preview is the real email with sample links.
  for (const part of ["TEASERMARK", "WATERMARK", "This Week at a Glance", "Read the Full Issue", "Unsubscribe"]) {
    assert.ok(preview.includes(part), `preview is missing ${part}`);
  }
  assert.ok(preview.includes(`<base target="_blank">`));
  assert.ok(preview.includes("Preview of Issue #49. Subject: Issue #49"));
  assert.ok(preview.includes(`${SITE}/newsletter/49`));
  assert.ok(preview.includes("Sunday, December 6, 2026"));
  assert.ok(!/<script/i.test(preview));
});

Deno.test("the sections come in the issue's order, the Community Pick between the Hidden Gems and the Event Roundup", () => {
  const mail = email(FULL_ISSUE);
  // First mention of each, so nothing further up (such as the cover) may name the pick.
  const order = ["In Today's Pulse", "This Week at a Glance", "7-Day Weather Whisper", "On the Water", "Pro Tips", "Digest", "Hidden Gems", "Community Pick", "New in Town", "Event Roundup", "photo-three", "Read the Full Issue", "Unsubscribe"];
  const at = order.map((part) => mail.indexOf(part));
  order.forEach((part, i) => assert.ok(at[i] >= 0 && (i === 0 || at[i] > at[i - 1]), `${part} is missing or out of order`));
});

Deno.test("the issue's own goodbye is in the email that is sent, in place of the stock line", async () => {
  const stock = "I write this every week"; // the stock line for issue 49 (14 and up rotate)
  const sent = async (markdown: string) => {
    const { parsed, previewHtml } = await buildIssue(row(markdown), SITE);
    return [renderNewsletterHTML(parsed, SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0), previewHtml];
  };
  assert.ok(getMarvSignoff(49).startsWith(stock));

  for (const html of await sent(FULL_ISSUE.replace("Stop reading, start going.", "Stop <b>reading</b>, **start** going."))) {
    assert.ok(html.includes("That&#39;s the week, Tampa. Stop &lt;b&gt;reading&lt;/b&gt;, <strong>start</strong> going."));
    assert.ok(html.includes("Marv 🚀"));
    assert.ok(!html.includes(stock), "two goodbyes");
    assert.ok(html.indexOf("That&#39;s the week") > html.indexOf("photo-three"));
  }
  // An issue that wrote none still gets signed off.
  for (const html of await sent(FULL_ISSUE.replace(/\nThat's the week[\s\S]*?Marv 🚀\n/, "\n"))) {
    assert.ok(!html.includes("the week, Tampa"));
    assert.ok(html.includes(stock));
  }
});

Deno.test("in the preview the Read the Full Issue link jumps to the end, the real email keeps its link", async () => {
  const built = await buildIssue(row(FULL_ISSUE), SITE);
  const preview = built.previewHtml;
  assert.ok(preview.includes(`<a href="#website-version" target="_self" class="cta-btn">Read the Full Issue`));
  assert.ok(preview.includes(`id="website-version"`));
  assert.ok(!preview.includes("token=preview-token&to=/newsletter/49"));
  // The email that really goes out still opens the issue with the subscriber's own link.
  const mail = email(FULL_ISSUE);
  assert.ok(mail.includes(`/api/auth/sub?token=`));
  assert.ok(!mail.includes("#website-version"));
});
Deno.test("the email's layout never rewrites what the issue says", () => {
  const glance = [
    "Night Market, December 05, 06 and 07 @ Pier",
    "Winter Village, skating show on Wednesday December 09",
    "Jingle Night, free carols on Friday December 04 @ Curtis Hixon Park",
    "Saturday, December 05: a long day of markets",
  ].map((line, i) => `${i + 1}. ${line}`).join("\n");
  const html = email(
    FULL_ISSUE
      .replace(/(### This Week at a Glance\n\n)(?:\d\. .*\n?)+/, (_, heading) => `${heading}${glance}\n`)
      .replace("Tampa's got a lot going on this week.", "**This is a big week for the whole Bay. Do not miss it.** Tampa's busy.")
      .replace("**Tampa Riverwalk by bike**.", "**Coast Bike** rents")
      .replace("IMAGEONE sunset", "IMAGEONE sunset. Photo: A. Person, CC BY-SA 4.0."),
  );
  for (const kept of [
    "05, 06 and 07 @ Pier",
    "Skating show on Wednesday December 09",
    "Free carols on Friday December 04 @ Curtis Hixon Park",
    "Saturday, December 05: a long day of markets",
    "<strong>This is a big week for the whole Bay. Do not miss it.</strong>",
    "<strong>Coast Bike</strong> rents",
    `href="https://creativecommons.org/licenses/by-sa/4.0/"`,
  ]) {
    assert.ok(html.includes(kept), `the email is missing ${kept}`);
  }
});

Deno.test("dollar signs in issue text survive the preview", async () => {
  const text = "Deals $& $' $1 $$ tonight";
  const built = await buildIssue(row(FULL_ISSUE.replace("CIVICMARK park cleanup", () => text)), SITE);
  assert.ok(built.previewHtml.includes("Deals $&amp; $&#39; $1 $$ tonight"));
  assert.equal(built.previewHtml.match(/<\/body>/g)?.length, 1);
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
