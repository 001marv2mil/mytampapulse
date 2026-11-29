import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { createHash } from "crypto";
import { isValidEmail, rateLimit } from "@/lib/security";
import { getLatestIssueNumber } from "@/lib/newsletter-parser";

async function sendMetaCAPIEvent(
  email: string,
  sourceUrl: string,
  eventId?: string,
  fbp?: string,
  fbc?: string,
) {
  const token = process.env.META_CAPI_TOKEN;
  if (!token) return;

  const hashedEmail = createHash("sha256").update(email.toLowerCase().trim()).digest("hex");

  const userData: Record<string, string | string[]> = { em: [hashedEmail] };
  if (fbp) userData.fbp = fbp;
  if (fbc) userData.fbc = fbc;

  try {
    await fetch("https://graph.facebook.com/v21.0/1272183185072628/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        data: [{
          event_name: "Lead",
          event_time: Math.floor(Date.now() / 1000),
          action_source: "website",
          event_source_url: sourceUrl,
          event_id: eventId,
          user_data: userData,
        }],
        access_token: token,
      }),
    });
  } catch (err) {
    console.error("Meta CAPI error:", err);
  }
}

// Service role key required: RLS is enabled on subscribers/referrals,
// and this server-only route must bypass it.
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { persistSession: false } }
);

const resend = new Resend(process.env.RESEND_API_KEY);

const MILESTONES: Record<number, { prize: string; description: string }> = {
  5:  { prize: "a $250 Tampa Bay gift card",         description: "$250 to spend anywhere in Tampa Bay" },
  10: { prize: "Ray-Ban Meta smart glasses",          description: "you're entered to win Ray-Ban Meta smart glasses — winner announced monthly" },
  25: { prize: "dinner for 2 at Bern's Steak House", description: "dinner for two at Bern's Steak House — on us" },
};

// The three free guides every signup gets. Linked rather than attached:
// together the PDFs are about 10 MB.
const GIFTS = [
  { file: "events-guide.pdf",  title: "Tampa Events Guide",            blurb: "The events worth planning around, season by season." },
  { file: "neighborhoods.pdf", title: "Tampa Neighborhoods Guide",     blurb: "Ybor, SoHo, Hyde Park and more: where to actually go." },
  { file: "first-timer.pdf",   title: "Tampa First-Timer's Checklist", blurb: "Neighborhoods, food, outdoors, nightlife and culture to check off." },
];

function giftsBlock(siteUrl: string) {
  const cards = GIFTS.map((gift) => `
    <div style="background: #ffffff; border-radius: 12px; padding: 18px; margin: 0 0 12px;">
      <p style="font-size: 17px; font-weight: 800; color: #0B0A09; margin: 0 0 4px;">${gift.title}</p>
      <p style="font-size: 13px; line-height: 1.6; color: #555; margin: 0 0 12px;">${gift.blurb}</p>
      <a href="${siteUrl}/${gift.file}" style="display: inline-block; background: #FB6904; color: #ffffff; font-weight: 800; font-size: 14px; padding: 12px 24px; border-radius: 10px; text-decoration: none;">Download &rarr;</a>
    </div>`).join("");

  return `
    <div style="background: #FFF3EA; border-radius: 16px; padding: 20px; margin: 0 0 28px; text-align: center;">
      <p style="font-size: 13px; font-weight: 700; color: #B34700; text-transform: uppercase; letter-spacing: 0.05em; margin: 4px 0 16px;">Your 3 free gifts</p>${cards}
      <p style="font-size: 11px; color: #6E6660; margin: 4px 0 0;">PDF &middot; Free &middot; No strings</p>
    </div>
  `;
}

export async function POST(req: NextRequest) {
  // Rate limit: 5 subscription attempts per 15 min per IP
  const limited = await rateLimit(req, "auth");
  if (limited) return limited;

  try {
    const { email, ref, source, event_id, fbp, fbc } = await req.json();

    // Validate email properly — not just truthy check
    if (!isValidEmail(email)) {
      return NextResponse.json({ error: "A valid email address is required" }, { status: 400 });
    }

    // Derive these early so they're available in the duplicate handler too
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://mytampapulse.com";
    // `source` comes from the browser and ends up in emails we send, so keep only
    // what an event name needs. Without "<", "." or "/" it can't carry markup or
    // a link. More than 4 digits (not counting a year) could be a phone number.
    const cleaned = typeof source === "string"
      ? source
          .normalize("NFC")
          .replace(/[^A-Za-z0-9À-ÿ '’&,!:+()–-]/g, "")
          .replace(/ {2,}/g, " ")
          .trim()
          .slice(0, 60)
      : "";
    const digits = cleaned.replace(/\b20\d{2}\b/, "").replace(/\D/g, "").length;
    const safeSource = digits > 4 ? "" : cleaned;
    const isEventSignup = safeSource !== "" && safeSource !== "join";
    const eventDisplayName = safeSource === "black-mask" ? "Black Mask Social" : safeSource;

    // Insert subscriber
    const { data, error } = await supabase
      .from("subscribers")
      .insert({ email })
      .select("id, unsubscribe_token")
      .single();

    // ── Duplicate email handler ──────────────────────────────────────────────
    // The email is already in the system. We never double-insert, but we do
    // need to handle three cases intelligently:
    //   1. Previously unsubscribed → reactivate + send fresh welcome
    //   2. Active + came from an event ad → confirm they're on the list for that event
    //   3. Active + generic signup → silent success, no spam
    if (error && error.code === "23505") {
      const { data: existing } = await supabase
        .from("subscribers")
        .select("id, unsubscribe_token, status")
        .eq("email", email)
        .single();

      if (existing) {
        const referralLink = `${siteUrl}?ref=${existing.id}`;
        const unsubUrl = `${siteUrl}/unsubscribe?token=${existing.unsubscribe_token}`;

        if (existing.status === "unsubscribed") {
          // Reactivate — they want back in
          await supabase
            .from("subscribers")
            .update({ status: "active", source: source ?? existing.status })
            .eq("id", existing.id);

          // Send a "welcome back" version of the event or generic email
          // Resend reports failures in the result rather than throwing.
          const { error: welcomeBackError } = await resend.emails.send({
            from: "Tampa Pulse <newsletter@mytampapulse.com>",
            to: email,
            subject: isEventSignup
              ? `Welcome back — you're on the list for ${eventDisplayName} 🎭`
              : "Welcome back to Tampa Pulse. Your 3 free guides are inside 🎁",
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
                <div style="text-align: center; margin-bottom: 32px;">
                  <span style="font-size: 28px; font-weight: 900; color: #0B0A09;">tampa<span style="color: #FB6904;">pulse</span></span>
                </div>
                <h1 style="font-size: 24px; font-weight: 800; margin-bottom: 12px;">You're back. 👋</h1>
                <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 20px;">
                  ${isEventSignup
                    ? `Good to have you back. You're on the list for <strong>${eventDisplayName}</strong> — we'll hit you first when it drops.`
                    : `Good to have you back. You're back on Tampa Pulse — Tampa's best events, food, and moves, straight to your inbox. The next issue is coming soon.`
                  }
                </p>
                ${giftsBlock(siteUrl)}
                <div style="border: 1px solid #eee; border-radius: 12px; padding: 20px; margin: 24px 0;">
                  <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">🎁 Your referral link</p>
                  <p style="font-size: 13px; color: #666; margin: 0 0 10px;">Share this and earn rewards — restaurant vouchers, gift cards, iPad giveaway.</p>
                  <p style="font-size: 13px; font-weight: 600; color: #FB6904; margin: 0;"><a href="${referralLink}" style="color: #FB6904;">${referralLink}</a></p>
                </div>
                <hr style="border: none; border-top: 1px solid #eee; margin: 32px 0 16px;" />
                <p style="font-size: 11px; color: #999; text-align: center;">
                  <a href="${unsubUrl}" style="color: #999; text-decoration: underline;">Unsubscribe</a>
                  &nbsp;&middot;&nbsp; Tampa Bay, FL
                </p>
              </div>
            `,
          });
          if (welcomeBackError) console.error("Welcome back email failed:", welcomeBackError);

        } else if (isEventSignup) {
          // Active subscriber — already on the list, saw an event ad and signed up again.
          // Acknowledge the event, don't touch their record, don't send duplicate welcome.
          await resend.emails.send({
            from: "Tampa Pulse <newsletter@mytampapulse.com>",
            to: email,
            subject: `You're already in — we'll hit you when ${eventDisplayName} drops 🎭`,
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
                <div style="text-align: center; margin-bottom: 32px;">
                  <span style="font-size: 28px; font-weight: 900; color: #0B0A09;">tampa<span style="color: #FB6904;">pulse</span></span>
                </div>
                <h1 style="font-size: 24px; font-weight: 800; margin-bottom: 12px;">You're already on the list. ✅</h1>
                <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 20px;">
                  Good news — you're already a Tampa Pulse subscriber, so you're first in line.
                  When <strong>${eventDisplayName}</strong> drops, you'll hear about it before anyone else.
                  No action needed.
                </p>
                <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 28px;">
                  In the meantime, our next newsletter is coming soon — that's where the real stuff lives.
                </p>
                ${giftsBlock(siteUrl)}
                <div style="border: 1px solid #eee; border-radius: 12px; padding: 20px; margin: 24px 0;">
                  <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">🎁 Know someone who'd be into it?</p>
                  <p style="font-size: 13px; color: #666; margin: 0 0 10px;">Share your link — every signup you send earns you rewards.</p>
                  <p style="font-size: 13px; font-weight: 600; color: #FB6904; margin: 0;"><a href="${referralLink}" style="color: #FB6904;">${referralLink}</a></p>
                </div>
                <hr style="border: none; border-top: 1px solid #eee; margin: 32px 0 16px;" />
                <p style="font-size: 11px; color: #999; text-align: center;">
                  <a href="${unsubUrl}" style="color: #999; text-decoration: underline;">Unsubscribe</a>
                  &nbsp;&middot;&nbsp; Tampa Bay, FL
                </p>
              </div>
            `,
          });
        }
        // Active + generic signup → silent success, no email (they're already in, no need to remind them)
      }

      return NextResponse.json({ success: true, ref: existing?.id ?? null });
    }
    // ── End duplicate handler ────────────────────────────────────────────────

    if (error) {
      console.error("Supabase insert error:", error);
      return NextResponse.json({ error: "Failed to subscribe" }, { status: 500 });
    }

    // Track signup source — runs silently if column doesn't exist yet
    if (source) {
      void supabase.from("subscribers").update({ source }).eq("id", data.id);
    }

    // Fire Meta CAPI Lead event server-side (bypasses iOS/ad blocker tracking)
    const sourceUrl = req.headers.get("referer") || "https://mytampapulse.com";
    sendMetaCAPIEvent(email, sourceUrl, event_id, fbp, fbc);

    const unsubscribeUrl = `${siteUrl}/unsubscribe?token=${data.unsubscribe_token}`;
    const referralLink = `${siteUrl}?ref=${data.id}`;
    // Reading links in the welcome email go through the unlock route, so a new
    // subscriber can read right away instead of meeting the subscribe wall.
    const unlockUrl = `${siteUrl}/api/auth/sub?token=${data.unsubscribe_token}&src=welcome&to=`;
    const latestIssue = getLatestIssueNumber();
    const latestIssueUrl = `${unlockUrl}${latestIssue ? `/newsletter/${latestIssue}` : "/newsletter"}`;
    const archiveUrl = `${unlockUrl}/newsletter`;

    // If signed up via referral, credit the referrer
    if (ref && typeof ref === "string") {
      const { data: referrer } = await supabase
        .from("subscribers")
        .select("id, email, referral_count")
        .eq("id", ref)
        .eq("status", "active")
        .single();

      if (referrer) {
        const newCount = (referrer.referral_count || 0) + 1;

        // Increment referral count
        await supabase
          .from("subscribers")
          .update({ referral_count: newCount })
          .eq("id", referrer.id);

        // Log the referral
        await supabase.from("referrals").insert({
          referrer_id: referrer.id,
          referred_id: data.id,
          referred_email: email,
        });

        // Check if they hit a milestone
        const milestone = MILESTONES[newCount];

        if (milestone) {
          // Milestone email entered for a prize
          await resend.emails.send({
            from: "Tampa Pulse <newsletter@mytampapulse.com>",
            to: referrer.email,
            subject: `🏆 You hit ${newCount} referrals you've been entered for ${milestone.prize}`,
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
                <div style="text-align: center; margin-bottom: 32px;">
                  <span style="font-size: 28px; font-weight: 900;">tampa<span style="color: #FB6904;">pulse</span></span>
                </div>

                <div style="background: #FFF3EA; border-radius: 16px; padding: 32px; text-align: center; margin-bottom: 32px;">
                  <p style="font-size: 40px; margin: 0 0 8px;">🏆</p>
                  <h1 style="font-size: 22px; font-weight: 900; margin: 0 0 8px;">You hit ${newCount} referrals.</h1>
                  <p style="font-size: 16px; color: #FB6904; font-weight: 700; margin: 0;">You've been entered for ${milestone.prize}.</p>
                </div>

                <p style="font-size: 15px; line-height: 1.7; color: #444;">
                  That's ${newCount} people who signed up because of you. Seriously thank you.
                </p>

                <p style="font-size: 15px; line-height: 1.7; color: #444;">
                  As a reward, you're now entered for <strong>${milestone.description}</strong>. We'll reach out directly when winners are picked.
                </p>

                <p style="font-size: 15px; line-height: 1.7; color: #444;">
                  Keep going the next milestone unlocks an even bigger reward.
                </p>

                <div style="border: 1px solid #eee; border-radius: 12px; padding: 20px; margin: 28px 0;">
                  <p style="font-size: 13px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">Your referral link</p>
                  <p style="font-size: 13px; color: #FB6904; margin: 0;"><a href="${referralLink}" style="color: #FB6904;">${referralLink}</a></p>
                </div>

                <div style="background: #0B0A09; border-radius: 12px; padding: 20px; margin: 0 0 28px; text-align: center;">
                  <p style="font-size: 13px; font-weight: 700; color: #fff; margin: 0 0 6px;">Follow us on Instagram for daily updates</p>
                  <p style="font-size: 12px; color: #999; margin: 0 0 12px;">We post 3x/day the stuff that can't wait for the next issue.</p>
                  <a href="https://instagram.com/thetampapulse" style="display: inline-block; background: #FB6904; color: white; font-weight: 700; font-size: 13px; padding: 10px 22px; border-radius: 8px; text-decoration: none;">@thetampapulse</a>
                </div>

                <hr style="border: none; border-top: 1px solid #eee; margin: 32px 0 16px;" />
                <p style="font-size: 11px; color: #999; text-align: center;">
                  <a href="${unsubscribeUrl}" style="color: #999; text-decoration: underline;">Unsubscribe</a>
                  &nbsp;&middot;&nbsp; Tampa Bay, FL
                </p>
              </div>
            `,
          });
        } else {
          // Standard referral email. Still delivers the guides: welcome emails
          // sent before the guides became signup gifts promised them for a referral.
          await resend.emails.send({
            from: "Tampa Pulse <newsletter@mytampapulse.com>",
            to: referrer.email,
            subject: `Someone signed up with your link 🎉 Here's your Tampa bundle`,
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
                <div style="text-align: center; margin-bottom: 32px;">
                  <span style="font-size: 28px; font-weight: 900;">tampa<span style="color: #FB6904;">pulse</span></span>
                </div>

                <h1 style="font-size: 22px; font-weight: 800; margin-bottom: 12px;">You got a referral. 🙌</h1>

                <p style="font-size: 15px; line-height: 1.7; color: #444;">
                  Someone just signed up using your link. You now have <strong>${newCount} referral${newCount !== 1 ? "s" : ""}</strong>.
                </p>

                <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 24px;">
                  As a thank you, here are all three Tampa guides, in case you missed one or want to pass them on:
                </p>

                ${giftsBlock(siteUrl)}

                <p style="font-size: 14px; line-height: 1.7; color: #666;">
                  Keep sharing — at <strong>5 referrals</strong> you&apos;re entered for a $250 Tampa Bay gift card. At <strong>10</strong>, Ray-Ban Meta smart glasses. At <strong>25</strong>, dinner for 2 at Bern&apos;s Steak House.
                </p>

                <p style="font-size: 14px; color: #999; margin-top: 8px;">Your referral link: <a href="${referralLink}" style="color: #FB6904;">${referralLink}</a></p>

                <div style="background: #0B0A09; border-radius: 12px; padding: 20px; margin: 28px 0 0; text-align: center;">
                  <p style="font-size: 13px; font-weight: 700; color: #fff; margin: 0 0 6px;">Follow us on Instagram for daily updates</p>
                  <p style="font-size: 12px; color: #999; margin: 0 0 12px;">We post 3x/day the stuff that can't wait for the next issue.</p>
                  <a href="https://instagram.com/thetampapulse" style="display: inline-block; background: #FB6904; color: white; font-weight: 700; font-size: 13px; padding: 10px 22px; border-radius: 8px; text-decoration: none;">@thetampapulse</a>
                </div>

                <hr style="border: none; border-top: 1px solid #eee; margin: 32px 0 16px;" />
                <p style="font-size: 11px; color: #999; text-align: center;">
                  <a href="${unsubscribeUrl}" style="color: #999; text-decoration: underline;">Unsubscribe</a>
                  &nbsp;&middot;&nbsp; Tampa Bay, FL
                </p>
              </div>
            `,
          });
        }
      }
    }

    // Welcome email — copy varies by signup source (isEventSignup + eventDisplayName defined above)
    const { error: welcomeError } = await resend.emails.send({
      from: "Tampa Pulse <newsletter@mytampapulse.com>",
      to: email,
      subject: isEventSignup
        ? `You're on the list. Here are 3 free guides while you wait 🎭`
        : "Welcome to Tampa Pulse. Your 3 free guides are inside 🎁",
      html: isEventSignup ? `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
          <div style="text-align: center; margin-bottom: 32px;">
            <span style="font-size: 28px; font-weight: 900; color: #0B0A09;">tampa<span style="color: #FB6904;">pulse</span></span>
          </div>

          <h1 style="font-size: 24px; font-weight: 800; margin-bottom: 12px;">You're on the list. 🎭</h1>

          <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 20px;">
            The next ${eventDisplayName} is coming and you'll be the first to know when it drops. I'll hit your inbox with the date, location, and everything you need before it goes public.
          </p>

          <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 28px;">
            In the meantime, I put together three free guides for you. No reason to just sit and wait. Tampa's got moves every weekend and I made sure you won't miss any of them.
          </p>

          ${giftsBlock(siteUrl)}

          <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 8px;">
            I also send a weekly newsletter with Tampa's best spots, what's opening, and what's worth your time. You're already on it, and the next issue is coming soon.
          </p>

          ${latestIssue ? `<div style="background: #F7F8FA; border-radius: 12px; padding: 20px; margin: 16px 0; text-align: center;">
            <p style="font-size: 13px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">📬 Want to read past issues?</p>
            <p style="font-size: 13px; color: #666; margin: 0 0 12px;">Browse the full archive every issue we've ever sent, all in one place.</p>
            <a href="${archiveUrl}" style="display: inline-block; background: #0B0A09; color: white; font-weight: 700; font-size: 13px; padding: 10px 22px; border-radius: 8px; text-decoration: none;">
              Read the Archive →
            </a>
          </div>` : ""}

          <div style="border: 1px solid #eee; border-radius: 12px; padding: 20px; margin: 24px 0;">
            <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">🎁 Refer a friend, win more</p>
            <p style="font-size: 13px; color: #666; margin: 0 0 10px;">Share your link and get giveaway entries:</p>
            <p style="font-size: 13px; color: #444; margin: 0 0 3px;">5 referrals: $250 Tampa Bay gift card entry</p>
            <p style="font-size: 13px; color: #444; margin: 0 0 3px;">10 referrals: Ray-Ban Meta smart glasses giveaway</p>
            <p style="font-size: 13px; color: #444; margin: 0 0 14px;">25 referrals: Dinner for 2 at Bern's Steak House</p>
            <p style="font-size: 13px; font-weight: 600; color: #FB6904; margin: 0;">Your link: <a href="${referralLink}" style="color: #FB6904;">${referralLink}</a></p>
          </div>

          <div style="background: linear-gradient(135deg, #405DE6, #833AB4, #E1306C, #F77737); border-radius: 12px; padding: 3px; margin: 0 0 28px;">
            <div style="background: #ffffff; border-radius: 10px; padding: 20px; text-align: center;">
              <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">Daily Tampa drops between newsletters</p>
              <p style="font-size: 13px; color: #666; margin: 0 0 14px;">New openings, events, and local moves stuff that can't wait for the next issue.</p>
              <a href="https://instagram.com/thetampapulse" style="display: inline-block; background: #0B0A09; color: white; font-weight: 700; font-size: 13px; padding: 10px 22px; border-radius: 8px; text-decoration: none;">
                Follow @thetampapulse →
              </a>
            </div>
          </div>

          <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 0;">See you at the next one.</p>
          <p style="font-size: 15px; font-weight: 700; color: #0B0A09; margin-top: 4px;"> Marv</p>

          <hr style="border: none; border-top: 1px solid #eee; margin: 32px 0 16px;" />
          <p style="font-size: 11px; color: #999; text-align: center;">
            <a href="${unsubscribeUrl}" style="color: #999; text-decoration: underline;">Unsubscribe</a>
            &nbsp;&middot;&nbsp; Tampa Bay, FL
          </p>
        </div>
      ` : `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
          <div style="text-align: center; margin-bottom: 32px;">
            <span style="font-size: 28px; font-weight: 900; color: #0B0A09;">tampa<span style="color: #FB6904;">pulse</span></span>
          </div>

          <h1 style="font-size: 24px; font-weight: 800; margin-bottom: 12px;">Welcome to the Pulse. 🎉</h1>

          <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 24px;">
            You're in. My weekly newsletter brings Tampa's best events, food drops, hidden gems, and weekend plans direct to your inbox, free. The next issue is coming soon. To start you off, here are three guides on me.
          </p>

          ${giftsBlock(siteUrl)}

          ${latestIssue ? `<div style="background: #F7F8FA; border-radius: 12px; padding: 20px; margin: 0 0 24px; text-align: center;">
            <p style="font-size: 13px; font-weight: 700; color: #0B0A09; margin: 0 0 10px;">The next issue is coming soon. While you wait...</p>
            <a href="${latestIssueUrl}" style="display: inline-block; background: #0B0A09; color: white; font-weight: 700; font-size: 13px; padding: 10px 22px; border-radius: 8px; text-decoration: none;">
              Read the Latest Issue →
            </a>
          </div>` : ""}

          <div style="border: 1px solid #eee; border-radius: 12px; padding: 20px; margin: 0 0 24px;">
            <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">🎁 Refer a friend, win more</p>
            <p style="font-size: 13px; color: #666; margin: 0 0 10px;">Share your link and get giveaway entries:</p>
            <p style="font-size: 13px; color: #444; margin: 0 0 3px;">5 referrals: $250 Tampa Bay gift card entry</p>
            <p style="font-size: 13px; color: #444; margin: 0 0 3px;">10 referrals: Ray-Ban Meta smart glasses giveaway</p>
            <p style="font-size: 13px; color: #444; margin: 0 0 14px;">25 referrals: Dinner for 2 at Bern's Steak House</p>
            <p style="font-size: 13px; font-weight: 600; color: #FB6904; margin: 0;">Your link: <a href="${referralLink}" style="color: #FB6904;">${referralLink}</a></p>
          </div>

          <div style="background: linear-gradient(135deg, #405DE6, #833AB4, #E1306C, #F77737); border-radius: 12px; padding: 3px; margin: 0 0 28px;">
            <div style="background: #ffffff; border-radius: 10px; padding: 20px; text-align: center;">
              <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">Daily Tampa updates between newsletters</p>
              <p style="font-size: 13px; color: #666; margin: 0 0 14px;">New openings, events, and local news the stuff that can't wait for the next issue.</p>
              <a href="https://instagram.com/thetampapulse" style="display: inline-block; background: #0B0A09; color: white; font-weight: 700; font-size: 13px; padding: 10px 22px; border-radius: 8px; text-decoration: none;">
                Follow @thetampapulse →
              </a>
            </div>
          </div>

          <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 0;">See you soon.</p>
          <p style="font-size: 15px; font-weight: 700; color: #0B0A09; margin-top: 4px;"> Marv</p>

          <hr style="border: none; border-top: 1px solid #eee; margin: 32px 0 16px;" />
          <p style="font-size: 11px; color: #999; text-align: center;">
            <a href="${unsubscribeUrl}" style="color: #999; text-decoration: underline;">Unsubscribe</a>
            &nbsp;&middot;&nbsp; Tampa Bay, FL
          </p>
        </div>
      `,
    });
    if (welcomeError) console.error("Welcome email failed:", welcomeError);

    return NextResponse.json({ success: true, ref: data.id });
  } catch (err) {
    console.error("Subscribe error:", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
