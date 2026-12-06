import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { parseSafeJson, rateLimit } from "@/lib/security";
import { readResubscribeToken } from "@/lib/subscribers";

// Service role key required: RLS is enabled on subscribers,
// and this server-only route must bypass it.
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { persistSession: false } }
);

// POST /api/resubscribe  { token }
// The only way someone who unsubscribed becomes active again: they press the
// button on /resubscribe, reached from an email sent to their own address.
// There is no GET, so opening a link changes nothing (mail scanners do that).
// Coming back earns nobody referral credit.
export async function POST(req: NextRequest) {
  const limited = await rateLimit(req, "standard");
  if (limited) return limited;

  const parsed = await parseSafeJson(req, 1_000);
  if ("error" in parsed) return parsed.error;

  const refused = (status: number) =>
    NextResponse.json({ error: "This link has expired or isn't valid." }, { status });
  const subscriberId = readResubscribeToken(parsed.data.token);
  if (!subscriberId) return refused(400);

  try {
    const { data, error } = await supabase
      .from("subscribers")
      .update({ status: "active" })
      .eq("id", subscriberId)
      .eq("status", "unsubscribed")
      .select("id");
    if (error) throw error;

    if (!data?.length) {
      // Nothing to change. Pressing the button twice is fine.
      const current = await supabase.from("subscribers").select("status").eq("id", subscriberId).maybeSingle();
      if (current.error) throw current.error;
      if (current.data?.status !== "active") return refused(404);
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("Resubscribe error:", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
