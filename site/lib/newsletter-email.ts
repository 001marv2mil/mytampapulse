// The newsletter email, the preview a founder approves, and the fingerprint that
// ties an approval to exactly that content.
import { isSafeUrl, parseNewsletterMarkdown, shownMedia } from "./newsletter-parser";
import type { ParsedNewsletter } from "./newsletter-parser";
import { nextReward } from "./rewards";

// Issue text comes from scraped event titles, so none of it is trusted as HTML.
function escapeText(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Convert markdown inline emphasis to HTML so the email doesn't render
// literal `**` and `*` characters from the source markdown. Escaping comes
// first, so the only tags in the result are the ones added here.
function renderInline(text: string): string {
  return escapeText(text || "")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
}

function renderBullets(items: string[]): string {
  return items.map((item) => `<li>${renderInline(item)}</li>`).join("");
}

export function renderNewsletterHTML(
  parsed: ParsedNewsletter,
  siteUrl: string,
  unsubscribeUrl: string,
  issueNumber: number,
  accessToken: string,
  subscriberId?: string,
  referralCount: number = 0
): string {
  // Never invent a date: an issue without one is broken and must not go out.
  if (!parsed.dateRange) throw new Error("Issue has no date range");

  // Route through /api/auth/sub so clicking the link sets the 30-day cookie on
  // whatever device they open the email on — phone, iPad, laptop, anywhere.
  const fullIssueUrl = `${siteUrl}/api/auth/sub?token=${accessToken}&to=/newsletter/${issueNumber}`;

  // Teaser: use the issue's own "In Today's Pulse" if it defines one, otherwise
  // derive one from the first three Week at a Glance items so every issue has it.
  const teaser =
    parsed?.inTodaysPulse && parsed.inTodaysPulse.length > 0
      ? parsed.inTodaysPulse
      : (parsed?.weekAtAGlance || []).slice(0, 3);

  // A banner with an address we won't link to is left out of the email. An
  // address on our own site is written out in full: an inbox has no site.
  const shown = shownMedia(parsed).banner;
  const absolute = (url: string) => escapeText(url.startsWith("/") ? siteUrl + url : url);
  const banner = shown
    ? {
        href: absolute(shown.href),
        src: absolute(shown.src),
        alt: escapeText(shown.alt),
      }
    : null;

  // Referral: personalized link + progress toward the next giveaway entry.
  const referralUrl = subscriberId ? `${siteUrl}?ref=${subscriberId}` : siteUrl;
  const next = nextReward(referralCount);
  const referralProgress = `You have <strong>${referralCount}</strong> referral${referralCount === 1 ? "" : "s"}. ` + (next
    ? `Get <strong>${next.count - referralCount}</strong> more to be entered for ${next.prize}.`
    : "You've reached every giveaway milestone. Thank you for spreading the word.");

  // A practice copy says so at the very top of every copy of it.
  const mockBanner = parsed.isMock
    ? `
    <div style="background: #fef3c7; border-bottom: 3px solid #f59e0b; color: #1a1a1a; padding: 12px 16px; text-align: center; font-size: 13px; font-weight: 800; letter-spacing: 0.04em;">MOCK ISSUE. A practice copy, not a real newsletter. Nobody on the list gets it.</div>`
    : "";

  // 70% PREVIEW — show greeting, week at a glance, digest, and pro tips
  // Then CTA to read full issue on site (hidden gems, community pick, event roundup, etc.)
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeText(parsed?.title || "Tampa Pulse")}</title>
  <style>
    body {
      background: #F7F8FA;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', sans-serif;
      color: #222;
      margin: 0;
      padding: 0;
    }
    .container {
      max-width: 600px;
      margin: 0 auto;
      background: #fff;
      border-radius: 18px;
      box-shadow: 0 4px 24px rgba(26,34,51,0.07);
      overflow: hidden;
      padding: 0 0 32px 0;
    }
    .header {
      background: #FF5A36;
      color: #fff;
      padding: 32px 24px 24px 24px;
      text-align: center;
    }
    .header h1 {
      font-size: 2.1em;
      margin: 0 0 4px 0;
      letter-spacing: -1px;
      font-weight: 900;
    }
    .header-sub {
      font-size: 0.95em;
      font-weight: 500;
      color: rgba(255, 255, 255, 0.95);
    }
    .section {
      margin: 28px 0 0 0;
      padding: 0 24px;
    }
    .section-title {
      font-size: 1.2em;
      color: #FF5A36;
      margin-bottom: 16px;
      font-weight: 700;
      letter-spacing: 0.5px;
    }
    .kicker {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: #9aa0a6;
      margin-bottom: 4px;
    }
    .teaser {
      background: #FFF3EE;
      border-radius: 12px;
      padding: 18px 22px;
      margin: 0 24px 8px;
    }
    .teaser .kicker { color: #FF5A36; margin-bottom: 8px; }
    .teaser ul { margin: 0; padding-left: 20px; }
    .teaser li { font-size: 14px; margin-bottom: 6px; color: #333; }
    .water {
      border: 1px solid #e9dfd7;
      border-radius: 12px;
      padding: 14px 18px;
      margin: 0 24px 24px;
    }
    .water .kicker { color: #FF5A36; }
    .water ul { margin: 0; padding-left: 18px; }
    .water li { font-size: 13.5px; margin-bottom: 4px; color: #454b54; }
    ul {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    li {
      background: #F7F8FA;
      border-radius: 12px;
      margin-bottom: 12px;
      padding: 14px 16px;
      font-size: 0.95em;
      line-height: 1.5;
    }
    .greeting {
      font-size: 1em;
      line-height: 1.7;
      color: #444;
      margin-bottom: 0;
    }
    .signoff {
      font-size: 0.95em;
      line-height: 1.7;
      color: #444;
      white-space: pre-line;
      margin-top: 24px;
    }
    .cta-box {
      margin: 32px 24px;
      background: linear-gradient(135deg, #FFF5F0 0%, #FFF0EB 100%);
      border: 2px solid #FF5A36;
      border-radius: 16px;
      padding: 28px 24px;
      text-align: center;
    }
    .cta-box h3 {
      margin: 0 0 8px 0;
      font-size: 1.15em;
      color: #1a1a1a;
      font-weight: 800;
    }
    .cta-box p {
      margin: 0 0 16px 0;
      font-size: 0.9em;
      color: #666;
      line-height: 1.5;
    }
    .cta-btn {
      display: inline-block;
      background: #FF5A36;
      color: #ffffff !important;
      font-weight: 700;
      font-size: 1em;
      padding: 14px 32px;
      border-radius: 10px;
      text-decoration: none;
    }
    .footer {
      margin: 28px 0 0 0;
      text-align: center;
      color: #999;
      font-size: 0.85em;
      padding: 24px;
      border-top: 1px solid #eee;
    }
    .footer a {
      color: #FF5A36;
      text-decoration: underline;
    }
    @media (max-width: 650px) {
      .container { max-width: 98vw; }
      .section { padding: 0 16px; }
      .header { padding: 28px 16px 20px; }
      .cta-box { margin: 32px 16px; }
    }
  </style>
</head>
<body>
  <div class="container">${mockBanner}
    <div class="header">
      <h1>Tampa Pulse</h1>
      <div class="header-sub">Issue #${parsed?.issueNumber} · ${escapeText(parsed.dateRange)}</div>
    </div>

    ${
      banner
        ? `
    <div style="padding: 0 24px 8px;">
      <a href="${banner.href}" style="display: block;">
        <img src="${banner.src}" alt="${banner.alt}" style="width: 100%; border-radius: 12px; display: block;" />
      </a>
      <p style="text-align: center; margin: 14px 0 0;">
        <a href="${banner.href}" style="display: inline-block; background: #FF5A36; color: white; font-weight: 700; font-size: 14px; padding: 12px 28px; border-radius: 8px; text-decoration: none;">🎟️ Get Your Tickets →</a>
      </p>
    </div>
    `
        : ""
    }

    ${
      teaser.length > 0
        ? `
    <div class="teaser">
      <div class="kicker">In Today's Pulse</div>
      <ul>
        ${renderBullets(teaser)}
      </ul>
    </div>
    `
        : ""
    }

    <div class="section">
      <p class="greeting">${renderInline(parsed?.greeting || "")}</p>
    </div>

    ${
      parsed?.weekAtAGlance && parsed.weekAtAGlance.length > 0
        ? `
    <div class="section">
      <div class="kicker">The Lineup</div>
      <div class="section-title">This Week at a Glance</div>
      <ul>
        ${renderBullets(parsed.weekAtAGlance)}
      </ul>
    </div>
    `
        : ""
    }

    ${
      parsed?.onTheWater && parsed.onTheWater.length > 0
        ? `
    <div class="water">
      <div class="kicker">🌊 On the Water</div>
      <ul>
        ${renderBullets(parsed.onTheWater)}
      </ul>
    </div>
    `
        : ""
    }

    ${
      parsed?.digest && parsed.digest.length > 0
        ? `
    <div class="section">
      <div class="kicker">The Rundown</div>
      <div class="section-title">Digest</div>
      <ul>
        ${renderBullets(parsed.digest)}
      </ul>
    </div>
    `
        : ""
    }

    <!-- 70% CUTOFF — Hidden Gems, Community Pick, Event Roundup, Pro Tips are on the website -->
    <div class="cta-box">
      <h3>There's more in the full issue.</h3>
      <p>Hidden Gems, Community Pick, Event Roundup, Marv's Pro Tips, and the full Weather Forecast — all on the site.</p>
      <a href="${fullIssueUrl}" class="cta-btn">Read the Full Issue →</a>
    </div>

    <div class="section">
      <p class="signoff">${renderInline(parsed?.signoff || "")}</p>
    </div>

    ${
      banner
        ? `
    <div style="padding: 0 24px 24px; text-align: center;">
      <a href="${banner.href}" style="display: inline-block; background: #FF5A36; color: white; font-weight: 700; font-size: 14px; padding: 12px 28px; border-radius: 8px; text-decoration: none;">🎟️ Get Your Tickets →</a>
    </div>
    `
        : ""
    }

    <div style="border: 1px solid #e9dfd7; border-radius: 12px; padding: 18px 22px; margin: 0 24px 24px;">
      <p style="font-size: 11px; font-weight: 800; letter-spacing: 0.18em; text-transform: uppercase; color: #FF5A36; margin: 0 0 10px;">Keep These Handy</p>
      <p style="font-size: 13.5px; line-height: 2; margin: 0; color: #454b54;">
        ☀️ <a href="${siteUrl}/guides/tampa-summer-bucket-list" style="color: #FF5A36; text-decoration: none;">Tampa Summer Bucket List</a><br />
        🏈 <a href="${siteUrl}/guides/bucs-game-day-guide" style="color: #FF5A36; text-decoration: none;">Bucs Game Day Guide</a><br />
        🐶 <a href="${siteUrl}/guides/dog-friendly-tampa" style="color: #FF5A36; text-decoration: none;">Dog Friendly Tampa</a><br />
        📚 <a href="${siteUrl}/guides" style="color: #FF5A36; text-decoration: none;">All Tampa Bay guides</a>
      </p>
    </div>

    <div style="background: #FFF3EE; border: 1px solid #ffd9cc; border-radius: 12px; padding: 24px; margin: 0 24px 24px; text-align: center;">
      <p style="font-size: 11px; font-weight: 800; letter-spacing: 0.18em; text-transform: uppercase; color: #FF5A36; margin: 0 0 8px;">Share the Pulse</p>
      <p style="font-size: 15px; font-weight: 700; color: #1a1a1a; margin: 0 0 6px;">Know someone who should be reading this?</p>
      <p style="font-size: 13.5px; color: #555; margin: 0 0 14px; line-height: 1.5;">${referralProgress}</p>
      <a href="${referralUrl}" style="display: inline-block; background: #FF5A36; color: white; font-weight: 700; font-size: 14px; padding: 11px 26px; border-radius: 8px; text-decoration: none;">Share your link →</a>
      <p style="font-size: 12px; color: #888; margin: 12px 0 0; word-break: break-all;">${referralUrl}</p>
    </div>

    <div style="background: #1a1a1a; border-radius: 12px; padding: 24px; margin: 0 24px 24px; text-align: center;">
      <p style="font-size: 14px; font-weight: 700; color: #fff; margin: 0 0 6px;">Can't wait until next Thursday?</p>
      <p style="font-size: 13px; color: #aaa; margin: 0 0 14px;">We post daily Tampa updates on Instagram — new openings, development drops, events.</p>
      <a href="https://instagram.com/thetampapulse" style="display: inline-block; background: #FF5A36; color: white; font-weight: 700; font-size: 14px; padding: 10px 24px; border-radius: 8px; text-decoration: none;">Follow @thetampapulse →</a>
    </div>

    <div class="footer">
      <p style="margin: 0 0 12px 0;">Tampa Pulse — The weekly rundown of what's actually happening in Tampa Bay.</p>
      <p style="margin: 0;">
        <a href="${siteUrl}">Website</a>
        &nbsp;&middot;&nbsp;
        <a href="https://instagram.com/thetampapulse">Instagram</a>
        &nbsp;&middot;&nbsp;
        <a href="${unsubscribeUrl}">Unsubscribe</a>
      </p>
    </div>
  </div>
</body>
</html>
  `.trim();
}

// ── Preview ──────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Spelled out by hand: the text is part of the hash, so it must not change when
// the server's locale data does.
function lastSendDay(issueDate: string): string {
  const day = new Date(Date.parse(`${issueDate}T00:00:00Z`) + 2 * DAY);
  return `${WEEKDAYS[day.getUTCDay()]}, ${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}, ${day.getUTCFullYear()}`;
}

// The issue page shows long and short dashes as hyphens; the preview does too.
const dashes = (text: string) => text.replace(/[–—]/g, "-");
const siteText = (text: string) => renderInline(dashes(text));

function previewSection(title: string, body: string): string {
  return `
    <div class="section">
      <div class="section-title">${title}</div>
      ${body}
    </div>`;
}

function previewList(title: string, items: string[]): string {
  if (items.length === 0) return "";
  return previewSection(title, `<ul>${items.map((item) => `<li>${siteText(item)}</li>`).join("")}</ul>`);
}

function imageBody(image: { src: string; alt: string }, siteUrl: string): string {
  const alt = escapeText(dashes(image.alt));
  if (!isSafeUrl(image.src)) {
    return `<p style="word-break: break-all;"><em>Left out of the website, its address is not an https link: ${alt} (${escapeText(image.src)})</em></p>`;
  }
  const src = escapeText(image.src.startsWith("/") ? siteUrl + image.src : image.src);
  return `<img src="${src}" alt="${alt}" style="width: 100%; border-radius: 12px; display: block;" /><p><em>${alt}</em></p>`;
}

function previewImage(image: { src: string; alt: string } | undefined, siteUrl: string): string {
  if (!image) return "";
  return previewSection("Image", imageBody(image, siteUrl));
}

// Everything that goes online with the issue but is not in the email, in the
// order the issue page shows it.
function websiteOnly(parsed: ParsedNewsletter, siteUrl: string): string {
  const parts: string[] = [];

  // The issue page prints this under its title; the email does not have it.
  parts.push(previewSection("Line under the title", `<p class="greeting">${escapeText(dashes(parsed.dateRange))} &middot; ${escapeText(parsed.subtitle || "The Bay, Simplified")}</p>`));

  if (parsed.recap) parts.push(previewSection("Recap", `<p class="greeting">${escapeText(dashes(parsed.recap))}</p>`));
  if (parsed.proTip) parts.push(previewSection("Pro Tip", `<p class="greeting"><em>${escapeText(dashes(parsed.proTip))}</em></p>`));

  if (parsed.weatherTable.length > 0) {
    const cell = (value: string) => `<td style="padding: 6px 8px; border-top: 1px solid #eee;">${escapeText(dashes(value))}</td>`;
    const rows = parsed.weatherTable
      .map((row) => `<tr>${cell(row.day)}${cell(row.emoji)}${cell(row.hiLo)}${cell(row.conditions)}</tr>`)
      .join("");
    parts.push(previewSection("7-Day Weather Whisper", `
      <p style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 8px; padding: 10px 14px; font-size: 13.5px;"><strong>Check these numbers.</strong> When the weather service fails, the writer fills this table with made-up values.</p>
      ${parsed.weatherIntro ? `<p class="greeting">${escapeText(dashes(parsed.weatherIntro))}</p>` : ""}
      <table style="width: 100%; border-collapse: collapse; font-size: 13.5px; text-align: left;">
        <tr><th style="padding: 6px 8px;">Day</th><th></th><th style="padding: 6px 8px;">High/Low</th><th style="padding: 6px 8px;">Conditions</th></tr>
        ${rows}
      </table>`));
  }

  parts.push(previewList("Marv's Tampa Pro Tips", parsed.proTips.map((tip) => tip.text)));
  parts.push(previewImage(parsed.images[0], siteUrl));
  parts.push(previewList("Hidden Gems", parsed.hiddenGems));
  // With a Community Pick, the second picture is that person's photo and sits inside the pick,
  // between the heading and the text. Without one it stands alone, as before.
  if (parsed.communityPickBody.length === 0) parts.push(previewImage(parsed.images[1], siteUrl));

  if (parsed.communityPickBody.length > 0) {
    const paragraphs = parsed.communityPickBody
      .flatMap((block) => block.split("\n\n"))
      .map((p) => dashes(p.trim()))
      .filter((p) => p)
      .map((p) =>
        p.startsWith("*") && p.endsWith("*") && !p.startsWith("**")
          ? `<p class="greeting"><em>${escapeText(p.replace(/^\*|\*$/g, ""))}</em></p>`
          : `<p class="greeting">${renderInline(p)}</p>`
      )
      .join("");
    const title = parsed.communityPickTitle ? `<p><em>${escapeText(dashes(parsed.communityPickTitle))}</em></p>` : "";
    const photo = parsed.images[1] ? imageBody(parsed.images[1], siteUrl) : "";
    parts.push(previewSection("⭐ Community Pick", title + photo + paragraphs));
  }

  parts.push(previewList("New in Town", parsed.localBusiness));
  parts.push(previewList("Civic &amp; Community", parsed.civic));
  parts.push(previewList("Upcoming Features", parsed.upcomingFeatures));
  parts.push(previewList("What's Happenin'. Event Roundup", parsed.eventRoundup));
  parts.push(previewImage(parsed.images[2], siteUrl));

  return `
  <div class="container" id="website-version" style="margin-top: 24px;">
    <div class="header" style="background: #1a1a1a;">
      <div class="header-sub">Only on the website. These parts are not in the email.</div>
    </div>${parts.join("")}
  </div>`;
}

/** The real email plus every website-only part, with a note on what approving does. */
export function renderPreview(
  parsed: ParsedNewsletter,
  siteUrl: string,
  issue: { number: number; issueDate: string }
): string {
  const email = renderNewsletterHTML(
    parsed,
    siteUrl,
    `${siteUrl}/unsubscribe?token=preview`,
    issue.number,
    "preview-token",
    "sample-subscriber-id",
    2
  );
  // A banner nobody will see is easy to miss, so say it, with its addresses as
  // plain text.
  const banner = parsed.bannerImage;
  const leftOut =
    banner && !shownMedia(parsed).banner
      ? `
    <p style="margin: 0 0 8px; background: #fef3c7; color: #222; border-radius: 8px; padding: 10px 14px; word-break: break-all;"><strong>The banner is left out of the email and the website.</strong> Its link and its picture must each be an https address or start with /.<br />Name: ${escapeText(banner.alt)}<br />Link: ${escapeText(banner.href)}<br />Picture: ${escapeText(banner.src)}</p>`
      : "";
  const approves = parsed.isMock
    ? `<strong>MOCK ISSUE, practice only.</strong> Approving only rehearses the steps: nothing is put on the website and nobody on the list is emailed. To see the email, use Send a test with your own address. Letting an approved mock run uses up issue number ${issue.number}, so the next real issue would be #${issue.number + 1}. Preview, Send a test and Skip do not.`
    : `Approve: at the time you pick, the website puts the full issue online at ${escapeText(siteUrl)}/newsletter/${issue.number} and emails it to its subscribers.`;
  const note = `
  <div style="max-width: 600px; margin: 0 auto 16px; background: #1a1a1a; color: #fff; padding: 18px 24px; font-size: 13.5px; line-height: 1.6;">
    <p style="margin: 0 0 8px; font-size: 15px; font-weight: 800;">Preview of Issue #${issue.number}. Subject: ${escapeText(parsed.title)}</p>${leftOut}
    <p style="margin: 0 0 8px;">${approves}</p>
    <p style="margin: 0 0 8px;">Last day it can be sent: <strong>${lastSendDay(issue.issueDate)}</strong>. If nobody approves, nothing is sent.</p>
    <p style="margin: 0 0 8px; color: #bbb;">Below is the email as it will arrive (with sample referral and unsubscribe links), then the parts that only appear on the website.</p>
    <p style="margin: 0; color: #bbb;">In the real email, Read the Full Issue opens the issue on the site for that subscriber. The page goes online when you approve, so in this preview the button jumps down to the website part.</p>
  </div>`;

  // The email's button points at the issue page, which only exists once the issue is approved,
  // and its token is a sample. In the preview it jumps to the website part below instead (a test fails if the button changes).
  const sampleButton = `<a href="${siteUrl}/api/auth/sub?token=preview-token&to=/newsletter/${issue.number}" class="cta-btn">`;

  // Function replacements: issue text may contain "$", which a plain replacement
  // string would treat as a pattern.
  return email
    .replace(sampleButton, () => `<a href="#website-version" target="_self" class="cta-btn">`)
    .replace("<head>", () => `<head>\n  <base target="_blank">`)
    .replace("<body>", () => `<body>${note}`)
    .replace("</body>", () => `${websiteOnly(parsed, siteUrl)}\n</body>`);
}

// ── Build and hash ───────────────────────────────────────────────────

export interface BuiltIssue {
  parsed: ParsedNewsletter;
  subject: string;
  preheader: string;
  previewHtml: string;
  hash: string;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Turns a stored issue into what gets previewed and approved. Deterministic: no
 * clock, randomness or subscriber count goes in, so the same stored text gives
 * the same hash when it is pulled for approval and again when it is sent.
 */
export async function buildIssue(
  row: { issue_number: number; issue_date: string; markdown: string },
  siteUrl: string
): Promise<BuiltIssue> {
  const markdown = row.markdown.replace(/\r\n/g, "\n");
  const parsed = parseNewsletterMarkdown(row.issue_number, markdown);
  const subject = parsed.title;
  const previewHtml = renderPreview(parsed, siteUrl, { number: row.issue_number, issueDate: row.issue_date });
  const hash = await sha256Hex(
    JSON.stringify(["tp-nl-v1", row.issue_number, row.issue_date, markdown, subject, previewHtml])
  );
  return { parsed, subject, preheader: parsed.dateRange, previewHtml, hash };
}
