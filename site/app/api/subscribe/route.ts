import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { createHash } from "crypto";
import { isValidEmail, rateLimit } from "@/lib/security";
import { getLatestPublishedNumber } from "@/lib/newsletter-store";
import { sendOncePer24h } from "@/lib/mail-once";
import { rewardAt } from "@/lib/rewards";
import { giftsBlock, milestoneEmail, referralNoteEmail, rewardLines, welcomeEmail } from "@/lib/signup-emails";
import {
  findSubscriber,
  isPlainEmail,
  normalizeEmail,
  resubscribeToken,
  type ExistingSubscriber,
} from "@/lib/subscribers";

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

// The only event names that may appear in an email. The browser sends `source`
// and anyone can post anything, so it picks from this list and is never quoted.
const EVENT_NAMES: Record<string, string> = {
  "black-mask": "Black Mask Social",
  "Black Mask Social": "Black Mask Social",
};

// Someone typed the address of a person who unsubscribed into a signup form. It
// may not have been them, so nothing changes until they press the button this
// leads to.
async function sendComebackEmail(subscriber: ExistingSubscriber, siteUrl: string) {
  const token = resubscribeToken(subscriber.id);
  if (!token) {
    console.error("Comeback email not sent: SUPABASE_SERVICE_ROLE_KEY is not set");
    return;
  }
  await sendOncePer24h(resend, "signup-comeback", {
    from: "Tampa Pulse <newsletter@mytampapulse.com>",
    to: subscriber.email.trim(),
    subject: "Confirm you want to come back to Tampa Pulse",
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
        <div style="text-align: center; margin-bottom: 32px;">
          <span style="font-size: 28px; font-weight: 900; color: #0B0A09;">tampa<span style="color: #FB6904;">pulse</span></span>
        </div>
        <h1 style="font-size: 24px; font-weight: 800; margin-bottom: 12px;">Want to come back?</h1>
        <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 24px;">
          This address was just entered on a Tampa Pulse signup form. You unsubscribed earlier, so nothing has changed and we won't send you the newsletter unless you confirm.
        </p>
        <p style="text-align: center; margin: 0 0 24px;">
          <a href="${siteUrl}/resubscribe?t=${token}" style="display: inline-block; background: #FB6904; color: #ffffff; font-weight: 800; font-size: 15px; padding: 14px 28px; border-radius: 10px; text-decoration: none;">Confirm I want to come back</a>
        </p>
        <p style="font-size: 13px; line-height: 1.6; color: #666;">
          The link works for 7 days. If this wasn't you, ignore this email and you stay unsubscribed.
        </p>
        <hr style="border: none; border-top: 1px solid #eee; margin: 32px 0 16px;" />
        <p style="font-size: 11px; color: #999; text-align: center;">Tampa Bay, FL</p>
      </div>
    `,
  });
}

// An active subscriber who signed up again from an event page.
async function sendAlreadyListedEmail(subscriber: ExistingSubscriber, eventName: string | null, siteUrl: string) {
  const referralLink = `${siteUrl}?ref=${subscriber.id}`;
  const unsubUrl = `${siteUrl}/unsubscribe?token=${subscriber.unsubscribe_token}`;

  await sendOncePer24h(resend, "signup-already-listed", {
    from: "Tampa Pulse <newsletter@mytampapulse.com>",
    to: subscriber.email.trim(),
    subject: `You're already in — we'll hit you when ${eventName ?? "the next event"} drops 🎭`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
        <div style="text-align: center; margin-bottom: 32px;">
          <span style="font-size: 28px; font-weight: 900; color: #0B0A09;">tampa<span style="color: #FB6904;">pulse</span></span>
        </div>
        <h1 style="font-size: 24px; font-weight: 800; margin-bottom: 12px;">You're already on the list. ✅</h1>
        <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 20px;">
          Good news — you're already a Tampa Pulse subscriber, so you're first in line.
          When <strong>${eventName ?? "the next event"}</strong> drops, you'll hear about it before anyone else.
          No action needed.
        </p>
        <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 28px;">
          In the meantime, our next newsletter is coming soon — that's where the real stuff lives.
        </p>
        ${giftsBlock(siteUrl)}
        <div style="border: 1px solid #eee; border-radius: 12px; padding: 20px; margin: 24px 0;">
          <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">🎁 Know someone who'd be into it?</p>
          <p style="font-size: 13px; color: #666; margin: 0 0 10px;">Share your link and get giveaway entries:</p>${rewardLines()}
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

export async function POST(req: NextRequest) {
  // Rate limit: 5 subscription attempts per 15 min per IP
  const limited = await rateLimit(req, "auth");
  if (limited) return limited;

  try {
    const { email, ref, source, event_id, fbp, fbc } = await req.json();

    // Validate email properly — not just truthy check
    if (!isValidEmail(email) || !isPlainEmail(email)) {
      return NextResponse.json({ error: "A valid email address is required" }, { status: 400 });
    }

    // Stored and looked up in lower case, so one mailbox is one record and the
    // database's one-row-per-address rule holds whatever capitals are typed.
    const address = normalizeEmail(email);
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://mytampapulse.com";
    const eventSource = typeof source === "string" ? source.trim() : "";
    const isEventSignup = eventSource !== "" && eventSource !== "join";
    const eventName = Object.hasOwn(EVENT_NAMES, eventSource) ? EVENT_NAMES[eventSource] : null;

    // Look first, ignoring capitals: older records hold addresses as typed.
    let found = await findSubscriber(supabase, address);
    let data: { id: string; unsubscribe_token: string } | null = null;
    if (!found.error && !found.subscriber) {
      const inserted = await supabase
        .from("subscribers")
        .insert({ email: address })
        .select("id, unsubscribe_token")
        .single();
      if (inserted.error?.code === "23505") {
        // Another request added this address a moment ago.
        found = await findSubscriber(supabase, address);
      } else if (inserted.error) {
        console.error("Supabase insert error:", inserted.error);
        return NextResponse.json({ error: "Failed to subscribe" }, { status: 500 });
      } else {
        data = inserted.data;
      }
    }
    if (found.error) {
      // Without the lookup we cannot tell whether they unsubscribed, so add nobody.
      console.error("Subscriber lookup failed:", found.error.message);
      return NextResponse.json({ error: "Failed to subscribe" }, { status: 500 });
    }

    // ── Already on file ──────────────────────────────────────────────────────
    // A form submission never changes an existing record:
    //   1. Unsubscribed → ask them by email to confirm; no referral credit
    //   2. Active + came from an event ad → tell them they're on the list
    //   3. Active + generic signup → silent success, no spam
    // The reply is the same each time, so the form does not say who unsubscribed.
    if (!data) {
      const existing = found.subscriber;
      if (existing?.status === "unsubscribed") {
        await sendComebackEmail(existing, siteUrl);
      } else if (existing?.status === "active" && isEventSignup) {
        await sendAlreadyListedEmail(existing, eventName, siteUrl);
      }
      return NextResponse.json({ success: true, ref: existing?.id ?? null });
    }

    // Track signup source — runs silently if column doesn't exist yet
    if (source) {
      void supabase.from("subscribers").update({ source }).eq("id", data.id);
    }

    // Fire Meta CAPI Lead event server-side (bypasses iOS/ad blocker tracking)
    const sourceUrl = req.headers.get("referer") || "https://mytampapulse.com";
    sendMetaCAPIEvent(address, sourceUrl, event_id, fbp, fbc);

    // If signed up via referral, credit the referrer
    if (ref && typeof ref === "string") {
      const { data: referrer } = await supabase
        .from("subscribers")
        .select("id, email, referral_count, unsubscribe_token")
        .eq("id", ref)
        .eq("status", "active")
        .single();

      if (referrer) {
        const newCount = (referrer.referral_count || 0) + 1;
        // Emails to the referrer carry the referrer's own links. The new
        // subscriber's id and token must never reach them.
        const referrerLink = `${siteUrl}?ref=${referrer.id}`;
        const referrerUnsubscribeUrl = `${siteUrl}/unsubscribe?token=${referrer.unsubscribe_token}`;

        // Increment referral count
        await supabase
          .from("subscribers")
          .update({ referral_count: newCount })
          .eq("id", referrer.id);

        // Log the referral
        await supabase.from("referrals").insert({
          referrer_id: referrer.id,
          referred_id: data.id,
          referred_email: address,
        });

        // Check if they hit a milestone
        const reward = rewardAt(newCount);

        // Anyone can set these off by signing up made-up addresses with a
        // person's id, so they are limited too: one note a day, and each
        // milestone once a day. Every referral above is still counted.
        if (reward) {
          // Milestone email entered for a prize
          await sendOncePer24h(resend, `referral-milestone-${newCount}`, {
            from: "Tampa Pulse <newsletter@mytampapulse.com>",
            to: referrer.email,
            ...milestoneEmail({ reward, referralLink: referrerLink, unsubscribeUrl: referrerUnsubscribeUrl }),
          });
        } else {
          await sendOncePer24h(resend, "referral-note", {
            from: "Tampa Pulse <newsletter@mytampapulse.com>",
            to: referrer.email,
            ...referralNoteEmail({ siteUrl, count: newCount, referralLink: referrerLink, unsubscribeUrl: referrerUnsubscribeUrl }),
          });
        }
      }
    }

    // The new subscriber's own links, declared after the referral emails so those cannot use them.
    const unsubscribeUrl = `${siteUrl}/unsubscribe?token=${data.unsubscribe_token}`;
    const referralLink = `${siteUrl}?ref=${data.id}`;
    // Reading links in the welcome email go through the unlock route, so a new
    // subscriber can read right away instead of meeting the subscribe wall.
    const unlockUrl = `${siteUrl}/api/auth/sub?token=${data.unsubscribe_token}&src=welcome&to=`;
    const latestIssue = await getLatestPublishedNumber();
    const latestIssueUrl = `${unlockUrl}${latestIssue ? `/newsletter/${latestIssue}` : "/newsletter"}`;
    const archiveUrl = `${unlockUrl}/newsletter`;

    // Welcome email — copy varies by signup source (isEventSignup + eventName defined above)
    // A new subscriber is the first to use this key, so always gets it. It stops
    // "+tag" spellings of one inbox from sending that inbox welcome after welcome.
    await sendOncePer24h(resend, "signup-welcome", {
      from: "Tampa Pulse <newsletter@mytampapulse.com>",
      to: address,
      ...welcomeEmail({
        siteUrl,
        referralLink,
        unsubscribeUrl,
        latestIssue: latestIssue ? { latestIssueUrl, archiveUrl } : null,
        isEventSignup,
        eventName,
      }),
    });

    return NextResponse.json({ success: true, ref: data.id });
  } catch (err) {
    console.error("Subscribe error:", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
