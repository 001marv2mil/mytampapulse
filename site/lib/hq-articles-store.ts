// Articles from HQ, kept in Supabase. Server only: row level security blocks everything
// but the service role key, so there is deliberately no fallback.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const TABLE = "hq_articles";

let client: SupabaseClient | null = null;

function db(): SupabaseClient {
  if (!client) {
    const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
    const key = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
    if (!url || !key) throw new Error("Supabase service role is not configured");
    client = createClient(url, key, { auth: { persistSession: false } });
  }
  return client;
}

// Only the code and message are kept: they never quote the page.
function check<T extends { error: { code?: string; message?: string } | null }>(result: T, doing: string): T {
  if (result.error) throw new Error(`Database error while ${doing}: ${result.error.code ?? ""} ${result.error.message ?? ""}`.trim());
  return result;
}

export interface LiveArticle {
  slug: string;
  title: string;
  updated_at: string;
}

export interface NewArticle {
  slug: string;
  title: string;
  description: string | null;
  html: string;
  approvedBy: string | null;
}

/** Puts a page online, or replaces the live copy. */
export async function publishArticle(a: NewArticle): Promise<void> {
  const now = new Date().toISOString();
  check(
    await db().from(TABLE).upsert(
      { slug: a.slug, title: a.title, description: a.description, html: a.html, status: "published", approved_by: a.approvedBy, updated_at: now },
      { onConflict: "slug" }
    ),
    "publishing an article"
  );
}

/** Takes a page down. True when it was live. */
export async function unpublishArticle(slug: string): Promise<boolean> {
  const { data } = check(
    await db().from(TABLE).update({ status: "unpublished", updated_at: new Date().toISOString() }).eq("slug", slug).eq("status", "published").select("slug"),
    "taking an article down"
  );
  return (data?.length ?? 0) > 0;
}

/** The page's HTML if it is live, otherwise null. */
export async function livePage(slug: string): Promise<string | null> {
  const { data } = check(
    await db().from(TABLE).select("html").eq("slug", slug).eq("status", "published").maybeSingle(),
    "reading an article"
  );
  return (data?.html as string | undefined) ?? null;
}

/** Every live article, newest change first. */
export async function liveArticles(): Promise<LiveArticle[]> {
  const { data } = check(
    await db().from(TABLE).select("slug,title,updated_at").eq("status", "published").order("updated_at", { ascending: false }).limit(2000),
    "listing articles"
  );
  // Only these three fields leave this file, whatever the query returned: the page itself is never listed.
  return ((data ?? []) as LiveArticle[]).map((a) => ({ slug: a.slug, title: a.title, updated_at: a.updated_at }));
}
