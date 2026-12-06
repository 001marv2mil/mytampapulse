// Pure functions only: no file system, no database. The website stores each
// issue's markdown in Supabase and passes the text in here.
import { getMarvSignoff } from "./marv-signoffs";

export interface WeatherRow {
  day: string;
  emoji: string;
  hiLo: string;
  conditions: string;
}

export interface ParsedNewsletter {
  issueNumber: number;
  title: string;
  subtitle: string;
  dateRange: string;
  greeting: string;
  recap: string;
  proTip: string;
  weekAtAGlance: string[];
  weatherIntro: string;
  weatherTable: WeatherRow[];
  proTips: { text: string; bold: string }[];
  images: { src: string; alt: string }[];
  bannerImage?: { src: string; alt: string; href: string };
  // Curiosity-gap teaser shown at the very top ("In Today's Pulse"). Falls back
  // to the first few Week at a Glance items when an issue doesn't define one.
  inTodaysPulse: string[];
  // Hyper-local Tampa Bay data strip (water temp, red tide, tides, UV).
  onTheWater: string[];
  digest: string[];
  hiddenGems: string[];
  communityPickTitle: string;
  communityPickBody: string[];
  localBusiness: string[];
  civic: string[];
  upcomingFeatures: string[];
  eventRoundup: string[];
  signoff: string;
  footer: string;
  /** A practice copy: it can be previewed, tested and approved, but never emailed to subscribers. */
  isMock?: boolean;
}

/**
 * The header line that makes an issue a mock. Only a person writing the row into
 * the database adds it: the weekly writer never produces it and the draft route
 * refuses text that has it.
 */
export const MOCK_MARKER = "#### MOCK ISSUE";

/**
 * True when the issue's header carries the words "mock issue". The header is the
 * same section the parser reads the title and date from. The words are matched
 * loosely (any case, any spacing, any hash count, bold, a comment) so that a
 * mistyped marker still makes a mock instead of a real send. The real writer's
 * header is three fixed lines (title, subtitle, dates), so it never matches.
 */
export function isMockMarkdown(markdown: string): boolean {
  return splitBySections(markdown.replace(/\r\n/g, "\n"))
    .filter((section) => (section.split("\n")[0]?.trim() || "") === "# Tampa Pulse")
    .some((section) => section.split("\n").some((line) => /mock\s*issue/i.test(line)));
}

function splitBySections(content: string): string[] {
  // Split on --- (horizontal rules) that are on their own line
  // Handle both Unix (LF) and Windows (CRLF) line endings
  return content.split(/\r?\n---\r?\n/).map((s) => s.trim());
}

function parseWeatherTable(text: string): WeatherRow[] {
  const rows: WeatherRow[] = [];
  const lines = text.split("\n");
  for (const line of lines) {
    // Skip header rows and separator rows
    if (line.startsWith("|--") || line.includes("Day |") || line.includes("High/Low")) continue;
    if (!line.startsWith("|")) continue;

    const cells = line
      .split("|")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);

    if (cells.length >= 4) {
      rows.push({
        day: cells[0],
        emoji: cells[1],
        hiLo: cells[2],
        conditions: cells[3],
      });
    }
  }
  return rows;
}

function parseBulletList(text: string): string[] {
  const items: string[] = [];
  const lines = text.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("- ")) {
      items.push(trimmed.slice(2));
    }
  }
  return items;
}

function parseNumberedList(text: string): string[] {
  const items: string[] = [];
  const lines = text.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    const m = trimmed.match(/^\d+\.\s+(.+)/);
    if (m) {
      items.push(m[1]);
    }
  }
  return items;
}

function parseBlockquote(text: string): string {
  const lines = text.split("\n");
  return lines
    .map((l) => l.replace(/^>\s?/, ""))
    .join("\n")
    .trim();
}

function parseImage(text: string): { src: string; alt: string } | null {
  const m = text.match(/!\[([^\]]*)\]\(([^)]+)\)/);
  if (m) return { alt: m[1], src: m[2] };
  return null;
}

export function parseNewsletterMarkdown(issueNumber: number, raw: string): ParsedNewsletter {
  // Normalise first so Windows line endings (a hand edit in the database) parse
  // exactly like the writer's output.
  const sections = splitBySections(raw.replace(/\r\n/g, "\n"));

  const result: ParsedNewsletter = {
    issueNumber,
    title: "",
    subtitle: "",
    dateRange: "",
    greeting: "",
    recap: "",
    proTip: "",
    weekAtAGlance: [],
    weatherIntro: "",
    weatherTable: [],
    proTips: [],
    images: [],
    inTodaysPulse: [],
    onTheWater: [],
    digest: [],
    hiddenGems: [],
    communityPickTitle: "",
    communityPickBody: [],
    localBusiness: [],
    civic: [],
    upcomingFeatures: [],
    eventRoundup: [],
    signoff: "",
    footer: "",
  };
  if (isMockMarkdown(raw)) result.isMock = true;

  for (const section of sections) {
    const lines = section.split("\n");
    const firstLine = lines[0]?.trim() || "";

    // Header section: # Tampa Pulse / ## The Bay / ### date
    if (firstLine === "# Tampa Pulse") {
      for (const line of lines) {
        if (line.startsWith("## ")) result.subtitle = line.slice(3).trim();
        if (line.startsWith("### ") && !line.includes("Recap")) {
          result.dateRange = line.slice(4).trim();
        }
      }
      result.title = (result.isMock ? "[MOCK] " : "") + getIssueTitleFromData(issueNumber);
      continue;
    }

    // Linked banner image: [![alt](src)](href)
    if (firstLine.startsWith("[!")) {
      const m = firstLine.match(/^\[!\[([^\]]*)\]\(([^)]*)\)\]\(([^)]*)\)$/);
      if (m) {
        result.bannerImage = { alt: m[1], src: m[2], href: m[3] };
        continue;
      }
    }

    // Greeting paragraph (no heading, just text)
    if (
      !firstLine.startsWith("#") &&
      !firstLine.startsWith(">") &&
      !firstLine.startsWith("!") &&
      !firstLine.startsWith("[") &&
      !firstLine.startsWith("|") &&
      !firstLine.startsWith("-") &&
      !firstLine.startsWith("*Tampa Pulse") &&
      !firstLine.startsWith("*Know someone") &&
      firstLine.length > 50 &&
      !result.greeting
    ) {
      result.greeting = section;
      continue;
    }

    // Recap + Teaser
    if (firstLine.includes("Recap") && firstLine.startsWith("###")) {
      result.recap = lines.slice(1).join("\n").trim();
      continue;
    }

    // Pro Tip (blockquote section). MUST check that this is the SINGULAR
    // "Pro Tip" heading and not the plural "Marv's Pro Tips" otherwise
    // the bulleted Marv's Pro Tips section gets eaten by the blockquote
    // handler and result.proTips ends up empty (rendering nothing).
    if (
      firstLine.includes("Pro Tip") &&
      !firstLine.includes("Pro Tips") &&
      firstLine.startsWith("###")
    ) {
      const rest = lines.slice(1).join("\n").trim();
      result.proTip = parseBlockquote(rest).replace(/^\*|\*$/g, "").trim();
      continue;
    }

    // This Week at a Glance
    if (firstLine.includes("at a Glance") || firstLine.includes("At a Glance")) {
      result.weekAtAGlance = parseNumberedList(section);
      continue;
    }

    // Weather
    if (firstLine.includes("Weather Whisper")) {
      // Extract intro text (between heading and table)
      const tableStart = section.indexOf("|");
      if (tableStart > 0) {
        const introText = section.slice(section.indexOf("\n") + 1, tableStart).trim();
        result.weatherIntro = introText;
      }
      result.weatherTable = parseWeatherTable(section);
      continue;
    }

    // Marv's Pro Tips
    if (firstLine.includes("Pro Tips") && firstLine.startsWith("###")) {
      const items = parseBulletList(section);
      result.proTips = items.map((item) => {
        const boldMatch = item.match(/\*\*([^*]+)\*\*/);
        return {
          text: item.replace(/\*\*([^*]+)\*\*/g, "$1"),
          bold: boldMatch ? boldMatch[1] : "",
        };
      });
      continue;
    }

    // Images
    if (firstLine.startsWith("![")) {
      const img = parseImage(section);
      if (img) result.images.push(img);
      continue;
    }

    // In Today's Pulse — teaser list rendered above the greeting
    if (firstLine.includes("In Today's Pulse") || firstLine.includes("In Todays Pulse")) {
      result.inTodaysPulse = parseBulletList(section);
      continue;
    }

    // On the Water — hyper-local bay/Gulf data strip
    if (firstLine.includes("On the Water") && firstLine.startsWith("###")) {
      result.onTheWater = parseBulletList(section);
      continue;
    }

    // Digest
    if (firstLine.includes("Digest") && firstLine.startsWith("###") && !firstLine.includes("Civic") && !firstLine.includes("Community")) {
      result.digest = parseBulletList(section);
      continue;
    }

    // Hidden Gems
    if (firstLine.includes("Hidden Gem")) {
      result.hiddenGems = parseBulletList(section);
      continue;
    }

    // Community Pick
    if (firstLine.includes("Community Pick")) {
      const bodyLines: string[] = [];
      let title = "";

      for (const line of lines) {
        if (line.startsWith("### ")) {
          title = line.slice(4).trim();
        } else if (line.startsWith("**Community Pick:")) {
          title = line.replace(/\*\*/g, "").trim();
        } else if (line.trim().length > 0) {
          bodyLines.push(line);
        }
      }

      result.communityPickTitle = title
        .replace(/^[^\w]*Community Pick[:\s]*/, "")
        .replace(/^[^\w]*/, "")
        .trim();
      result.communityPickBody = [bodyLines.map((l) => l.replace(/^>\s?/, "")).join("\n").trim()];
      continue;
    }

    // Local Business / New in Town
    if (firstLine.includes("Local Business") || firstLine.includes("New in Town")) {
      result.localBusiness = parseBulletList(section);
      continue;
    }

    // Civic & Community
    if (firstLine.includes("Civic") && firstLine.startsWith("###")) {
      result.civic = parseBulletList(section);
      continue;
    }

    // Upcoming Themed Features
    if (firstLine.includes("Upcoming") && firstLine.includes("Feature")) {
      result.upcomingFeatures = parseBulletList(section);
      continue;
    }

    // Event Roundup
    if (firstLine.includes("Happenin") || firstLine.includes("Event Roundup")) {
      result.eventRoundup = parseBulletList(section);
      continue;
    }

    // Signoff (paragraph that starts with "Alright" or "That's the week" etc, near the end)
    if (
      !firstLine.startsWith("#") &&
      !firstLine.startsWith(">") &&
      !firstLine.startsWith("!") &&
      !firstLine.startsWith("*Tampa Pulse") &&
      !firstLine.startsWith("*Know someone") &&
      firstLine.length > 20 &&
      (section.includes("Marv") || section.includes("See you next")) &&
      result.greeting
    ) {
      result.signoff = section;
      continue;
    }

    // Footer
    if (firstLine.startsWith("*Tampa Pulse")) {
      result.footer = section;
      continue;
    }
  }

  // Always override with the unique Marv sign-off for this issue number
  result.signoff = getMarvSignoff(issueNumber);

  return result;
}

// ── Which banner and pictures may be shown ───────────────────────────

// Links and images may only point at an https address or a path on our own site.
// "//host" and "/\host" start with a slash too, but leave the site.
export function isSafeUrl(url: string): boolean {
  if (/[\u0000- \\]/.test(url)) return false;
  return /^https:\/\//i.test(url) || /^\/(?!\/)/.test(url);
}

/**
 * The email, the preview a founder approves and the issue page all go by this,
 * so the page never shows a banner or picture the preview left out. The three
 * picture places stay put: an unsafe one leaves its place empty.
 */
export function shownMedia(parsed: ParsedNewsletter) {
  const banner = parsed.bannerImage;
  return {
    banner: banner && isSafeUrl(banner.href) && isSafeUrl(banner.src) ? banner : undefined,
    images: [0, 1, 2].map((i) => {
      const image = parsed.images[i];
      return image && isSafeUrl(image.src) ? image : undefined;
    }),
  };
}

function getIssueTitleFromData(issueNumber: number): string {
  // Import from the data file to get the title
  // Since this is a server-side function, we read the data file
  // The old issues were removed; their headlines must not stick to a reused number.
  const titles: Record<number, string> = {};
  return titles[issueNumber] || `Issue #${issueNumber}`;
}

// ── Dynamic archive builder ──────────────────────────────────────────
// Builds the archive list from the published issues so new issues show up
// automatically without editing data.ts.

// Real Tampa Bay / Ybor City photos sourced from Unsplash Tampa searches
const TAMPA_IMAGES = [
  "https://images.unsplash.com/photo-1561063139-e183e66909c4?w=800&q=80",     // Tampa waterfront
  "https://images.unsplash.com/photo-1609964956781-519678450be5?w=800&q=80",  // Tampa Bay
  "https://images.unsplash.com/photo-1656119337375-13bfe30f8e76?w=800&q=80",  // Tampa scene
  "https://images.unsplash.com/photo-1564937183532-839087b287f2?w=800&q=80",  // Tampa Bay area
  "https://images.unsplash.com/photo-1573611586863-e4d9ef7fc2b5?w=800&q=80",  // Tampa Bay
  "https://images.unsplash.com/photo-1621866221044-3945266ebc39?w=800&q=80",  // Tampa waterfront
  "https://images.unsplash.com/photo-1613318222147-473196f4027a?w=800&q=80",  // Tampa Bay
  "https://images.unsplash.com/photo-1613318632229-425f908f0345?w=800&q=80",  // Tampa scene
  "https://images.unsplash.com/photo-1673405910908-b361417f200a?w=800&q=80",  // Tampa Bay area
  "https://images.unsplash.com/photo-1580785692949-7b5b7fd83d25?w=800&q=80",  // Tampa waterfront
  "https://images.unsplash.com/photo-1525360194704-1ae52d86a25d?w=800&q=80",  // Tampa Bay
  "https://images.unsplash.com/photo-1561063139-09996cdf3f49?w=800&q=80",     // Tampa scene
  "https://images.unsplash.com/photo-1671777249018-2ec7fde3c583?w=800&q=80",  // Tampa Bay
  "https://images.unsplash.com/photo-1645771845014-7077d5d0f058?w=800&q=80",  // Tampa area
  "https://images.unsplash.com/photo-1580617332602-5a5ed8bc480f?w=800&q=80",  // Tampa waterfront
  "https://images.unsplash.com/photo-1699734121009-2c18950988f7?w=800&q=80",  // Ybor City
  "https://images.unsplash.com/photo-1669639785851-27fcaeee3a3f?w=800&q=80",  // Ybor City street
  "https://images.unsplash.com/photo-1646082524984-c8d487b92d78?w=800&q=80",  // Ybor City
  "https://images.unsplash.com/photo-1646082524797-8ebbd7840a27?w=800&q=80",  // Ybor clock tower
  "https://images.unsplash.com/photo-1646082525096-cc9f25dc0a3b?w=800&q=80",  // Ybor City
  "https://images.unsplash.com/photo-1646082525085-f79271abdbe1?w=800&q=80",  // Ybor City building
  "https://images.unsplash.com/photo-1696377968227-6cd89ea0e40f?w=800&q=80",  // Ybor City trolley
  "https://images.unsplash.com/photo-1622215216302-2169bd5f4e5f?w=800&q=80",  // Ybor City night
];

export interface ArchiveIssue {
  id: string;
  number: number;
  date: string;
  title: string;
  image: string;
  eventCount: number;
}

/** One published issue, as stored on the website. */
export interface PublishedIssue {
  issue_number: number;
  issue_date: string;
  published_markdown: string;
}

function formatIssueDate(issueDate: string): string {
  const m = issueDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const month = months[parseInt(m[2], 10) - 1];
  const day = parseInt(m[3], 10);
  return `${month} ${day}, ${m[1]}`;
}

function countEvents(parsed: ParsedNewsletter): number {
  return parsed.eventRoundup.length || parsed.weekAtAGlance.length || 0;
}

function generateTitle(parsed: ParsedNewsletter): string {
  const issueNumber = parsed.issueNumber;
  // Use hardcoded title if available, otherwise extract from content
  const title = getIssueTitleFromData(issueNumber);
  if (title !== `Issue #${issueNumber}`) return title;

  // Fallback: use first event from "at a glance" as a hook
  if (parsed.weekAtAGlance.length > 0) {
    const first = parsed.weekAtAGlance[0];
    // Extract just the event name (before "at" venue)
    const eventName = first.split(" at ")[0].replace(/\*\*/g, "").trim();
    if (eventName.length > 10) {
      return `${eventName}. Here's what else Tampa's got this week`;
    }
  }
  return `Tampa Pulse Issue #${issueNumber}`;
}

export function buildArchiveIssues(rows: PublishedIssue[]): ArchiveIssue[] {
  const issues: ArchiveIssue[] = [];
  const seen = new Set<number>(); // deduplicate by issue number

  for (const row of rows) {
    const num = row.issue_number;
    if (seen.has(num)) continue; // skip duplicate issue numbers
    seen.add(num);

    const parsed = parseNewsletterMarkdown(num, row.published_markdown);
    issues.push({
      id: `i-${num}`,
      number: num,
      date: formatIssueDate(row.issue_date),
      title: generateTitle(parsed),
      image: TAMPA_IMAGES[(num - 1) % TAMPA_IMAGES.length],
      eventCount: countEvents(parsed),
    });
  }

  // Sort newest first
  issues.sort((a, b) => b.number - a.number);
  return issues;
}
