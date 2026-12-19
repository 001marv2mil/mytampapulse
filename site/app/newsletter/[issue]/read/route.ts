import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { handleRead, subscriberFromRow, type HandleDeps, type HandleResult } from "@/lib/newsletter-read";
import { getIssueRow, getPublishedIssues } from "@/lib/newsletter-store";

// The page behind the "Read the Full Issue" button: the whole issue in the email's
// bold layout, in the browser. All the rules (who may read what, the headers on
// every answer, what happens when something goes wrong) are in
// lib/newsletter-read.ts and are tested there; this only connects them to the
// request, the clock and the database.
//   /newsletter/<n>/read            a subscriber's cookie (set by /api/auth/sub) opens a published issue
//   /newsletter/<n>/read?pv=<token> a private preview link from a test email opens the draft
// A preview link that does not work gets a small "expired" page. Anyone else is sent
// to /newsletter/<n>, which has the subscribe gate.

export const dynamic = "force-dynamic";

// Made when first used, so a build without the server keys does not fail on it.
function supabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false } }
  );
}

async function findSubscriber(token: string) {
  const { data, error } = await supabase()
    .from("subscribers")
    .select("id, referral_count")
    .eq("unsubscribe_token", token)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw new Error(`Database error while reading a subscriber: ${error.code ?? ""}`);
  return subscriberFromRow(data);
}

// The library's plain answer as a Next response. A redirect is built from this
// request's own address, so it can only stay on this site. The library already put
// its private headers (no cache, no index, no Referer, its own policy) on both kinds.
function toResponse(req: NextRequest, result: HandleResult) {
  if (result.status === 307) {
    const response = NextResponse.redirect(new URL(result.location, req.url));
    for (const [name, value] of Object.entries(result.headers)) response.headers.set(name, value);
    return response;
  }
  return new Response(result.body, { status: result.status, headers: result.headers });
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ issue: string }> }) {
  let issueParam = "";
  try {
    issueParam = (await ctx.params).issue;
  } catch {
    // An address that cannot be read goes to the archive, like any other bad number.
  }
  const deps: HandleDeps = {
    getRow: getIssueRow,
    getPublished: getPublishedIssues,
    findSubscriber,
    previewKey: process.env.NEWSLETTER_SECRET,
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL || "https://mytampapulse.com",
    now: () => Date.now(),
  };
  const result = await handleRead(deps, {
    issueParam,
    cookieToken: req.cookies.get("sp_token")?.value,
    pv: new URL(req.url).searchParams.get("pv"),
  });
  return toResponse(req, result);
}
