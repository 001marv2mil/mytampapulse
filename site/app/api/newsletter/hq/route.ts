import { createHash, randomUUID, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { currentDraft, sendIssue, sendTest, type Deps, type Mailer } from "@/lib/newsletter-engine";
import { supabaseStore } from "@/lib/newsletter-store";
import { isValidEmail } from "@/lib/security";

// The only way the newsletter is previewed, tested or sent. HQ calls it:
//   GET   the draft waiting for approval, and how many are subscribed
//   POST  {action:"send", id, hash, approved_by}  after a founder approved it
//   POST  {action:"test", id, to}                 one copy to one address
// Replies carry content and counts, never a subscriber's address.

// A send call works for up to 90 seconds and HQ calls again until it is done.
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const FROM = "Tampa Pulse <newsletter@mytampapulse.com>";
const MIN_SECRET_CHARS = 32;
const MAX_BODY_CHARS = 10_000;

const secret = () => (process.env.NEWSLETTER_SECRET ?? "").trim();

// Refuse everything until all of it is set up: no secret means no access, never
// open access.
function refusal(req: NextRequest): NextResponse | null {
  if (
    secret().length < MIN_SECRET_CHARS ||
    !process.env.SUPABASE_SERVICE_ROLE_KEY ||
    !process.env.RESEND_API_KEY ||
    !process.env.NEXT_PUBLIC_SUPABASE_URL
  ) {
    return NextResponse.json({ error: "Newsletter is not configured" }, { status: 503 });
  }
  // Compared as hashes so the time taken says nothing about the secret.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const given = req.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret()}`))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}

function dependencies(): Deps {
  const resend = new Resend(process.env.RESEND_API_KEY);
  const mailer: Mailer = {
    async send(message, idempotencyKey) {
      // Resend reports a rejected send in the result instead of throwing.
      const { error } = await resend.emails.send({ from: FROM, ...message }, { idempotencyKey });
      return { error: error ? { name: error.name, statusCode: error.statusCode ?? null } : null };
    },
  };
  return {
    store: supabaseStore,
    mailer,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    token: randomUUID,
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL || "https://mytampapulse.com",
    previewKey: process.env.NEWSLETTER_SECRET,
  };
}

function internalError(err: unknown) {
  console.error("Newsletter HQ route error:", err);
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}

// HQ shows this number. Null when it cannot be counted: a missing number must
// not hold back the draft.
async function subscriberCount(): Promise<number | null> {
  try {
    return await supabaseStore.activeCount();
  } catch (err) {
    console.error("Newsletter HQ route could not count subscribers:", err);
    return null;
  }
}

export async function GET(req: NextRequest) {
  const refused = refusal(req);
  if (refused) return refused;

  try {
    const subscribers = await subscriberCount();
    return NextResponse.json({ draft: await currentDraft(dependencies()), subscribers });
  } catch (err) {
    return internalError(err);
  }
}

export async function POST(req: NextRequest) {
  const refused = refusal(req);
  if (refused) return refused;

  const badRequest = (error: string) => NextResponse.json({ error }, { status: 400 });
  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_CHARS) return badRequest("Payload too large");
    body = JSON.parse(text);
  } catch {
    return badRequest("Invalid JSON");
  }
  if (!body || typeof body !== "object") return badRequest("Invalid request body");

  const { action, id, hash, approved_by: approvedBy, to } = body;
  if (typeof id !== "string") return badRequest("id is required");

  try {
    if (action === "send") {
      if (typeof hash !== "string") return badRequest("hash is required");
      const reply = await sendIssue(dependencies(), {
        id,
        hash,
        approvedBy: typeof approvedBy === "string" ? approvedBy.slice(0, 100) : "",
      });
      return NextResponse.json(reply);
    }
    if (action === "test") {
      if (!isValidEmail(to)) return badRequest("Invalid email address");
      return NextResponse.json(await sendTest(dependencies(), { id, to: to.trim() }));
    }
    return badRequest("Unknown action");
  } catch (err) {
    return internalError(err);
  }
}
