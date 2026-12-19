// The newsletter email, the preview a founder approves, and the fingerprint that
// ties an approval to exactly that content.
import { isSafeUrl, parseNewsletterMarkdown, shownMedia } from "./newsletter-parser";
import type { ParsedNewsletter } from "./newsletter-parser";
import { nextReward } from "./rewards";

const DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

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

// ── The look of the email: a weekend poster ──────────────────────────
// One column of table rows with the styles written on each element: inboxes
// strip much of a <style> block, and Outlook ignores a lot of CSS.

const INK = "#14182B";
const ORANGE = "#FF5A36";
const RUST = "#B93417"; // orange dark enough for small text on a light block
const CREAM = "#FFF4E6";
const SUN = "#FFD23F";
const TEAL = "#0B6E75";
const BODY_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
const POSTER_FONT = "'Arial Black', 'Segoe UI Black', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
const BOX = `role="presentation" cellpadding="0" cellspacing="0" border="0"`;
const TABLE = `${BOX} width="100%"`;
/** How many Week at a Glance lines the clip shows. */
const CLIP_LINEUP = 6;

type Picture = { src: string; alt: string };

/** The parsed issue, with the goodbye its writer wrote when buildIssue found one. */
type Issue = ParsedNewsletter & { closer?: string };

// One full-width coloured band of the email. A long web address or name breaks
// instead of pushing the whole email sideways on a phone.
function block(content: string, background = "#ffffff", padding = "28px 22px"): string {
  return `
<tr><td class="tp-pad" bgcolor="${background}" style="background: ${background}; padding: ${padding}; font-family: ${BODY_FONT}; color: ${INK}; text-align: left; word-break: break-word; overflow-wrap: anywhere;">${content}</td></tr>`;
}

// A thin solid line of colour across the email.
function stripe(color: string, height = 6): string {
  return `
<tr><td height="${height}" bgcolor="${color}" style="height: ${height}px; background: ${color}; font-size: 0; line-height: 0;">&nbsp;</td></tr>`;
}

function label(text: string, color: string): string {
  return `<p style="margin: 0 0 6px; font-size: 14px; line-height: 1.4; font-weight: 800; letter-spacing: 2px; text-transform: uppercase; color: ${color};">${text}</p>`;
}

function heading(text: string, color = INK, size = 28): string {
  return `<h2 class="tp-head" style="margin: 0; font-family: ${POSTER_FONT}; font-size: ${size}px; line-height: 1.1; font-weight: 900; letter-spacing: -0.5px; text-transform: uppercase; color: ${color};">${text}</h2>`;
}

// A short thick line under a section header.
function rule(color: string): string {
  return `<table ${BOX} style="margin: 12px 0 18px;"><tr><td width="64" height="6" bgcolor="${color}" style="width: 64px; height: 6px; background: ${color}; font-size: 0; line-height: 0;">&nbsp;</td></tr></table>`;
}

// Every link to the full issue opens with exactly this text (the style comes
// after it), so renderPreview can find all of them and turn them into jumps.
const FULL_ISSUE_CLASS = "cta-btn";
function fullIssueLink(url: string): string {
  return `<a href="${url}" class="${FULL_ISSUE_CLASS}"`;
}

// A button that keeps its size in Outlook, which ignores padding on links: the
// cell carries mso-padding-alt there. The colour is repeated inside the link.
function button(href: string, text: string, background = ORANGE, color = "#ffffff"): string {
  return `<table ${BOX} align="center" style="margin: 0 auto; border-collapse: separate;"><tr><td align="center" bgcolor="${background}" style="background: ${background}; border: 2px solid ${background}; border-radius: 40px; mso-padding-alt: 14px 28px;"><a href="${href}" style="display: inline-block; padding: 13px 26px; font-family: ${BODY_FONT}; font-size: 17px; line-height: 1.3; font-weight: 800; color: ${color}; text-decoration: none;"><span style="color: ${color};">${text}</span></a></td></tr></table>`;
}

// The one big button of the clip: the whole width of the email, in the same
// bulletproof table form as button().
function wideButton(href: string, text: string): string {
  return `<table ${TABLE} style="border-collapse: separate;"><tr><td align="center" bgcolor="${ORANGE}" style="background: ${ORANGE}; border: 3px solid ${ORANGE}; border-radius: 16px; mso-padding-alt: 22px 16px;">${fullIssueLink(href)} style="display: block; padding: 21px 14px; font-family: ${POSTER_FONT}; font-size: 25px; line-height: 1.2; font-weight: 900; letter-spacing: -0.3px; color: #ffffff; text-decoration: none; text-align: center;"><span class="tp-big" style="color: #ffffff;">${text}</span></a></td></tr></table>`;
}

// Creative Commons asks for a link to the licence wherever it is named.
function linkLicence(html: string): string {
  return html.replace(/\bCC (BY(?:-SA)?) 4\.0\b/g, (name, kind: string) =>
    `<a href="https://creativecommons.org/licenses/${kind.toLowerCase()}/4.0/" style="color: #B9BED0; text-decoration: underline;">${name}</a>`);
}

// A picture from the issue, edge to edge, with its description (and any photo
// credit) as the caption. Only pictures that came through shownMedia are handed in.
// In the clip (linkUrl given) tapping the picture opens the full issue.
function picture(image: Picture | undefined, siteUrl: string, linkUrl?: string): string {
  if (!image) return "";
  const src = escapeText(image.src.startsWith("/") ? siteUrl + image.src : image.src);
  const [about, ...credit] = image.alt.split(/(?=\bPhoto: )/);
  const creditText = credit.length
    ? `<span style="color: #B9BED0;">${linkLicence(escapeText(credit.join("")))}</span>`
    : "";
  const caption = image.alt
    ? block(`<p style="margin: 0; font-size: 14px; line-height: 1.45; color: #ffffff;">${escapeText(about)}${creditText}</p>`, INK, "10px 22px 12px")
    : "";
  const img = `<img src="${src}" alt="${escapeText(image.alt)}" width="600" style="display: block; width: 100%; max-width: 600px; height: auto; border: 0;" />`;
  const shown = linkUrl ? `${fullIssueLink(linkUrl)} style="display: block; border: 0; color: ${INK}; text-decoration: none;">${img}</a>` : img;
  return `
<tr><td bgcolor="${CREAM}" style="padding: 0; font-family: ${BODY_FONT}; font-size: 14px; line-height: 1.4; color: ${INK};">${shown}</td></tr>${caption}`;
}

// Unsplash can crop for us; a tall photo would otherwise fill a phone screen and
// more. The person's photo in the Community Pick is never cropped.
function landscape(image: Picture | undefined): Picture | undefined {
  if (!image || !image.src.startsWith("https://images.unsplash.com/")) return image;
  const [base, query = ""] = image.src.split("?");
  const params = new URLSearchParams(query);
  params.set("w", "1200");
  params.set("h", "800");
  params.set("fit", "crop");
  return { src: `${base}?${params}`, alt: image.alt };
}

// Cuts a long paragraph at sentence ends into pieces a phone reader can take in.
// Short words before a full stop ("St.", "Dr.", "J.C.") are not sentence ends,
// and bold or italic text is never cut in two.
function readingBlocks(text: string, enough: number): string[] {
  const blocks: string[] = [];
  let current = "";
  for (const piece of text.split(/(?<=[.!?])\s+(?=["A-Z])/)) {
    current = current ? `${current} ${piece}` : piece;
    const abbreviation = /(?:\b[A-Za-z]|\b(?:Mr|Mrs|Ms|Dr|St|Mt|Ft|Jr|Sr|Ave|Blvd|Hwy|Rd|vs|No))\.$/.test(current);
    // Counted apart: one open "**" is two stars, which would look closed.
    const openBold = (current.split("**").length - 1) % 2 !== 0;
    const openItalic = (current.replace(/\*\*/g, "").split("*").length - 1) % 2 !== 0;
    const openEmphasis = openBold || openItalic;
    if (current.length >= enough && !abbreviation && !openEmphasis) {
      blocks.push(current);
      current = "";
    }
  }
  // A short leftover sentence stays with the block before it.
  if (current && current.length < 80 && blocks.length > 0) blocks[blocks.length - 1] += ` ${current}`;
  else if (current) blocks.push(current);
  return blocks;
}

// The greeting: its first sentence set large, the rest in short paragraphs. The
// clip keeps the first sentence and one paragraph after it.
// "Full breakdown below." (or "Details below.") belongs to the whole issue; in the
// clip the breakdown is a tap away. Only a closing sentence of that kind is changed.
const HAND_OFF = /(^|[.!?]\s+|\*\*)(?:the )?(?:full )?(?:breakdown|details|rundown) below\.?(\**)\s*$/i;
const tapAway = (text: string) => text.replace(HAND_OFF, (_, before: string, stars: string) => `${before}The full breakdown is one tap away.${stars}`);

function greetingBlock(greeting: string, clip = false): string {
  const paragraphs = greeting.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p);
  if (paragraphs.length === 0) return "";
  const [first, ...others] = readingBlocks(paragraphs[0], 30);
  const hasLede = first.length <= 190;
  const rest = hasLede ? [others.join(" "), ...paragraphs.slice(1)] : paragraphs;
  const ledeText = clip ? tapAway(first) : first;
  const lede = hasLede
    ? `<p style="margin: 0; font-size: 21px; line-height: 1.4; font-weight: 800; letter-spacing: -0.2px; color: ${INK};">${renderInline(ledeText)}</p>`
    : "";
  const texts = rest
    .filter((p) => p)
    .flatMap((p) => readingBlocks(p, 170));
  const shown = clip ? texts.slice(0, 1).map(tapAway) : texts;
  const body = shown
    .map((p) => `<p style="margin: 14px 0 0; font-size: 16px; line-height: 1.65; color: #2B3045;">${renderInline(p)}</p>`)
    .join("");
  return block(lede + body, "#ffffff", "26px 22px 28px");
}

// The cover: the first In Today's Pulse line as the headline, the others as
// cover lines.
function coverBlock(items: string[]): string {
  const [lead, ...others] = items;
  if (!lead) return "";
  const rows = others
    .map((item) => `<tr>
<td width="22" valign="top" style="width: 22px; padding: 11px 0; border-top: 1px solid #39405F; font-size: 15px; line-height: 1.45; color: ${ORANGE};">&#9654;</td>
<td valign="top" style="padding: 11px 0; border-top: 1px solid #39405F; font-family: ${BODY_FONT}; font-size: 16px; line-height: 1.4; font-weight: 700; color: #ffffff;">${renderInline(item)}</td>
</tr>`)
    .join("");
  // With no teaser written, the lead is a whole Week at a Glance line, too long
  // for headline size.
  const long = lead.length > 90;
  return block(
    `<p style="margin: 0 0 8px; font-size: 14px; line-height: 1.4; font-weight: 800; letter-spacing: 2px; text-transform: uppercase; color: ${SUN};">In Today's Pulse</p>
<p${long ? "" : ` class="tp-lead"`} style="margin: 0 0 14px; font-family: ${POSTER_FONT}; font-size: ${long ? 20 : 28}px; line-height: ${long ? 1.35 : 1.18}; font-weight: 900; letter-spacing: -0.5px; color: #ffffff;">${renderInline(lead)}</p>
<table ${TABLE}>${rows}</table>`,
    INK,
    "20px 22px 20px",
  );
}

// The person of the week: name in big letters, their photo, then the whole story.
// In the clip (fullIssueUrl given) only the first paragraph is told, and a link
// to the rest of it follows, when there is a rest. The photo is a link too.
function communityPickBlock(parsed: ParsedNewsletter, photo: Picture | undefined, siteUrl: string, fullIssueUrl?: string): string {
  const paragraphs = parsed.communityPickBody
    .flatMap((part) => part.split(/\n\s*\n/))
    .map((p) => p.trim())
    .filter((p) => p);
  // With no pick written, the picture still shows, on its own. It is nobody's
  // portrait then, so it is cropped like the others. The clip leaves it for the
  // full issue.
  if (paragraphs.length === 0) return fullIssueUrl ? "" : picture(landscape(photo), siteUrl);
  const name = parsed.communityPickTitle;
  const title = name
    ? `${label("&#9733; Community Pick", INK)}<h2 class="tp-name" style="margin: 0; font-family: ${POSTER_FONT}; font-size: 40px; line-height: 1.08; font-weight: 900; letter-spacing: -1px; text-transform: uppercase; color: #ffffff;">${escapeText(name)}</h2>`
    : heading("&#9733; Community Pick", "#ffffff", 30);
  const told = fullIssueUrl ? paragraphs.slice(0, 1) : paragraphs;
  const more = fullIssueUrl && paragraphs.length > 1
    ? `<p style="margin: 16px 0 0; font-size: 17px; line-height: 1.4; font-weight: 800;">${fullIssueLink(fullIssueUrl)} style="color: ${RUST}; text-decoration: underline;">Keep reading about ${name ? escapeText(name) : "the Community Pick"} →</a></p>`
    : "";
  const story = told
    .map((p, i) => i === 0
      ? `<p style="margin: 0; font-size: 19px; line-height: 1.55; font-weight: 600; color: ${INK};">${renderInline(p)}</p>`
      : `<p style="margin: 14px 0 0; font-size: 16px; line-height: 1.65; color: #2B3045;">${renderInline(p)}</p>`)
    .join("") + more;
  return block(title, ORANGE, "24px 22px 20px") +
    picture(photo, siteUrl, fullIssueUrl) +
    block(story, CREAM, "24px 22px 28px") +
    stripe(ORANGE, 8);
}

// The issue's Pro Tip, set apart as a callout. The clip shows its first reading
// block (a sentence or two, cut at a sentence end); the full issue has all of it.
function proTipBlock(tip: string, clip = false): string {
  if (!tip) return "";
  const shown = clip ? readingBlocks(tip, 140)[0] ?? tip : tip;
  return block(
    `<table ${TABLE} style="border-collapse: separate;"><tr><td bgcolor="#FFF1B8" style="background: #FFF1B8; border-left: 8px solid ${ORANGE}; border-radius: 12px; padding: 18px 18px 18px 16px; font-family: ${BODY_FONT};">
${label("&#128161; Pro Tip", INK)}<p style="margin: 0; font-size: 16px; line-height: 1.65; color: ${INK};">${renderInline(shown)}</p>
</td></tr></table>`,
    "#ffffff",
    "24px 18px",
  );
}

interface Days {
  from: number;
  to: number;
}

// The days the issue covers, from "December 17th to December 23rd, 2026" or
// "January 16th-22nd, 2026".
function issueDays(dateRange: string): Days | null {
  const found = [...dateRange.matchAll(new RegExp(`\\b(${MONTHS.join("|")})\\s+(\\d{1,2})(?!\\d)`, "g"))];
  const years = dateRange.match(/\b20\d{2}\b/g);
  if (found.length === 0 || !years) return null;
  const [, firstMonth, firstDay] = found[0];
  let lastMonth = firstMonth;
  let lastDay = "";
  if (found.length > 1) {
    [, lastMonth, lastDay] = found[1];
  } else {
    const rest = dateRange.slice(found[0].index + found[0][0].length);
    lastDay = rest.match(/^(?:st|nd|rd|th)?\s*(?:-|–|to|through)\s*(\d{1,2})(?!\d)/)?.[1] ?? "";
  }
  if (!lastDay) return null;
  const year = Number(years[years.length - 1]);
  const to = Date.UTC(year, MONTHS.indexOf(lastMonth), Number(lastDay));
  let from = Date.UTC(year, MONTHS.indexOf(firstMonth), Number(firstDay));
  if (from > to) from = Date.UTC(year - 1, MONTHS.indexOf(firstMonth), Number(firstDay));
  return { from, to };
}

interface LineDate extends Days {
  /** The words in the line that name the date, and where they start. */
  words: string;
  at: number;
}

// The one day, or run of days, that a Week at a Glance line is about. Anything
// unclear gets no date, so the email never shows a day the issue did not give.
function lineDate(item: string, issue: Days | null): LineDate | null {
  if (!issue) return null;
  const months = MONTHS.join("|");
  const pattern = new RegExp(
    `(\\b(?:through|thru|until|ends)\\s+(?:[A-Z][a-z]+day,?\\s+)?)?(?:\\b(${WEEKDAYS.join("|")}),?\\s+)?\\b(${months})\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?` +
      `(?:\\s*(?:to|through|-|–)\\s*(?:(${months})\\s+)?(\\d{1,2})(?![\\d:])(?:st|nd|rd|th)?)?`,
    "g",
  );
  const found = [...item.matchAll(pattern)];
  if (found.length !== 1) return null;
  const [words, through, weekday, month, day, endMonth, endDay] = found[0];
  const at = found[0].index;
  // "December 18 and 19" or "December 18, 19 and 20": more days than a tile can show.
  const moreDays = /^\s*(?:(?:,\s*)?(?:and|&)\s*(?:\d|(?:Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day)|,\s*\d{1,2}(?:st|nd|rd|th)?\s*(?:,|and\b|&))/;
  if (through || moreDays.test(item.slice(at + words.length))) return null;
  let year = new Date(issue.from).getUTCFullYear();
  if (Date.UTC(year, MONTHS.indexOf(month), Number(day)) < issue.from) year = new Date(issue.to).getUTCFullYear();
  const from = Date.UTC(year, MONTHS.indexOf(month), Number(day));
  const to = endDay ? Date.UTC(year, MONTHS.indexOf(endMonth || month), Number(endDay)) : from;
  if (from < issue.from || from > issue.to || to < from) return null;
  // A weekday that does not fit its date is left in the text for a person to see.
  if (weekday && weekday !== WEEKDAYS[new Date(from).getUTCDay()]) return null;
  return { from, to, words, at };
}

// A tear-off calendar leaf. Friday to Sunday are orange.
function dayTile(days: Days | null, nowOpen: boolean): string {
  let top = nowOpen ? "Now" : "Also";
  let middle = nowOpen ? "Open" : "&#9733;";
  let bottom = "";
  let weekend = false;
  let size = nowOpen ? 17 : 30;
  if (days) {
    const start = new Date(days.from);
    const end = new Date(days.to);
    const weekday = (date: Date) => WEEKDAYS[date.getUTCDay()].slice(0, 3);
    const month = (date: Date) => MONTHS[date.getUTCMonth()].slice(0, 3);
    const run = days.to > days.from;
    top = run ? `${weekday(start)}-${weekday(end)}` : weekday(start);
    middle = run ? `${start.getUTCDate()}-${end.getUTCDate()}` : `${start.getUTCDate()}`;
    bottom = run && month(start) !== month(end) ? `${month(start)}-${month(end)}` : month(start);
    weekend = [0, 5, 6].includes(start.getUTCDay());
    size = run ? 19 : 32;
  }
  const face = weekend ? ORANGE : CREAM;
  const ink = weekend ? "#ffffff" : INK;
  const monthRow = bottom
    ? `<tr><td align="center" bgcolor="${face}" style="background: ${face}; border-radius: 0 0 10px 10px; padding: 0 2px 7px; font-family: ${BODY_FONT}; font-size: 12px; line-height: 1.2; font-weight: 800; letter-spacing: 2px; text-transform: uppercase; color: ${ink};">${bottom}</td></tr>`
    : "";
  return `<table ${BOX} width="64" style="width: 64px; border-collapse: separate;">
<tr><td align="center" bgcolor="${INK}" style="background: ${INK}; border-radius: 10px 10px 0 0; padding: 5px 1px; font-family: ${BODY_FONT}; font-size: 12px; line-height: 1.2; font-weight: 800; text-transform: uppercase; color: ${weekend ? SUN : "#ffffff"};">${top}</td></tr>
<tr><td align="center" height="42" bgcolor="${face}" style="background: ${face}; height: 42px; border-radius: ${bottom ? "0" : "0 0 10px 10px"}; padding: ${bottom ? "4px 1px 0" : "4px 1px"}; font-family: ${POSTER_FONT}; font-size: ${size}px; line-height: 1.1; font-weight: 900; letter-spacing: -0.5px; text-transform: uppercase; white-space: nowrap; color: ${ink};">${middle}</td></tr>
${monthRow}
</table>`;
}

// "Name, the rest" becomes a headline with the details under it. What the day
// tile already says (the date, or "now open") is not said a second time.
function lineupText(item: string, date: LineDate | null, nowOpen: boolean): string {
  const comma = item.includes("**") ? null : item.match(/^([^,*]{3,70}), (.+)$/);
  // "Saturday, December 19: ..." opens with its date, not with a name.
  const split = comma && !WEEKDAYS.includes(comma[1]) ? comma : null;
  const title = split ? split[1] : "";
  let details = split ? split[2] : item;
  if (date) {
    const at = details.indexOf(date.words);
    if (at >= 0) {
      const before = details.slice(0, at);
      const after = details.slice(at + date.words.length);
      // A date that finishes a phrase stays: without it "carols on Friday
      // December 18" would be left as "carols on".
      const leansOn = /(?:\b(?:on|at|from|of|for|by|to|in|is|are|the|a|an|and|or|this|next|every|each|starting|beginning|before|after|since|between|than)|&)\s*$/i.test(before);
      // Only where the date stands on its own: before "@ place", at the end, or
      // first with a comma after it. Anywhere else it is part of the sentence.
      if (!leansOn && /^\s*@/.test(after)) details = `${before.replace(/[,:;\s–—-]+$/, "")} ${after.trim()}`.trim();
      else if (!leansOn && /^\s*\.?\s*$/.test(after)) details = before.replace(/[.,:;\s–—-]+$/, "");
      else if (!before.trim() && /^\s*,/.test(after)) details = after.replace(/^\s*,\s*/, "");
    }
  }
  if (nowOpen) details = details.replace(/^now open\b[\s,]*(?=@)/i, "");
  // A line of details that now starts at its place gets a map pin for the "@".
  if (split) details = details.replace(/^@\s*/, "📍 ");
  if (!split) return `<div style="font-size: 16px; line-height: 1.45; font-weight: 700; color: ${INK};">${renderInline(details || item)}</div>`;
  details = details.replace(/^[a-z](?=[a-z\s])/, (first) => first.toUpperCase());
  const under = details
    ? `\n<div style="margin-top: 3px; font-size: 14px; line-height: 1.45; color: #454B61;">${renderInline(details)}</div>`
    : "";
  return `<div style="font-size: 17px; line-height: 1.3; font-weight: 800; color: ${INK};">${renderInline(title)}</div>${under}`;
}

// This Week at a Glance, in the issue's own order. Neighbouring lines about the
// same day share one card. The clip shows only the first lines (limit) and says,
// in a link to the full issue, how many are left.
function lineupBlock(all: string[], dateRange: string, clip?: { limit: number; fullIssueUrl: string }): string {
  if (all.length === 0) return "";
  const items = all.slice(0, clip ? clip.limit : all.length);
  const left = all.length - items.length;
  const issue = issueDays(dateRange);
  const cards: { key: string; date: LineDate | null; nowOpen: boolean; picks: string[] }[] = [];
  for (const item of items) {
    const date = lineDate(item, issue);
    const nowOpen = !date && /\bnow open\b/i.test(item);
    const key = date ? `${date.from}-${date.to}` : nowOpen ? "now" : "also";
    const pick = lineupText(item, date, nowOpen);
    const last = cards[cards.length - 1];
    if (last && last.key === key) last.picks.push(pick);
    else cards.push({ key, date, nowOpen, picks: [pick] });
  }
  const tiles = cards.some((card) => card.date);

  const list = cards
    .map((card) => {
      const picks = card.picks
        .map((pick, i) => i ? `<div style="border-top: 2px dotted #E4D8C6; padding-top: 11px; margin-top: 11px;">${pick}</div>` : pick)
        .join("");
      const tile = tiles ? `<td width="64" valign="top" style="width: 64px; padding: 10px 0 10px 10px;">${dayTile(card.date, card.nowOpen)}</td>` : "";
      return `<table ${TABLE} bgcolor="#ffffff" style="background: #ffffff; border-radius: 14px; border-collapse: separate; margin-top: 10px;"><tr>
${tile}<td valign="top" style="padding: 12px; font-family: ${BODY_FONT};">${picks}</td>
</tr></table>`;
    })
    .join("");

  const rest = clip && left > 0
    ? `<p style="margin: 16px 0 0; text-align: center; font-size: 15px; line-height: 1.5; font-weight: 800; color: ${RUST};">${fullIssueLink(clip.fullIssueUrl)} style="color: ${RUST}; text-decoration: underline;">+ ${left} more ${left === 1 ? "event" : "events"} in the full issue</a></p>`
    : "";
  return block(
    `<div style="padding: 0 8px;">${label("The Lineup", RUST)}${heading("This Week at a Glance")}${rule(ORANGE)}</div><div style="margin-top: -10px;">${list}</div>${rest}`,
    CREAM,
    "28px 14px",
  );
}

// "🎄 **Headline.** Details" is set as a headline with its icon and the details.
function storyRows(items: string[], colors: { head: string; body: string; line: string }): string {
  const rows = items
    .map((item, i) => {
      const found = item.match(/^\s*([^\p{L}\p{N}\s*"'([$]*)\s*\*\*([^*]+)\*\*\s*([\s\S]*)$/u);
      // "**Blue Man Group** at Straz Center" is one sentence, not a headline.
      const parts = found && (/[.!?:]\s*$/.test(found[2]) || !/^\p{Ll}/u.test(found[3])) ? found : null;
      const body = (text: string) => `<div style="font-size: 15px; line-height: 1.6; color: ${colors.body};">${renderInline(text)}</div>`;
      const text = parts
        ? `<div style="margin-bottom: 6px; font-size: 17px; line-height: 1.35; font-weight: 800; color: ${colors.head};">${parts[1] ? `${escapeText(parts[1])}&nbsp; ` : ""}${renderInline(parts[2])}</div>
${body(parts[3].replace(/^[,;:.]\s*/, ""))}`
        : body(item);
      const border = i ? `border-top: 1px solid ${colors.line};` : "";
      return `<tr><td style="padding: 15px 0; ${border} font-family: ${BODY_FONT};">${text}</td></tr>`;
    })
    .join("");
  return `<table ${TABLE}>${rows}</table>`;
}

// One section told item by item: a small label, the big heading, then the rows.
// A section the issue does not have takes no room.
function listBlock(kicker: string, title: string, items: string[], background = "#ffffff"): string {
  if (items.length === 0) return "";
  const line = background === CREAM ? "#EBD9C0" : "#E9E2D8";
  return block(
    `${kicker ? label(kicker, RUST) : ""}${heading(title)}${rule(ORANGE)}<div style="margin-top: -10px;">${storyRows(items, { head: INK, body: "#3B4157", line })}</div>`,
    background,
    "28px 22px 14px",
  );
}

// The forecast: the issue's words about the week, then a row for each day, with
// Friday to Sunday tinted.
function weatherBlock(intro: string, days: ParsedNewsletter["weatherTable"]): string {
  if (!intro && days.length === 0) return "";
  const cell = (value: string, style = "") =>
    `<td valign="top" style="padding: 9px 4px; border-top: 1px solid #E9E2D8;${style}">${renderInline(value)}</td>`;
  // The day and the temperatures never break in two on a narrow phone.
  const head = (text: string) => `<td style="padding: 0 4px 6px; font-weight: 800; white-space: nowrap; color: ${RUST};">${text}</td>`;
  const rows = days
    .map((d) => `<tr${/^(Fri|Sat|Sun)/.test(d.day) ? ` bgcolor="${CREAM}"` : ""}>${cell(d.day, " font-weight: 900; white-space: nowrap;")}${cell(d.emoji)}${cell(d.hiLo, " font-weight: 800; white-space: nowrap;")}${cell(d.conditions)}</tr>`)
    .join("");
  const table = rows
    ? `<table ${TABLE} style="border-collapse: collapse; font-size: 14px; line-height: 1.4; color: ${INK};"><tr>${head("Day")}${head("")}${head("High/Low")}${head("Conditions")}</tr>${rows}</table>`
    : "";
  const about = intro
    ? `<p style="margin: 0 0 16px; font-size: 16px; line-height: 1.65; color: #2B3045;">${renderInline(intro)}</p>`
    : "";
  return block(`${label("The Forecast", RUST)}${heading("Tampa's 7-Day Weather Whisper")}${rule(ORANGE)}${about}${table}`);
}

// The day an event line opens with, such as "Friday December 18".
const OPENING_DAY = new RegExp(`^(?:(?:${WEEKDAYS.join("|")}),?\\s+)?(?:${MONTHS.join("|")})\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d)`);

// The Event Roundup, kept short: each event's name, then the issue's own words
// for when and where with the day in colour. A heavy line marks a new day.
function roundupBlock(items: string[]): string {
  if (items.length === 0) return "";
  let lastDay = "";
  const rows = items
    .map((item, i) => {
      const found = item.match(/^\s*([^\p{L}\p{N}\s*"'([$]*)\s*\*\*([^*]+)\*\*,?\s*([\s\S]*)$/u);
      const details = found?.[3] ?? "";
      const day = details.match(OPENING_DAY)?.[0] ?? "";
      // "Friday, December 18th" and "December 18" are the same day.
      const date = day.replace(/^[A-Za-z]+day,?\s+/, "").replace(/(?:st|nd|rd|th)$/, "");
      const border = i === 0 ? "" : date !== lastDay ? `border-top: 3px solid ${INK}; ` : "border-top: 1px solid #E4D8C6; ";
      lastDay = date;
      // Every line starts with the same calendar picture, which says nothing here.
      const icon = found?.[1].replace("📅", "").trim();
      const name = found ? `${icon ? `${escapeText(icon)} ` : ""}${renderInline(found[2])}` : renderInline(item);
      const under = details
        ? `<div style="font-size: 14px; line-height: 1.5; color: #454B61;">${day ? `<b style="color: ${RUST};">${escapeText(day)}</b>` : ""}${renderInline(details.slice(day.length))}</div>`
        : "";
      return `<div style="${border}padding: 10px 0;"><div style="font-size: 16px; line-height: 1.4; font-weight: 800; color: ${INK};">${name}</div>${under}</div>`;
    })
    .join("");
  return block(
    `<div style="padding: 0 8px;">${label("On the Calendar", RUST)}${heading("What's Happenin'. Event Roundup")}${rule(ORANGE)}</div><table ${TABLE} bgcolor="#ffffff" style="background: #ffffff; border-radius: 14px; border-collapse: separate;"><tr><td style="padding: 4px 14px; font-family: ${BODY_FONT};">${rows}</td></tr></table>`,
    CREAM,
    "28px 14px",
  );
}

// The first bold headline among a section's items ("🎄 **Headline.** Details"), as
// plain text a little under 70 characters, cut at a word with "…" when it is longer.
// A section whose items have no bold headline has none.
const HOOK_LENGTH = 80;
// A cut never ends on a small joining word ("...without buying a…").
const DANGLING_WORDS = /(?:\s+(?:a|an|the|and|or|but|of|to|in|on|at|for|with|by|from|as))+$/i;
function hookOf(items: string[]): string {
  for (const item of items) {
    const found = item.match(/^\s*[^\p{L}\p{N}\s*"'([$]*\s*\*\*([^*]+)\*\*/u);
    const text = found ? found[1].replace(/\s+/g, " ").trim() : "";
    if (!text) continue;
    if (text.length <= HOOK_LENGTH) return text;
    const cut = text.slice(0, HOOK_LENGTH + 1);
    const space = cut.lastIndexOf(" ");
    // A word longer than the cut is cut where it stands, whole characters only.
    const kept = space >= 40 ? cut.slice(0, space) : Array.from(text).slice(0, HOOK_LENGTH).join("");
    const trimEnd = (value: string) => value.replace(/[\s,;:.\-]+$/, "");
    return `${trimEnd(trimEnd(kept).replace(DANGLING_WORDS, ""))}…`;
  }
  return "";
}

// The clip tells what else is in the full issue: each section it has, with how
// much is in it and, under its name, its first headline. A section the issue does
// not have is not listed. Each row opens the full issue.
function alsoBlock(parsed: ParsedNewsletter, marvTips: string[], fullIssueUrl: string): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const lists: [string, string[], string, string][] = [
    ["On the Water", parsed.onTheWater ?? [], "update", "updates"],
    ["Marv's Tampa Pro Tips", marvTips, "tip", "tips"],
    ["Digest", parsed.digest, "story", "stories"],
    ["Hidden Gems", parsed.hiddenGems, "gem", "gems"],
    ["New in Town", parsed.localBusiness, "item", "items"],
    ["Civic & Community", parsed.civic, "item", "items"],
    ["Upcoming Features", parsed.upcomingFeatures, "feature", "features"],
    ["Event Roundup", parsed.eventRoundup, "event", "events"],
  ];
  // In the order the full issue has them. The recap and the weather have no hook.
  const found: [string, string, string][] = [];
  if (parsed.recap) found.push(["Last week's Recap", "", ""]);
  if (parsed.weatherTable.length > 0 || parsed.weatherIntro) {
    found.push(["7-Day Weather", parsed.weatherTable.length > 0 ? count(parsed.weatherTable.length, "day", "days") : "", ""]);
  }
  for (const [name, items, one, many] of lists) if (items.length > 0) found.push([name, count(items.length, one, many), hookOf(items)]);
  if (found.length === 0) return "";

  const rows = found
    .map(([name, size, hook], i) => {
      const line = i ? " border-top: 1px solid #E4D8C6;" : "";
      const under = hook
        ? `<span style="display: block; margin-top: 2px; font-size: 14px; line-height: 1.4; font-weight: 400; color: #5A6072;">${escapeText(hook)}</span>`
        : "";
      return `<tr>
<td valign="top" style="padding: 0;${line} font-family: ${BODY_FONT}; font-size: 16px; line-height: 1.4; font-weight: 800; color: ${INK};">${fullIssueLink(fullIssueUrl)} style="display: block; padding: 11px 0; color: ${INK}; text-decoration: none;"><span style="color: ${INK};">${escapeText(name)}</span>${under}</a></td>
<td valign="top" align="right" style="padding: 11px 0 11px 12px;${line} font-family: ${BODY_FONT}; font-size: 15px; line-height: 1.4; font-weight: 800; white-space: nowrap; color: ${RUST};">${escapeText(size)}</td>
</tr>`;
    })
    .join("");
  return block(
    `<div style="padding: 0 8px;">${label("More to read", RUST)}${heading("Also in the full issue", INK, 26)}${rule(ORANGE)}</div><table ${TABLE} bgcolor="#ffffff" style="background: #ffffff; border-radius: 14px; border-collapse: separate;"><tr><td style="padding: 4px 16px;"><table ${TABLE}>${rows}</table></td></tr></table>`,
    CREAM,
    "28px 14px",
  );
}

// The clip ends in this: one big button to the full issue on the site. A test copy
// says what the button does before the issue is approved. When the test copy's
// links go to a private preview (previewLink), it says that instead.
function readBlock(fullIssueUrl: string, testCopy: boolean, isMock = false, previewLink = false): string {
  // A mock is never put online, so approving it never makes the button work.
  const testLine = isMock
    ? "TEST COPY: this is a practice issue and is never put online, so this button will not open it."
    : previewLink
      ? "TEST COPY: this button opens a private preview of the full issue in your browser. The link works for 7 days."
      : "TEST COPY: this button and every other link to the full issue open it only after you approve it. Until then they land on the archive page.";
  const test = testCopy
    ? `
<p style="margin: 10px 0 0; text-align: center; font-size: 14px; line-height: 1.5; font-weight: 800; color: ${SUN};">${testLine}</p>`
    : "";
  return block(
    `${wideButton(fullIssueUrl, "Read the Full Issue →")}
<p style="margin: 12px 0 0; text-align: center; font-size: 14px; line-height: 1.5; color: #D5D8E4;">Opens in your browser</p>${test}`,
    INK,
    "26px 22px 24px",
  );
}

// The clip is the email that is sent: the top of the issue, the Community Pick's
// first paragraph and a big button to the rest. The full issue is every section,
// in the order the site shows them.
type Mode = "clip" | "full";

// The link to the full issue. It goes through /api/auth/sub so clicking it sets
// the 30-day cookie on whatever device they open the email on: phone, iPad,
// laptop, anywhere. It lands on /read, which shows the whole issue in this same
// email layout (app/newsletter/[issue]/read/route.ts), and the click still counts
// for the issue because the path starts with /newsletter/<number>.
function fullIssueUrlFor(siteUrl: string, accessToken: string, issueNumber: number): string {
  // The token goes into an href, so it is escaped like any other text. A real token
  // (letters and digits) comes out exactly as it went in.
  return `${siteUrl}/api/auth/sub?token=${escapeText(accessToken)}&to=/newsletter/${issueNumber}/read`;
}

interface Email {
  fullIssueUrl: string;
  /** The rows of the email, between the masthead and the footer, for one mode. */
  rows: (mode: Mode) => string;
  /** The whole HTML document around some rows. */
  document: (rows: string) => string;
}

function prepareEmail(
  parsed: ParsedNewsletter,
  siteUrl: string,
  unsubscribeUrl: string,
  issueNumber: number,
  accessToken: string,
  subscriberId?: string,
  referralCount: number = 0,
  testCopy: boolean = false,
  previewUrl?: string
): Email {
  // Never invent a date: an issue without one is broken and must not go out.
  if (!parsed.dateRange) throw new Error("Issue has no date range");

  // A test copy of a real issue may send every full-issue link to a private
  // preview instead. A mock is never put online and never gets one. A real send
  // and the approval preview never pass previewUrl, so they are not affected.
  const previewLink = testCopy && parsed.isMock !== true && !!previewUrl ? escapeText(previewUrl) : "";
  const fullIssueUrl = previewLink || fullIssueUrlFor(siteUrl, accessToken, issueNumber);

  // Teaser: use the issue's own "In Today's Pulse" if it defines one, otherwise
  // derive one from the first three Week at a Glance items so every issue has it.
  const teaser =
    parsed?.inTodaysPulse && parsed.inTodaysPulse.length > 0
      ? parsed.inTodaysPulse
      : (parsed?.weekAtAGlance || []).slice(0, 3);

  // A banner with an address we won't link to is left out of the email. An
  // address on our own site is written out in full: an inbox has no site.
  const media = shownMedia(parsed);
  const shown = media.banner;
  const absolute = (url: string) => escapeText(url.startsWith("/") ? siteUrl + url : url);
  const banner = shown
    ? {
        href: absolute(shown.href),
        src: absolute(shown.src),
        alt: escapeText(shown.alt),
      }
    : null;
  // The first picture leads, the second is the Community Pick's, the third
  // closes the Event Roundup.
  const [heroImage, pickImage, lastImage] = media.images;

  // Referral: personalized link + progress toward the next giveaway entry.
  // Used as an href and as text below, so the id is escaped once, here.
  const referralUrl = subscriberId ? `${siteUrl}?ref=${escapeText(subscriberId)}` : siteUrl;
  const next = nextReward(referralCount);
  const referralProgress = `You have <strong>${referralCount}</strong> referral${referralCount === 1 ? "" : "s"}. ` + (next
    ? `Get <strong>${next.count - referralCount}</strong> more to be entered for ${next.prize}.`
    : "You've reached every giveaway milestone. Thank you for spreading the word.");

  // The line an inbox shows next to the subject. The filler keeps the text that
  // follows it out of that line.
  const preheader = teaser.length > 0
    ? `
  <div style="display: none; max-height: 0; max-width: 0; overflow: hidden; opacity: 0; mso-hide: all; font-size: 1px; line-height: 1px; color: #E9E3DA;">${escapeText(teaser.map((item) => item.replace(/\*/g, "")).join(" · "))}${"&#8204;&nbsp;".repeat(80)}</div>`
    : "";

  // A practice copy says so at the very top of every copy of it.
  const mockBanner = parsed.isMock
    ? block(`<p style="margin: 0; text-align: center; font-size: 14px; line-height: 1.5; font-weight: 800; letter-spacing: 0.04em;">MOCK ISSUE. A practice copy, not a real newsletter. Nobody on the list gets it.</p>`, "#FEF3C7", "12px 16px")
    : "";

  const masthead =
    block(
      `<h1 class="tp-title" style="margin: 0; text-align: center; font-family: ${POSTER_FONT}; font-size: 46px; line-height: 1; font-weight: 900; letter-spacing: -1.5px; text-transform: uppercase; color: #ffffff;">Tampa Pulse</h1>
<p style="margin: 7px 0 0; text-align: center; font-size: 14px; line-height: 1.4; font-weight: 800; letter-spacing: 3px; text-transform: uppercase; color: ${INK};">${escapeText(parsed.subtitle || "The Bay, Simplified")}</p>`,
      ORANGE,
      "18px 16px 14px",
    ) +
    block(
      `<p style="margin: 0; text-align: center; font-size: 14px; line-height: 1.45; font-weight: 800; color: ${SUN};">Issue #${escapeText(String(parsed.issueNumber))} &middot; ${escapeText(parsed.dateRange)}</p>`,
      INK,
      "9px 12px",
    );
  // A slim link under the Issue # bar, for a reader who wants all of it at once.
  const tapBar = block(
    `<p style="margin: 0; text-align: center; font-size: 15px; line-height: 1.4; font-weight: 800; color: ${INK};">${fullIssueLink(fullIssueUrl)} style="color: ${INK}; text-decoration: underline;">Tap to read the full issue →</a></p>`,
    CREAM,
    "9px 12px",
  );

  const tickets = banner ? button(banner.href, "🎟️ Get Your Tickets →") : "";
  const bannerBlock = banner
    ? block(
        `<a href="${banner.href}" style="display: block;"><img src="${banner.src}" alt="${banner.alt}" width="564" style="width: 100%; height: auto; border-radius: 12px; display: block; border: 0;" /></a>
<div style="padding-top: 14px;">${tickets}</div>`,
        "#ffffff",
        "18px 18px 22px",
      )
    : "";

  const recap = parsed.recap
    ? block(
        label("Recap", RUST) + parsed.recap.split(/\n\s*\n/)
          .map((p) => `<p style="margin: 0 0 10px; font-size: 16px; line-height: 1.65; color: #2B3045;">${renderInline(p.trim())}</p>`)
          .join(""),
        "#ffffff",
        "0 22px 18px",
      )
    : "";

  // The parser takes the stars off Marv's Pro Tips and hands the bold words over
  // on their own; put them back so each tip gets its headline.
  const marvTips = parsed.proTips.map(({ text, bold }) => (bold ? text.replace(bold, () => `**${bold}**`) : text));

  const water = parsed.onTheWater?.length
    ? block(
        `${label("Bay and Gulf", "#BFEDEF")}${heading("&#127754; On the Water", "#ffffff")}${rule(SUN)}<div style="margin-top: -10px;">${storyRows(parsed.onTheWater, { head: "#ffffff", body: "#E6F6F6", line: "#3E9096" })}</div>`,
        TEAL,
        "28px 22px 14px",
      )
    : "";

  // The issue's own goodbye. The stock line is only for an issue that has none. The
  // clip, which ends in the big button, keeps only its last two paragraphs
  // ("See you next Thursday." and the name).
  const goodbye = (parsed as Issue).closer || parsed.signoff;
  const signoff = (clip: boolean): string => {
    const said = clip && goodbye ? goodbye.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p).slice(-2).join("\n\n") : goodbye;
    return said
      ? block(
          `<p style="margin: 0; font-size: 17px; line-height: 1.6; font-weight: 600; color: ${INK};">${renderInline(said).replace(/\n/g, "<br />")}</p>` +
            (banner ? `<div style="padding-top: 20px;">${tickets}</div>` : ""),
        )
      : banner
        ? block(tickets)
        : "";
  };

  // The whole card is the link, so it is easy to tap.
  const guide = (emoji: string, path: string, name: string, columns = 1) =>
    `<td${columns > 1 ? ` colspan="${columns}"` : ""} width="${columns * 50}%" valign="top" bgcolor="${CREAM}" style="width: ${columns * 50}%; background: ${CREAM}; border-radius: 12px; font-family: ${BODY_FONT};"><a href="${siteUrl}${path}" style="display: block; padding: 13px 12px; font-size: 15px; line-height: 1.35; font-weight: 800; color: ${RUST}; text-decoration: none;"><span style="display: block; font-size: 22px; line-height: 1.3; margin-bottom: 5px;">${emoji}</span><span style="color: ${RUST}; text-decoration: underline;">${name}</span></a></td>`;
  // The summer list only makes sense on a summer issue.
  const summer = /\b(May|June|July|August)\b/.test(parsed.dateRange);
  const lastGuides = summer
    ? guide("☀️", "/guides/tampa-summer-bucket-list", "Tampa Summer Bucket List") + guide("📚", "/guides", "All Tampa Bay guides")
    : guide("📚", "/guides", "All Tampa Bay guides", 2);
  const guides = block(
    `<div style="padding: 0 6px;">${heading("Keep These Handy", INK, 22)}</div>
<table ${TABLE} style="margin-top: 8px; border-collapse: separate; border-spacing: 6px; table-layout: fixed;">
<tr>${guide("🏈", "/guides/bucs-game-day-guide", "Bucs Game Day Guide")}${guide("🐶", "/guides/dog-friendly-tampa", "Dog Friendly Tampa")}</tr>
<tr>${lastGuides}</tr>
</table>`,
    "#ffffff",
    "6px 16px 24px",
  );

  const share = block(
    `<div style="text-align: center;">
${label("Share the Pulse", INK)}
<p style="margin: 0 0 10px; font-family: ${POSTER_FONT}; font-size: 23px; line-height: 1.2; font-weight: 900; color: ${INK};">Know someone who should be reading this?</p>
<p style="margin: 0 0 16px; font-size: 15px; line-height: 1.55; color: ${INK};">${referralProgress}</p>
${button(referralUrl, "Share your link →", INK)}
<p style="margin: 14px 0 0; font-size: 14px; line-height: 1.5; color: ${INK}; word-break: break-all;">${referralUrl}</p>
</div>`,
    SUN,
    "28px 22px",
  );

  const instagram = block(
    `<div style="text-align: center;">
<p style="margin: 0 0 8px; font-family: ${POSTER_FONT}; font-size: 21px; line-height: 1.25; font-weight: 900; color: #ffffff;">Can't wait until next Thursday?</p>
<p style="margin: 0 0 16px; font-size: 15px; line-height: 1.55; color: #D5D8E4;">We post daily Tampa updates on Instagram — new openings, development drops, events.</p>
${button("https://instagram.com/thetampapulse", "Follow @thetampapulse →")}
</div>`,
    INK,
    "28px 22px",
  );

  const footerLink = `color: ${RUST}; text-decoration: underline;`;
  // The issue's own closing lines, with the reader's link where the writer left a
  // place for it.
  const closing = parsed.footer
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line)
    .map((line) => renderInline(line).replace("[your referral link]", () => `<a href="${referralUrl}" style="${footerLink}">your referral link</a>`))
    .join("<br />");
  const footer = block(
    `<div style="text-align: center;">
<p style="margin: 0 0 12px; font-size: 14px; line-height: 1.55; color: #5A6072;">${closing || "Tampa Pulse — The weekly rundown of what's actually happening in Tampa Bay."}</p>
<p style="margin: 0; font-size: 14px; line-height: 1.8; color: #5A6072;"><a href="${siteUrl}" style="${footerLink}">Website</a> &nbsp;&middot;&nbsp; <a href="https://instagram.com/thetampapulse" style="${footerLink}">Instagram</a> &nbsp;&middot;&nbsp; <a href="${escapeText(unsubscribeUrl)}" style="${footerLink}">Unsubscribe</a></p>
</div>`,
    "#ffffff",
    "24px 22px 28px",
  );

  // One list of rows for both: the clip stops after the Week at a Glance and the
  // Community Pick's first paragraph, then points at the rest. The full issue is
  // in the order the issue is written and the site shows it.
  const rows = (mode: Mode): string => {
    const clip = mode === "clip";
    return [
      mockBanner,
      masthead,
      ...(clip ? [tapBar] : []),
      stripe(SUN, 5),
      bannerBlock,
      picture(landscape(heroImage), siteUrl),
      coverBlock(teaser),
      greetingBlock(parsed.greeting || "", clip),
      ...(clip ? [] : [recap]),
      proTipBlock(parsed.proTip, clip),
      lineupBlock(parsed.weekAtAGlance || [], parsed.dateRange, clip ? { limit: CLIP_LINEUP, fullIssueUrl } : undefined),
      ...(clip
        ? [
            communityPickBlock(parsed, pickImage, siteUrl, fullIssueUrl),
            alsoBlock(parsed, marvTips, fullIssueUrl),
            readBlock(fullIssueUrl, testCopy, parsed.isMock === true, previewLink !== ""),
          ]
        : [
            weatherBlock(parsed.weatherIntro, parsed.weatherTable),
            water,
            listBlock("Marv's Playbook", "&#127919; Marv's Tampa Pro Tips", marvTips, CREAM),
            listBlock("The Rundown", "Digest", parsed.digest),
            listBlock("Off the Beaten Path", "&#128142; Hidden Gems", parsed.hiddenGems, CREAM),
            communityPickBlock(parsed, pickImage, siteUrl),
            listBlock("", "New in Town", parsed.localBusiness),
            listBlock("", "Civic &amp; Community", parsed.civic),
            listBlock("", "Upcoming Features", parsed.upcomingFeatures),
            roundupBlock(parsed.eventRoundup),
            picture(landscape(lastImage), siteUrl),
          ]),
      signoff(clip),
      guides,
      share,
      instagram,
      footer,
    ].join("");
  };

  // The style block is only extras. Outlook ignores max-width, hence its own
  // 600px table.
  const document = (innerRows: string): string => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${escapeText(parsed?.title || "Tampa Pulse")}</title>
  <style>
    :root { color-scheme: light; supported-color-schemes: light; }
    body { margin: 0; padding: 0; background: #E9E3DA; color: ${INK}; font-family: ${BODY_FONT}; -webkit-text-size-adjust: 100%; }
    @media (max-width: 420px) {
      .tp-pad { padding-left: 16px !important; padding-right: 16px !important; }
      .tp-title { font-size: 40px !important; }
      .tp-lead { font-size: 25px !important; }
      .tp-name { font-size: 34px !important; }
      .tp-head { font-size: 25px !important; }
      .tp-big { font-size: 22px !important; }
    }
  </style>
</head>
<body>${preheader}
  <table ${TABLE} bgcolor="#E9E3DA" style="background: #E9E3DA;"><tr><td align="center" style="padding: 0;">
  <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
  <table ${TABLE} bgcolor="#ffffff" style="width: 100%; max-width: 600px; margin: 0 auto; background: #ffffff;">${innerRows}
  </table>
  <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table>
</body>
</html>
  `.trim();

  return { fullIssueUrl, rows, document };
}

/**
 * The email that is sent: a clip of the issue (its top, the Week at a Glance and
 * the Community Pick's first paragraph) that ends in a big button to the full
 * issue on the website. A test copy (options.testCopy) also says that the button
 * only works once the issue is approved, or, when options.fullIssueUrl is given
 * (a private preview link), that the button opens a private preview. That link
 * replaces the full-issue link everywhere in the clip, and only in a test copy of
 * a real issue. The preview and the real send never have either.
 */
export function renderNewsletterHTML(
  parsed: ParsedNewsletter,
  siteUrl: string,
  unsubscribeUrl: string,
  issueNumber: number,
  accessToken: string,
  subscriberId?: string,
  referralCount: number = 0,
  options?: { testCopy?: boolean; fullIssueUrl?: string }
): string {
  const email = prepareEmail(
    parsed,
    siteUrl,
    unsubscribeUrl,
    issueNumber,
    accessToken,
    subscriberId,
    referralCount,
    options?.testCopy === true,
    options?.fullIssueUrl
  );
  return email.document(email.rows("clip"));
}

/**
 * The same email document with the whole issue in it. It is not what is sent;
 * the preview and the tools use it to read every section in one piece.
 */
export function renderFullIssueHTML(
  parsed: ParsedNewsletter,
  siteUrl: string,
  unsubscribeUrl: string,
  issueNumber: number,
  accessToken: string,
  subscriberId?: string,
  referralCount: number = 0
): string {
  const email = prepareEmail(parsed, siteUrl, unsubscribeUrl, issueNumber, accessToken, subscriberId, referralCount);
  return email.document(email.rows("full"));
}

// ── Preview ──────────────────────────────────────────────────────────

// Spelled out by hand: the text is part of the hash, so it must not change when
// the server's locale data does.
function lastSendDay(issueDate: string): string {
  const day = new Date(Date.parse(`${issueDate}T00:00:00Z`) + 2 * DAY);
  return `${WEEKDAYS[day.getUTCDay()]}, ${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}, ${day.getUTCFullYear()}`;
}

// The issue page shows long and short dashes as hyphens; the preview does too.
const dashes = (text: string) => text.replace(/[–—]/g, "-");

/**
 * The real email (the clip), with a note on what approving does, and under it
 * the whole issue, so a founder can read all of it before approving.
 */
export function renderPreview(
  parsed: ParsedNewsletter,
  siteUrl: string,
  issue: { number: number; issueDate: string }
): string {
  const built = prepareEmail(
    parsed,
    siteUrl,
    `${siteUrl}/unsubscribe?token=preview`,
    issue.number,
    "preview-token",
    "sample-subscriber-id",
    2
  );
  const email = built.document(built.rows("clip"));
  // A banner or picture nobody will see is easy to miss, so say it, with its
  // addresses as plain text.
  const warning = (text: string, wrap = "break-all") => `
    <p style="margin: 0 0 8px; background: #fef3c7; color: #222; border-radius: 8px; padding: 10px 14px; word-break: ${wrap};">${text}</p>`;
  // The writer never makes numbers up: a day it has no forecast for says so, and
  // that is the one thing to look at before approving.
  const weatherCheck = parsed.weatherTable.some((day) => /unavailable/i.test(day.conditions) || /--/.test(day.hiLo))
    ? warning(`<strong>Forecast gaps.</strong> Some forecast days say Forecast unavailable because the weather service did not answer. Check the table before approving.`, "normal")
    : "";
  // A forecast row the writer left malformed is dropped by the parser, so a table
  // that is not seven days is worth a look too.
  const weatherDays = parsed.weatherTable.length > 0 && parsed.weatherTable.length !== 7
    ? warning(`<strong>Forecast table.</strong> It has ${parsed.weatherTable.length} days, not 7. Check the table before approving.`, "normal")
    : "";
  // The Community Pick's photo is the issue's second picture, taken by position.
  const pictureCount = parsed.images.length;
  const picturesCheck = pictureCount === 3
    ? ""
    : warning(
        pictureCount === 0
          ? `This issue has no pictures, so the Community Pick will have no photo.`
          : pictureCount === 1
            ? `This issue has 1 picture and no second one, so the Community Pick will have no photo.`
            : `This issue has ${pictureCount} pictures; the second one is shown as the Community Pick photo.`,
        "normal",
      );
  const banner = parsed.bannerImage;
  const leftOutBanner =
    banner && !shownMedia(parsed).banner
      ? warning(`<strong>The banner is left out of the email and the website.</strong> Its link and its picture must each be an https address or start with /.<br />Name: ${escapeText(banner.alt)}<br />Link: ${escapeText(banner.href)}<br />Picture: ${escapeText(banner.src)}`)
      : "";
  const leftOutPictures = parsed.images
    .slice(0, 3)
    .filter((image) => !isSafeUrl(image.src))
    .map((image) => warning(`<em>Left out of the website, its address is not an https link: ${escapeText(dashes(image.alt))} (${escapeText(image.src)})</em><br />It is left out of the email too.`))
    .join("");
  const approves = parsed.isMock
    ? `<strong>MOCK ISSUE, practice only.</strong> Approving only rehearses the steps: nothing is put on the website and nobody on the list is emailed. To see the email, use Send a test with your own address. Letting an approved mock run uses up issue number ${issue.number}, so the next real issue would be #${issue.number + 1}. Preview, Send a test and Skip do not.`
    : `Approve: at the time you pick, the website puts the full issue online at ${escapeText(siteUrl)}/newsletter/${issue.number} and emails each subscriber a short clip of it with a Read the Full Issue button.`;
  // A mock is never put online, so its links would open nothing.
  const links = parsed.isMock
    ? `In the real email, the Read the Full Issue button and every other link to the full issue (the Community Pick picture, the Also in the full issue rows, Keep reading) would open the full issue in the reader's browser, in the same bold layout as the email, but a mock is never put online. In this preview every one of them jumps to the full text lower on this page.`
    : `In the real email, the Read the Full Issue button and every other link to the full issue (the Community Pick picture, the Also in the full issue rows, Keep reading) open the whole issue in the reader's browser, in the same bold layout as the email, at /newsletter/${issue.number}/read. A subscriber can read it there once the issue is approved and goes online at the time you pick. In this preview every one of them jumps to the full text lower on this page.`;
  const note = `
  <div style="box-sizing: border-box; max-width: 600px; margin: 0 auto 16px; background: #1a1a1a; color: #fff; padding: 18px 24px; font-size: 13.5px; line-height: 1.6;">
    <p style="margin: 0 0 8px; font-size: 15px; font-weight: 800;">Preview of Issue #${issue.number}. Subject: ${escapeText(parsed.title)}</p>
    <p style="margin: 0 0 8px;"><a href="#website-version" target="_self" style="color: ${SUN}; font-weight: 800; text-decoration: underline;">Jump to the full issue</a> (the whole text, further down this page)</p>${leftOutBanner}${leftOutPictures}${picturesCheck}${weatherCheck}${weatherDays}
    <p style="margin: 0 0 8px;">${approves}</p>
    <p style="margin: 0 0 8px;">Last day it can be sent: <strong>${lastSendDay(issue.issueDate)}</strong>. If nobody approves, nothing is sent.</p>
    <p style="margin: 0 0 8px;">Line under the title on the website: ${escapeText(dashes(parsed.dateRange))} &middot; ${escapeText(parsed.subtitle || "The Bay, Simplified")}</p>
    <p style="margin: 0 0 8px; color: #bbb;">First comes the email as it will arrive: a short clip of the issue (with sample referral and unsubscribe links).</p>
    <p style="margin: 0; color: #bbb;">${links}</p>
  </div>`;

  // The whole issue under the email, in a column as wide as the email. It has no
  // page of its own here, so it is part of this one.
  const websiteTitle = parsed.isMock
    ? `Full text of Issue #${issue.number} (a mock is never put online)`
    : `Full text of Issue #${issue.number} (readers get this same layout in their browser)`;
  const websiteNote = parsed.isMock
    ? `This is the whole of Issue #${issue.number}, every section in the order it is written. Nobody gets this page: a mock is never put online.`
    : `This is the whole of Issue #${issue.number}, every section in the order it is written. A subscriber who taps Read the Full Issue gets this same text in this same bold layout, in their browser, once the issue is approved and online.`;
  const website = `
  <div id="website-version" style="margin: 36px 0 0; padding: 0;">
    <div style="box-sizing: border-box; max-width: 600px; margin: 0 auto 16px; background: ${ORANGE}; color: ${INK}; padding: 18px 24px; border: 4px solid ${INK}; border-radius: 12px; font-size: 14px; line-height: 1.6;">
      <p style="margin: 0 0 6px; font-size: 20px; line-height: 1.25; font-weight: 900;">${websiteTitle}</p>
      <p style="margin: 0; font-weight: 600;">${websiteNote}</p>
    </div>
    <table ${TABLE} bgcolor="#E9E3DA" style="background: #E9E3DA;"><tr><td align="center" style="padding: 0;">
    <table ${TABLE} bgcolor="#ffffff" style="width: 100%; max-width: 600px; margin: 0 auto; background: #ffffff;">${built.rows("full")}
    </table>
    </td></tr></table>
  </div>`;

  // Every link to the full issue points at the /read page, which a subscriber can
  // open only once the issue is approved, and its token is a sample. In the preview
  // each one jumps to the full text below instead (a test fails if one is left out).
  const sampleLink = fullIssueLink(built.fullIssueUrl);

  // Function replacements: issue text may contain "$", which a plain replacement
  // string would treat as a pattern.
  return email
    .split(sampleLink)
    .join(`<a href="#website-version" target="_self" class="${FULL_ISSUE_CLASS}"`)
    .replace("<head>", () => `<head>\n  <base target="_blank">`)
    .replace("<body>", () => `<body>${note}`)
    .replace("</body>", () => `${website}\n</body>`);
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

// The parser swaps the goodbye the writer wrote for a stock line, so it is read
// from the stored text: the last part with no heading, other than the greeting,
// that signs off. The preview, the test send and the real send are all made from
// buildIssue's result, so they all end the way the issue does.
function issueCloser(markdown: string, greeting: string): string | undefined {
  return markdown
    .split(/\n---\n/)
    .map((part) => part.trim())
    .filter((part) =>
      part !== greeting &&
      !/^(?:#|>|!|\[|\||- |\*Tampa Pulse|\*Know someone)/.test(part) &&
      part.split("\n")[0].length > 20 &&
      /Marv|See you next/.test(part))
    .pop();
}

/**
 * An issue's stored text read the way the email is made from it: the parsed
 * sections plus the goodbye its writer wrote. buildIssue and the full-issue page
 * both go through this, so they end the way the email does.
 */
export function parseIssue(issueNumber: number, rawMarkdown: string): ParsedNewsletter & { closer?: string } {
  const markdown = rawMarkdown.replace(/\r\n/g, "\n");
  const parsed: Issue = parseNewsletterMarkdown(issueNumber, markdown);
  const closer = issueCloser(markdown, parsed.greeting);
  if (closer) parsed.closer = closer;
  return parsed;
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
  const parsed: Issue = parseIssue(row.issue_number, markdown);
  const subject = parsed.title;
  const previewHtml = renderPreview(parsed, siteUrl, { number: row.issue_number, issueDate: row.issue_date });
  const hash = await sha256Hex(
    JSON.stringify(["tp-nl-v1", row.issue_number, row.issue_date, markdown, subject, previewHtml])
  );
  return { parsed, subject, preheader: parsed.dateRange, previewHtml, hash };
}
