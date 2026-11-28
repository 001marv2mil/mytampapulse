import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { persistSession: false } }
);

// GET /api/auth/sub?token=xxx&to=/newsletter/5
// Validates subscriber token, sets a 30-day httpOnly cookie, and redirects.
// Used by newsletter email CTAs and magic links so any device the subscriber
// clicks from gets full archive access without a password.
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const token = url.searchParams.get("token");

  // Only ever redirect within this site. A leading "/" is not enough:
  // "//other.site" and "/\other.site" also start with one and leave the site.
  const to = url.searchParams.get("to") || "/newsletter";
  let redirectUrl = new URL("/newsletter", req.url);
  try {
    const target = new URL(to, req.url);
    if (to.startsWith("/") && target.origin === redirectUrl.origin && !target.pathname.startsWith("//")) {
      redirectUrl = target;
    }
  } catch {
    // Unreadable address: keep the newsletter page.
  }
  const redirectPath = redirectUrl.pathname + redirectUrl.search;

  if (!token) {
    return NextResponse.redirect(redirectUrl);
  }

  const { data } = await supabase
    .from("subscribers")
    .select("id")
    .eq("unsubscribe_token", token)
    .eq("status", "active")
    .maybeSingle();

  const response = NextResponse.redirect(redirectUrl);

  if (data) {
    // 30-day subscriber cookie — httpOnly so JS can't touch it
    response.cookies.set("sp_token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 60 * 60 * 24 * 30, // 30 days
      path: "/",
    });

    // First-party engagement log. Never let a logging failure break the
    // redirect — the subscriber's click-through always wins.
    // Welcome-email clicks are left out: they would count as clicks on an
    // issue that person was never sent.
    if (url.searchParams.get("src") !== "welcome") {
      try {
        const issueMatch = redirectPath.match(/^\/newsletter\/(\d+)/);
        const { error: clickErr } = await supabase.from("newsletter_clicks").insert({
          subscriber_id: data.id,
          issue_number: issueMatch ? parseInt(issueMatch[1], 10) : null,
          path: redirectPath,
        });
        if (clickErr) console.error("newsletter_clicks insert failed:", clickErr);
      } catch (err) {
        console.error("newsletter_clicks insert failed:", err);
      }
    }
  }

  return response;
}
