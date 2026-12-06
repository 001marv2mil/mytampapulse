"use client";
import { useState } from "react";
import { REWARDS } from "@/lib/rewards";
import { milestoneEmail, referralNoteEmail, welcomeEmail } from "@/lib/signup-emails";

// The words come from the same functions the subscribe route sends with. Only
// the links and the referral count here are samples.
const siteUrl = "https://mytampapulse.com";
const referralLink = `${siteUrl}?ref=example-id`;
const unsubscribeUrl = `${siteUrl}/unsubscribe?token=example-token`;

const emails: Record<string, { subject: string; html: string }> = {
  welcome: welcomeEmail({
    siteUrl,
    referralLink,
    unsubscribeUrl,
    latestIssue: { latestIssueUrl: `${siteUrl}/newsletter`, archiveUrl: `${siteUrl}/newsletter` },
    isEventSignup: false,
    eventName: null,
  }),
  referral: referralNoteEmail({ siteUrl, count: 3, referralLink, unsubscribeUrl }),
  ...Object.fromEntries(
    REWARDS.map((reward) => [`milestone_${reward.count}`, milestoneEmail({ reward, referralLink, unsubscribeUrl })])
  ),
};

const labels: Record<string, string> = {
  welcome: "Welcome Email",
  referral: "Referral Reward (PDFs)",
  ...Object.fromEntries(REWARDS.map((reward) => [`milestone_${reward.count}`, `Milestone — ${reward.count} Referrals`])),
};

export default function EmailPreview() {
  const [active, setActive] = useState("welcome");

  return (
    <div style={{ fontFamily: "system-ui, sans-serif", minHeight: "100vh", background: "#f5f5f5" }}>
      <div style={{ background: "#1a1a1a", padding: "16px 24px", display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ color: "white", fontWeight: 700, marginRight: 8 }}>Email Preview</span>
        {Object.keys(emails).map((key) => (
          <button
            key={key}
            onClick={() => setActive(key)}
            style={{
              background: active === key ? "#FF5A36" : "#333",
              color: "white",
              border: "none",
              borderRadius: 6,
              padding: "6px 14px",
              fontSize: 13,
              cursor: "pointer",
              fontWeight: active === key ? 700 : 400,
            }}
          >
            {labels[key]}
          </button>
        ))}
      </div>

      <div style={{ maxWidth: 640, margin: "32px auto", background: "white", borderRadius: 12, overflow: "hidden", boxShadow: "0 2px 12px rgba(0,0,0,0.08)" }}>
        <div style={{ background: "#f9f9f9", borderBottom: "1px solid #eee", padding: "12px 20px" }}>
          <p style={{ margin: 0, fontSize: 13, color: "#666" }}>
            <strong style={{ color: "#1a1a1a" }}>Subject:</strong> {emails[active].subject}
          </p>
        </div>
        <div dangerouslySetInnerHTML={{ __html: emails[active].html }} />
      </div>
    </div>
  );
}
