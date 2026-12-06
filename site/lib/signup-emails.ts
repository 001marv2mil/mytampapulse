// The words of the signup and referral emails. The subscribe route sends them and
// /email-preview shows them, so the preview cannot differ from what goes out.
// Pure text in, text out: the preview page runs this in the browser.
import { nextReward, REWARDS, type Reward } from "./rewards";

type Email = { subject: string; html: string };

// The three free guides every signup gets. Linked rather than attached:
// together the PDFs are about 10 MB.
const GIFTS = [
  { file: "events-guide.pdf",  title: "Tampa Events Guide",            blurb: "The events worth planning around, season by season." },
  { file: "neighborhoods.pdf", title: "Tampa Neighborhoods Guide",     blurb: "Ybor, SoHo, Hyde Park and more: where to actually go." },
  { file: "first-timer.pdf",   title: "Tampa First-Timer's Checklist", blurb: "Neighborhoods, food, outdoors, nightlife and culture to check off." },
];

export function giftsBlock(siteUrl: string) {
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

/** The ladder, one line per reward, for the boxes that carry a referral link. */
export function rewardLines() {
  return REWARDS.map((reward, i) => `
    <p style="font-size: 13px; color: #444; margin: 0 0 ${i === REWARDS.length - 1 ? 14 : 3}px;">${reward.count} referrals: entry for ${reward.prize}</p>`).join("");
}

// "Keep sharing — at 10 referrals you get an entry for Y. At 25, an entry for Z."
// Only the entries still ahead, and each one is called an entry so that none
// reads as a sure prize.
function keepSharing(count: number) {
  const ahead = REWARDS.filter((reward) => reward.count > count);
  if (ahead.length === 0) return "You've reached every giveaway milestone. Thank you for spreading the word.";
  return "Keep sharing — " + ahead.map((reward, i) =>
    i === 0
      ? `at <strong>${reward.count} referrals</strong> you get an entry for ${reward.prize}.`
      : `At <strong>${reward.count}</strong>, an entry for ${reward.prize}.`
  ).join(" ");
}

export function welcomeEmail(options: {
  siteUrl: string;
  referralLink: string;
  unsubscribeUrl: string;
  /** Left out when no issue is online yet. */
  latestIssue: { latestIssueUrl: string; archiveUrl: string } | null;
  isEventSignup: boolean;
  eventName: string | null;
}): Email {
  const { siteUrl, referralLink, unsubscribeUrl, latestIssue, isEventSignup, eventName } = options;
  return {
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
            The next ${eventName ?? "event"} is coming and you'll be the first to know when it drops. I'll hit your inbox with the date, location, and everything you need before it goes public.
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
            <a href="${latestIssue.archiveUrl}" style="display: inline-block; background: #0B0A09; color: white; font-weight: 700; font-size: 13px; padding: 10px 22px; border-radius: 8px; text-decoration: none;">
              Read the Archive →
            </a>
          </div>` : ""}

          <div style="border: 1px solid #eee; border-radius: 12px; padding: 20px; margin: 24px 0;">
            <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">🎁 Refer your friends</p>
            <p style="font-size: 13px; color: #666; margin: 0 0 10px;">Share your link and get giveaway entries:</p>${rewardLines()}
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
            <a href="${latestIssue.latestIssueUrl}" style="display: inline-block; background: #0B0A09; color: white; font-weight: 700; font-size: 13px; padding: 10px 22px; border-radius: 8px; text-decoration: none;">
              Read the Latest Issue →
            </a>
          </div>` : ""}

          <div style="border: 1px solid #eee; border-radius: 12px; padding: 20px; margin: 0 0 24px;">
            <p style="font-size: 14px; font-weight: 700; color: #0B0A09; margin: 0 0 6px;">🎁 Refer your friends</p>
            <p style="font-size: 13px; color: #666; margin: 0 0 10px;">Share your link and get giveaway entries:</p>${rewardLines()}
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
  };
}

// Sent when a referral lands on a number that earns an entry.
export function milestoneEmail(options: { reward: Reward; referralLink: string; unsubscribeUrl: string }): Email {
  const { reward, referralLink, unsubscribeUrl } = options;
  const next = nextReward(reward.count);
  return {
    subject: `🏆 You hit ${reward.count} referrals. You've been entered for ${reward.prize}`,
    html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
                <div style="text-align: center; margin-bottom: 32px;">
                  <span style="font-size: 28px; font-weight: 900;">tampa<span style="color: #FB6904;">pulse</span></span>
                </div>

                <div style="background: #FFF3EA; border-radius: 16px; padding: 32px; text-align: center; margin-bottom: 32px;">
                  <p style="font-size: 40px; margin: 0 0 8px;">🏆</p>
                  <h1 style="font-size: 22px; font-weight: 900; margin: 0 0 8px;">You hit ${reward.count} referrals.</h1>
                  <p style="font-size: 16px; color: #FB6904; font-weight: 700; margin: 0;">You've been entered for ${reward.prize}.</p>
                </div>

                <p style="font-size: 15px; line-height: 1.7; color: #444;">
                  That's ${reward.count} people who signed up because of you. Seriously, thank you.
                </p>

                <p style="font-size: 15px; line-height: 1.7; color: #444;">
                  As a reward, you're now entered for <strong>${reward.prize}</strong>${reward.announced ? ` — ${reward.announced}` : ""}. We'll reach out directly when winners are picked.
                </p>

                <p style="font-size: 15px; line-height: 1.7; color: #444;">
                  ${next ? `Keep going. At ${next.count} referrals you get an entry for ${next.prize}.` : "That was the last milestone, and you made it."}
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
  };
}

// Sent for the other referrals. Still delivers the guides: welcome emails sent
// before the guides became signup gifts promised them for a referral.
export function referralNoteEmail(options: {
  siteUrl: string;
  count: number;
  referralLink: string;
  unsubscribeUrl: string;
}): Email {
  const { siteUrl, count, referralLink, unsubscribeUrl } = options;
  return {
    subject: `Someone signed up with your link 🎉 Here's your Tampa bundle`,
    html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #0B0A09;">
                <div style="text-align: center; margin-bottom: 32px;">
                  <span style="font-size: 28px; font-weight: 900;">tampa<span style="color: #FB6904;">pulse</span></span>
                </div>

                <h1 style="font-size: 22px; font-weight: 800; margin-bottom: 12px;">You got a referral. 🙌</h1>

                <p style="font-size: 15px; line-height: 1.7; color: #444;">
                  Someone just signed up using your link. You now have <strong>${count} referral${count !== 1 ? "s" : ""}</strong>.
                </p>

                <p style="font-size: 15px; line-height: 1.7; color: #444; margin-bottom: 24px;">
                  As a thank you, here are all three Tampa guides, in case you missed one or want to pass them on:
                </p>

                ${giftsBlock(siteUrl)}

                <p style="font-size: 14px; line-height: 1.7; color: #666;">
                  ${keepSharing(count)}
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
  };
}
