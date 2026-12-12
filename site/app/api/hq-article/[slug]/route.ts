import { SLUG_RE, withWorkingHeroImage } from "@/lib/hq-articles";
import { livePage } from "@/lib/hq-articles-store";

// Serves an article that was approved in HQ. next.config.ts sends any one-segment address
// that no other page answers here (/<slug>), so this is never linked to directly.

export const dynamic = "force-dynamic";

const HTML = "text/html; charset=utf-8";
// A short shared cache: a page taken down in HQ is gone within about a minute and a half.
const LIVE_CACHE = "public, s-maxage=60, stale-while-revalidate=30";

const notFound = () =>
  new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Page not found | Tampa Pulse</title></head>' +
      '<body style="margin:0;padding:64px 20px;font:16px/1.5 system-ui,sans-serif;text-align:center"><h1 style="font-size:22px">This page could not be found.</h1><p><a href="/">Back to Tampa Pulse</a></p></body></html>',
    { status: 404, headers: { "content-type": HTML, "cache-control": "public, s-maxage=60" } }
  );

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  if (!SLUG_RE.test(slug)) return notFound();
  try {
    const html = await livePage(slug);
    if (!html) return notFound();
    return new Response(withWorkingHeroImage(slug, html), { headers: { "content-type": HTML, "cache-control": LIVE_CACHE } });
  } catch (err) {
    console.error("HQ article page error:", err);
    // Not cached: the page may be fine a moment later.
    return new Response("This page is temporarily unavailable.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
}
