import Link from "next/link";
import { REWARDS } from "@/lib/rewards";

export const metadata = {
  title: "Your 3 Free Guides — Tampa Pulse",
  description: "Download your 3 free Tampa guides.",
};

const guides = [
  { href: "/events-guide.pdf", label: "Events Guide" },
  { href: "/neighborhoods.pdf", label: "Neighborhoods Guide" },
  { href: "/first-timer.pdf", label: "First-Timer's Checklist" },
];

export default function ThankYouPage() {
  return (
    <main className="min-h-screen flex flex-col items-center justify-center px-6 py-20"
      style={{ background: "linear-gradient(180deg, #FFFFFF 0%, #FFF3EA 100%)" }}>

      {/* Card */}
      <div className="bg-white rounded-3xl border border-orange-100 shadow-2xl shadow-orange-100/40 max-w-lg w-full p-10 text-center">

        <div className="text-5xl mb-5">🎉</div>

        <h1 className="text-3xl font-black text-gray-900 mb-3 leading-tight">
          You&apos;re in.<br />
          <span style={{ color: "#FB6904" }}>Your 3 free guides.</span>
        </h1>

        <p className="text-gray-500 text-base leading-relaxed mb-8">
          Download them right now. New subscribers also get all three by email.
        </p>

        {/* Free gifts */}
        {guides.map((guide) => (
          <a
            key={guide.href}
            href={guide.href}
            download
            className="block w-full text-center text-white font-black text-lg py-4 px-6 rounded-2xl mb-3 transition-all hover:scale-[1.02]"
            style={{ background: "#FB6904" }}
          >
            {guide.label} ↓
          </a>
        ))}

        <p className="text-gray-400 text-xs mt-1 mb-8">PDF · Free · No strings attached</p>

        {/* Divider */}
        <div className="border-t border-gray-100 pt-7 mb-6">
          <p className="text-gray-500 text-sm font-semibold mb-1">Your first issue is coming soon.</p>
          <p className="text-gray-400 text-sm">Locals&apos; picks, not tourist traps — a weekly guide, direct to your inbox.</p>
          <p className="text-gray-500 text-xs mt-3">Unsubscribed before? Check your email and press the button to come back.</p>
        </div>

        {/* Referral nudge */}
        <div className="bg-orange-50 rounded-xl p-5 text-left mb-6">
          <p className="text-sm font-bold text-gray-900 mb-1">🎁 Refer friends, get giveaway entries</p>
          <p className="text-xs text-gray-500 leading-relaxed">
            {REWARDS.map((reward) => (
              <span key={reward.count} className="block">
                {`${reward.count} referrals → entry for ${reward.prize}`}
              </span>
            ))}
          </p>
          <p className="text-xs text-gray-400 mt-2">Your unique referral link is in your welcome email.</p>
        </div>

        {/* Newsletter page */}
        <Link
          href="/newsletter"
          className="block w-full text-center bg-gray-900 text-white font-bold text-sm py-3 px-6 rounded-xl transition-all hover:scale-[1.02]"
        >
          Visit the Newsletter Page →
        </Link>
      </div>

      {/* Instagram */}
      <div className="mt-8 text-center">
        <a
          href="https://instagram.com/thetampapulse"
          target="_blank"
          rel="noopener noreferrer"
          className="text-gray-400 hover:text-gray-600 text-sm transition-colors"
        >
          Follow @thetampapulse for daily Tampa updates →
        </a>
      </div>
    </main>
  );
}
