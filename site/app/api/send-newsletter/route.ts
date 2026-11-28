import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { parseNewsletter, getLatestIssueNumber } from "@/lib/newsletter-parser";
import { getMarvSignoff } from "@/lib/marv-signoffs";
import { isValidEmail } from "@/lib/security";

// Server-side route — must use the service role key so RLS doesn't block
// reads of the subscribers and newsletter_sends tables. Falls back to the
// anon key in dev if service role isn't configured.
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { persistSession: false } }
);

const resend = new Resend(process.env.RESEND_API_KEY);

// Resend rejects anything over 10 requests a second, counted across the whole
// account. Pacing a full send takes a while, so allow the function 5 minutes.
export const maxDuration = 300;
const SEND_GAP_MS = 150;
const SEND_ATTEMPTS = 4;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Referral reward tiers. Kept intentionally zero-cost to honor: a shoutout and
// priority on our own events. Edit here to change the ladder.
const REFERRAL_TIERS: { count: number; reward: string }[] = [
  { count: 3, reward: "a shoutout in the Pulse" },
  { count: 5, reward: "a priority seat at Tampa Pulse Dinner Club" },
  { count: 10, reward: "a free seat at our next Tampa Pulse event" },
];

function renderNewsletterHTML(
  parsed: ReturnType<typeof parseNewsletter>,
  unsubscribeUrl: string,
  issueNumber: number,
  accessToken: string,
  subscriberId?: string,
  referralCount: number = 0
): string {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://mytampapulse.com";
  // Route through /api/auth/sub so clicking the link sets the 30-day cookie on
  // whatever device they open the email on — phone, iPad, laptop, anywhere.
  const fullIssueUrl = `${siteUrl}/api/auth/sub?token=${accessToken}&to=/newsletter/${issueNumber}`;

  // Convert markdown inline emphasis to HTML so the email doesn't render
  // literal `**` and `*` characters from the source markdown.
  const renderInline = (text: string) =>
    (text || "")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");

  const renderBullets = (items: string[]) =>
    items.map((item) => `<li>${renderInline(item)}</li>`).join("");

  // Teaser: use the issue's own "In Today's Pulse" if it defines one, otherwise
  // derive one from the first three Week at a Glance items so every issue has it.
  const teaser =
    parsed?.inTodaysPulse && parsed.inTodaysPulse.length > 0
      ? parsed.inTodaysPulse
      : (parsed?.weekAtAGlance || []).slice(0, 3);

  // Referral: personalized link + progress toward the next reward tier.
  const referralUrl = subscriberId ? `${siteUrl}?ref=${subscriberId}` : siteUrl;
  const nextTier = REFERRAL_TIERS.find((t) => referralCount < t.count);
  const referralProgress = nextTier
    ? `You have <strong>${referralCount}</strong> referral${referralCount === 1 ? "" : "s"} — only <strong>${nextTier.count - referralCount}</strong> away from ${nextTier.reward}.`
    : `You have <strong>${referralCount}</strong> referrals. You've unlocked everything — you're a legend.`;

  // 70% PREVIEW — show greeting, week at a glance, digest, and pro tips
  // Then CTA to read full issue on site (hidden gems, community pick, event roundup, etc.)
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${parsed?.title || "Tampa Pulse"}</title>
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
  <div class="container">
    <div class="header">
      <h1>Tampa Pulse</h1>
      <div class="header-sub">Issue #${parsed?.issueNumber} · ${parsed?.dateRange || new Date().toLocaleDateString()}</div>
    </div>

    ${
      parsed?.bannerImage
        ? `
    <div style="padding: 0 24px 8px;">
      <a href="${parsed.bannerImage.href}" style="display: block;">
        <img src="${parsed.bannerImage.src.startsWith("/") ? siteUrl + parsed.bannerImage.src : parsed.bannerImage.src}" alt="${parsed.bannerImage.alt}" style="width: 100%; border-radius: 12px; display: block;" />
      </a>
      <p style="text-align: center; margin: 14px 0 0;">
        <a href="${parsed.bannerImage.href}" style="display: inline-block; background: #FF5A36; color: white; font-weight: 700; font-size: 14px; padding: 12px 28px; border-radius: 8px; text-decoration: none;">🎟️ Get Your Tickets →</a>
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
      parsed?.bannerImage
        ? `
    <div style="padding: 0 24px 24px; text-align: center;">
      <a href="${parsed.bannerImage.href}" style="display: inline-block; background: #FF5A36; color: white; font-weight: 700; font-size: 14px; padding: 12px 28px; border-radius: 8px; text-decoration: none;">🎟️ Get Your Tickets →</a>
    </div>
    `
        : ""
    }

    <div style="border: 1px solid #e9dfd7; border-radius: 12px; padding: 18px 22px; margin: 0 24px 24px;">
      <p style="font-size: 11px; font-weight: 800; letter-spacing: 0.18em; text-transform: uppercase; color: #FF5A36; margin: 0 0 10px;">Keep These Handy</p>
      <p style="font-size: 13.5px; line-height: 2; margin: 0; color: #454b54;">
        🍽️ <a href="${siteUrl}/dinner-club" style="color: #FF5A36; text-decoration: none;">Tampa Pulse Dinner Club</a><br />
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

// Vercel Cron Jobs invoke the configured path with a GET request, not POST.
// Without this, the cron in vercel.json 405s silently and no email ever sends.
export async function GET(req: NextRequest) {
  return POST(req);
}

export async function POST(req: NextRequest) {
  // Verify this is a cron request (from Vercel or manual trigger with auth)
  const authHeader = req.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 }
    );
  }

  try {
    // Get issue number from query or use latest
    const url = new URL(req.url);
    const issueParam = url.searchParams.get("issue");
    const debug = url.searchParams.get("debug") === "1";
    const previewHtml = url.searchParams.get("preview_html") === "1";
    const testEmail = url.searchParams.get("test_email");
    const issueNumber = issueParam ? parseInt(issueParam) : getLatestIssueNumber();

    if (debug) {
      // Diagnostic mode — never sends. Reports what the function actually
      // sees on disk so we can verify deploy state without emailing anyone.
      const fs = await import("fs");
      const path = await import("path");
      const cwd = process.cwd();
      const dirs = [
        path.join(cwd, "content", "newsletters"),
        path.join(cwd, "site", "content", "newsletters"),
      ];
      const inspect = dirs.map((d) => ({
        path: d,
        exists: fs.existsSync(d),
        files: fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith(".md")) : [],
      }));
      return NextResponse.json({
        debug: true,
        cwd,
        latestIssue: getLatestIssueNumber(),
        requestedIssue: issueNumber,
        candidateDirs: inspect,
        envHas: {
          SUPABASE_SERVICE_ROLE_KEY: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
          NEXT_PUBLIC_SUPABASE_ANON_KEY: !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
          NEXT_PUBLIC_SUPABASE_URL: !!process.env.NEXT_PUBLIC_SUPABASE_URL,
          RESEND_API_KEY: !!process.env.RESEND_API_KEY,
          CRON_SECRET: !!process.env.CRON_SECRET,
        },
      });
    }

    if (!issueNumber) {
      return NextResponse.json(
        { error: "No newsletter issues found" },
        { status: 404 }
      );
    }

    // Parse the newsletter
    const parsed = parseNewsletter(issueNumber);
    if (!parsed) {
      return NextResponse.json(
        { error: `Issue #${issueNumber} not found` },
        { status: 404 }
      );
    }

    // Preview mode: return the rendered email HTML with sample referral data.
    // NEVER sends and NEVER touches newsletter_sends. Auth-gated (same as debug)
    // so it isn't a public endpoint. Used to review the email before a send.
    if (previewHtml) {
      const base = process.env.NEXT_PUBLIC_SITE_URL || "https://mytampapulse.com";
      const html = renderNewsletterHTML(parsed, `${base}/unsubscribe?token=preview`, issueNumber, "preview-token", "sample-subscriber-id", 2);
      return new NextResponse(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }

    // Test mode: send the rendered issue to ONE address only. Does NOT touch
    // newsletter_sends, so the subsequent real send still hits everyone.
    // Validate the test_email — must be a real email format to prevent abuse.
    if (testEmail && !isValidEmail(testEmail)) {
      return NextResponse.json({ error: "Invalid test_email address" }, { status: 400 });
    }

    if (testEmail) {
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://mytampapulse.com";
      const fakeToken = "test-preview-token";
      const unsubscribeUrl = `${siteUrl}/unsubscribe?token=${fakeToken}`;
      const html = renderNewsletterHTML(parsed, unsubscribeUrl, issueNumber, fakeToken);
      try {
        const result = await resend.emails.send({
          from: "Tampa Pulse <newsletter@mytampapulse.com>",
          to: testEmail,
          subject: `[TEST] ${parsed.title}`,
          html,
        });
        if (result.error) throw new Error(result.error.message);
        return NextResponse.json({
          success: true,
          testMode: true,
          sentTo: testEmail,
          issueNumber,
          resendId: result.data?.id,
          recorded: false,
        });
      } catch (err) {
        console.error(`Test send to ${testEmail} failed:`, err);
        return NextResponse.json(
          { error: `Test send failed: ${String(err)}` },
          { status: 500 }
        );
      }
    }

    // Get the set of subscriber_ids that already received this issue.
    // The previous version inlined a raw `(SELECT ...)` subquery via .not("id", "in", ...)
    // — Supabase JS doesn't support that syntax and silently 500'd, which is
    // why no Thursday cron has actually emailed anyone in weeks. Splitting
    // into two explicit queries fixes it.
    const { data: prevSends, error: sendsError } = await supabase
      .from("newsletter_sends")
      .select("subscriber_id")
      .eq("issue_number", issueNumber);

    if (sendsError) {
      console.error("Fetch newsletter_sends error:", sendsError);
      return NextResponse.json(
        { error: "Failed to fetch send history" },
        { status: 500 }
      );
    }

    const alreadySent = new Set((prevSends ?? []).map((r) => r.subscriber_id));

    const { data: allActive, error: fetchError } = await supabase
      .from("subscribers")
      .select("id, email, unsubscribe_token, referral_count")
      .eq("status", "active");

    if (fetchError) {
      console.error("Fetch subscribers error:", fetchError);
      return NextResponse.json(
        { error: "Failed to fetch subscribers" },
        { status: 500 }
      );
    }

    const subscribers = (allActive ?? []).filter((s) => !alreadySent.has(s.id));

    if (!subscribers || subscribers.length === 0) {
      return NextResponse.json({
        success: true,
        sent: 0,
        message: "No new subscribers to send to",
      });
    }

    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://mytampapulse.com";
    let sentCount = 0;
    const errors: string[] = [];

    // Send to each subscriber
    for (const subscriber of subscribers) {
      try {
        const unsubscribeUrl = `${siteUrl}/unsubscribe?token=${subscriber.unsubscribe_token}`;
        const html = renderNewsletterHTML(parsed, unsubscribeUrl, issueNumber, subscriber.unsubscribe_token, subscriber.id, subscriber.referral_count ?? 0);

        const message = {
          from: "Tampa Pulse <newsletter@mytampapulse.com>",
          to: subscriber.email,
          subject: parsed.title,
          html,
        };

        // Resend reports a rejected send in the result instead of throwing.
        let result = await resend.emails.send(message);
        for (let attempt = 1; attempt < SEND_ATTEMPTS && result.error?.name === "rate_limit_exceeded"; attempt++) {
          await sleep(1000 * attempt);
          result = await resend.emails.send(message);
        }

        if (result.error) {
          // Not recorded, so a later run sends this subscriber the issue again.
          console.error(`Error sending to ${subscriber.email}:`, result.error);
          errors.push(result.error.name);
        } else {
          // Record the send
          const { error: recordError } = await supabase.from("newsletter_sends").insert({
            issue_number: issueNumber,
            subscriber_id: subscriber.id,
            email_address: subscriber.email,
          });
          if (recordError) console.error(`Sent to ${subscriber.email} but could not record it:`, recordError);

          sentCount++;
        }
      } catch (err) {
        console.error(`Error sending to ${subscriber.email}:`, err);
        errors.push("exception");
      }

      await sleep(SEND_GAP_MS);
    }

    return NextResponse.json({
      success: true,
      issueNumber,
      sent: sentCount,
      total: subscribers.length,
      // The backup GitHub Action prints this reply into a public log, so it says
      // how many failed and why, never who. Addresses are in the server log.
      failed: errors.length,
      errors: errors.length > 0 ? Array.from(new Set(errors)) : undefined,
    });
  } catch (err) {
    console.error("Send newsletter error:", err);
    return NextResponse.json(
      { error: "Internal error" },
      { status: 500 }
    );
  }
}
