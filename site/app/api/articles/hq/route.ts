import { createHash, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { articleUrl, prepareArticleHtml, slugProblem } from "@/lib/hq-articles";
import { liveArticles, publishArticle, unpublishArticle } from "@/lib/hq-articles-store";

// How HQ puts an article on the website, or takes it down. HQ calls it when a founder
// approves an article or sends it back to review:
//   GET   the articles that are live
//   POST  {action:"publish", slug, title, description, html, approved_by}
//   POST  {action:"unpublish", slug}
// Same shared secret as the newsletter link. Nothing here ever emails anyone.

export const dynamic = "force-dynamic";

const MIN_SECRET_CHARS = 32;
const MAX_BODY_CHARS = 700_000;

const secret = () => (process.env.NEWSLETTER_SECRET ?? "").trim();

// No secret means no access, never open access.
function refusal(req: NextRequest): NextResponse | null {
  if (secret().length < MIN_SECRET_CHARS || !process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.NEXT_PUBLIC_SUPABASE_URL) {
    return NextResponse.json({ error: "Articles are not configured" }, { status: 503 });
  }
  // Compared as hashes so the time taken says nothing about the secret.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const given = req.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret()}`))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}

const clean = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim().slice(0, max);
  return text || null;
};

function internalError(err: unknown) {
  console.error("HQ articles route error:", err);
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}

export async function GET(req: NextRequest) {
  const refused = refusal(req);
  if (refused) return refused;
  try {
    const articles = (await liveArticles()).map((a) => ({ ...a, url: articleUrl(a.slug) }));
    return NextResponse.json({ articles });
  } catch (err) {
    return internalError(err);
  }
}

export async function POST(req: NextRequest) {
  const refused = refusal(req);
  if (refused) return refused;

  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_CHARS) return NextResponse.json({ error: "Too large" }, { status: 413 });
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const slug = body.slug;
  const bad = slugProblem(slug);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });

  try {
    if (body.action === "unpublish") {
      const wasLive = await unpublishArticle(slug as string);
      return NextResponse.json({ ok: true, was_live: wasLive });
    }
    if (body.action === "publish") {
      const prepared = prepareArticleHtml(slug as string, body.html);
      if (!prepared.ok) return NextResponse.json({ error: prepared.reason }, { status: 422 });
      const title = clean(body.title, 200);
      if (!title) return NextResponse.json({ error: "The article needs a title" }, { status: 422 });
      await publishArticle({
        slug: slug as string,
        title,
        description: clean(body.description, 500),
        html: prepared.html,
        approvedBy: clean(body.approved_by, 60),
      });
      return NextResponse.json({ ok: true, url: articleUrl(slug as string) });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return internalError(err);
  }
}
