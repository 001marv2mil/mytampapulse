// One referral reward ladder everywhere, lowest value first. An old reward, or
// the old order, coming back on any of these surfaces fails here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { addSubscriber, mail, post, reset, SITE } from "./helpers.ts";
import { WRITER_ISSUE } from "../newsletter/helpers.ts";
import { POST as subscribe } from "../../site/app/api/subscribe/route.ts";
import { renderNewsletterHTML } from "../../site/lib/newsletter-email.ts";
import { parseNewsletterMarkdown } from "../../site/lib/newsletter-parser.ts";
import { REWARDS } from "../../site/lib/rewards.ts";

const DINNER = "dinner for 2 at Bern's Steak House";
const CARD = "a $250 Tampa Bay gift card";
const GLASSES = "Ray-Ban Meta smart glasses";

const LINES = `5 referrals: entry for ${DINNER} 10 referrals: entry for ${CARD} 25 referrals: entry for ${GLASSES}`;

// Rewards and promises from before the single ladder, and the owner's value
// estimates, which are not for publishing.
const GONE = [
  /voucher/i,
  /\$100\b/,
  /\biPad\b/,
  /shout-?out/i,
  /free (event )?seat/i,
  /AirPods|Busch Gardens|bar tab|concert tickets/i,
  /Hidden Spots/i,
  /Giveaway Active|New giveaway|days? left|Ends tonight|1 referral = 1 entry|get this instantly/i,
  /every signup you send earns|unlocked everything|unlock more|win more/i,
  /\$(125|210|379)\b/,
];

function nothingOld(text: string, where: string) {
  for (const old of GONE) assert.ok(!old.test(text), `${where} still has ${old}`);
}

/** What a reader sees: no tags, one space between words. */
const words = (html: string) =>
  html.replace(/<\/?strong>/g, "").replace(/<[^>]*>/g, " ").replace(/&apos;/g, "'").replace(/\s+/g, " ").trim();

Deno.test("the ladder: dinner at 5, gift card at 10, glasses at 25", () => {
  assert.deepEqual(REWARDS.map((r) => [r.count, r.prize, r.announced]), [
    [5, DINNER, undefined],
    [10, CARD, undefined],
    [25, GLASSES, "winner announced monthly"],
  ]);
});

// ── Emails, as the subscribe route sends them ───────────────────────────────

async function signup(body: Record<string, string>) {
  reset();
  await post(subscribe, { email: "new@example.com", ...body });
  return mail.to("new@example.com")[0];
}

/** The email a referrer gets for their referral number `before + 1`. */
async function toReferrer(before: number) {
  reset();
  const referrer = addSubscriber("referrer@example.com", { referral_count: before });
  await post(subscribe, { email: "new@example.com", ref: referrer.id });
  return mail.to("referrer@example.com")[0];
}

for (const [variant, body] of [["welcome", {}], ["event welcome", { source: "black-mask" }]] as const) {
  Deno.test(`${variant} email: the three entries in order`, async () => {
    const sent = await signup(body);
    assert.ok(words(sent.html).includes(`Share your link and get giveaway entries: ${LINES} Your link:`));
    nothingOld(sent.subject + sent.html, variant);
  });
}

Deno.test("already-on-the-list email: the same three entries", async () => {
  reset();
  addSubscriber("member@example.com");
  await post(subscribe, { email: "member@example.com", source: "black-mask" });
  const [sent] = mail.to("member@example.com");
  assert.ok(words(sent.html).includes(`Share your link and get giveaway entries: ${LINES}`));
  nothingOld(sent.subject + sent.html, "already listed");
});

// The note names only the entries still ahead, and calls each one an entry.
for (
  const [count, line] of [
    [1, `Keep sharing — at 5 referrals you get an entry for ${DINNER}. At 10, an entry for ${CARD}. At 25, an entry for ${GLASSES}.`],
    [4, `Keep sharing — at 5 referrals you get an entry for ${DINNER}. At 10, an entry for ${CARD}. At 25, an entry for ${GLASSES}.`],
    [6, `Keep sharing — at 10 referrals you get an entry for ${CARD}. At 25, an entry for ${GLASSES}.`],
    [11, `Keep sharing — at 25 referrals you get an entry for ${GLASSES}.`],
    [24, `Keep sharing — at 25 referrals you get an entry for ${GLASSES}.`],
    [26, "You've reached every giveaway milestone. Thank you for spreading the word."],
  ] as const
) {
  Deno.test(`referral note at ${count}: only what is still ahead`, async () => {
    const sent = await toReferrer(count - 1);
    const text = words(sent.html);
    assert.ok(text.includes(`${line} Your referral link:`), line);
    const named = [DINNER, CARD, GLASSES].filter((p) => text.includes(p));
    assert.deepEqual(named, REWARDS.filter((r) => r.count > count).map((r) => r.prize));
    assert.equal(text.includes("Keep sharing"), count < 25);
    nothingOld(sent.subject + sent.html, `referral note ${count}`);
  });
}

for (
  const [count, prize, tail, next] of [
    [5, DINNER, "", `Keep going. At 10 referrals you get an entry for ${CARD}.`],
    [10, CARD, "", `Keep going. At 25 referrals you get an entry for ${GLASSES}.`],
    [25, GLASSES, " — winner announced monthly", "That was the last milestone, and you made it."],
  ] as const
) {
  Deno.test(`milestone email at ${count}`, async () => {
    const sent = await toReferrer(count - 1);
    assert.equal(sent.subject, `🏆 You hit ${count} referrals. You've been entered for ${prize}`);
    const text = words(sent.html);
    for (
      const sentence of [
        `You hit ${count} referrals. You've been entered for ${prize}.`,
        `That's ${count} people who signed up because of you. Seriously, thank you.`,
        `As a reward, you're now entered for ${prize}${tail}. We'll reach out directly when winners are picked.`,
        `${next} Your referral link`,
      ]
    ) {
      assert.ok(text.includes(sentence), sentence);
    }
    // Only this milestone's prize and the next one are named.
    const named = [DINNER, CARD, GLASSES].filter((p) => text.includes(p));
    assert.deepEqual(named, [prize, ...REWARDS.filter((r) => r.count > count).slice(0, 1).map((r) => r.prize)]);
    assert.equal(text.includes("winner announced monthly"), count === 25);
    nothingOld(sent.subject + sent.html, `milestone ${count}`);
  });
}

// ── The weekly email's progress line ────────────────────────────────────────

for (
  const [count, line] of [
    [0, `You have 0 referrals. Get 5 more to be entered for ${DINNER}.`],
    [1, `You have 1 referral. Get 4 more to be entered for ${DINNER}.`],
    [4, `You have 4 referrals. Get 1 more to be entered for ${DINNER}.`],
    [5, `You have 5 referrals. Get 5 more to be entered for ${CARD}.`],
    [9, `You have 9 referrals. Get 1 more to be entered for ${CARD}.`],
    [10, `You have 10 referrals. Get 15 more to be entered for ${GLASSES}.`],
    [24, `You have 24 referrals. Get 1 more to be entered for ${GLASSES}.`],
    [25, "You have 25 referrals. You've reached every giveaway milestone. Thank you for spreading the word."],
    [30, "You have 30 referrals. You've reached every giveaway milestone. Thank you for spreading the word."],
  ] as const
) {
  Deno.test(`weekly email with ${count} referrals`, () => {
    const html = renderNewsletterHTML(
      parseNewsletterMarkdown(49, WRITER_ISSUE),
      SITE,
      `${SITE}/unsubscribe?token=t`,
      49,
      "t",
      "s",
      count,
    );
    const text = words(html);
    assert.ok(text.includes(`Know someone who should be reading this? ${line} Share your link`), line);
    // The whole email, not just the share box: an old tier could come back anywhere.
    nothingOld(html, "weekly email");
  });
}

// ── Pages: no React here, so these read the source ──────────────────────────

const read = (path: string) => readFileSync(new URL(`../../site/${path}`, import.meta.url), "utf-8");
const PRIZE_TYPED_IN = /Bern|gift card|Ray-?Ban/i;

for (const page of ["app/thank-you/page.tsx", "app/share/page.tsx", "components/ReferralSection.tsx"]) {
  Deno.test(`${page}: shows the shared ladder, as entries`, () => {
    const source = read(page);
    assert.match(source, /import \{ REWARDS \} from "@\/lib\/rewards";/);
    assert.match(source, /REWARDS\.map\(/);
    assert.match(source, /[Ee]ntry for \$\{reward\.prize\}/);
    assert.ok(!PRIZE_TYPED_IN.test(source), "a prize is typed into the page instead of read from lib/rewards");
    nothingOld(source, page);
  });
}

Deno.test("the email preview shows what the route sends, with no copy of its own", () => {
  const preview = read("app/email-preview/page.tsx");
  const route = read("app/api/subscribe/route.ts");
  for (const builder of ["welcomeEmail(", "referralNoteEmail(", "milestoneEmail("]) {
    assert.ok(preview.includes(builder), `preview: ${builder}`);
    assert.ok(route.includes(builder), `route: ${builder}`);
  }
  assert.ok(!/(subject|html):\s*["'`]/.test(preview), "the preview has words of its own");
  assert.ok(!PRIZE_TYPED_IN.test(preview + route));
  nothingOld(preview + route, "email preview and route");
});

// Catches an old reward turning up somewhere new, the static pages included
// (the home page is where referral links land). /hidden-gems keeps its title.
Deno.test("no old reward anywhere in the site's code or static pages", () => {
  const root = new URL("../../site/", import.meta.url);
  const files = (dir: string, wanted: RegExp): string[] =>
    readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}${encodeURIComponent(entry.name)}`;
      if (entry.isDirectory()) return files(`${path}/`, wanted);
      return wanted.test(entry.name) ? [path] : [];
    });
  const code = ["app/", "components/", "lib/"].flatMap((dir) => files(dir, /\.(ts|tsx)$/));
  const pages = files("public/", /\.html$/);
  assert.ok(code.length > 50, "the walk found too little code to mean anything");
  assert.ok(pages.includes("public/home/index.html"), "the walk missed the home page");
  const old = /restaurant voucher|iPad giveaway|win an iPad|\$100 (Tampa Bay )?gift card|shoutout in the Pulse|Pulse shout-?out|free (event )?seat|Giveaway Active|50 Best Hidden Spots/i;
  assert.deepEqual([...code, ...pages].filter((path) => old.test(read(path))), ["app/hidden-gems/page.tsx"]);
});
