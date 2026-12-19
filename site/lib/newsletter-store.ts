// The newsletter's tables in Supabase. Server only: row level security blocks
// everything but the service role key, so there is deliberately no fallback.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages, type IssueRow, type Store, type Subscriber } from "./newsletter-engine";
import type { PublishedIssue } from "./newsletter-parser";

const ISSUES = "newsletter_issues";
const SENDS = "newsletter_sends";
const SUBSCRIBERS = "subscribers";
const PAGE = 1000;
const UNLOCKED = new Date(0).toISOString();
const UNIQUE_VIOLATION = "23505";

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

// Only the code and message are kept: a database error's details can quote the
// row, including an email address.
function check<T extends { error: { code?: string; message?: string } | null }>(result: T, doing: string): T {
  if (result.error) {
    throw new Error(`Database error while ${doing}: ${result.error.code ?? ""} ${result.error.message ?? ""}`.trim());
  }
  return result;
}

const stamp = () => new Date().toISOString();

async function firstIssue(
  query: PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>,
  doing: string
): Promise<IssueRow | null> {
  return (check(await query, doing).data as IssueRow | null) ?? null;
}

async function count(
  query: PromiseLike<{ count: number | null; error: { code?: string; message?: string } | null }>,
  doing: string
): Promise<number> {
  const result = check(await query, doing);
  if (result.count === null) throw new Error(`Database returned no count while ${doing}`);
  return result.count;
}

async function highestNumber(table: string): Promise<number> {
  const result = check(
    await db().from(table).select("issue_number").order("issue_number", { ascending: false }).limit(1),
    `reading the highest number in ${table}`
  );
  return (result.data?.[0]?.issue_number as number | undefined) ?? 0;
}

export const supabaseStore: Store = {
  getIssue: (issueNumber) =>
    firstIssue(db().from(ISSUES).select("*").eq("issue_number", issueNumber).maybeSingle(), "reading an issue"),

  getIssueByDate: (issueDate) =>
    firstIssue(db().from(ISSUES).select("*").eq("issue_date", issueDate).maybeSingle(), "reading an issue by date"),

  getDraft: () =>
    firstIssue(
      db().from(ISSUES).select("*").eq("status", "draft").order("issue_number", { ascending: false }).limit(1).maybeSingle(),
      "reading the draft"
    ),

  currentIssue: () =>
    firstIssue(
      db().from(ISSUES).select("*").neq("status", "sent").order("issue_number", { ascending: false }).limit(1).maybeSingle(),
      "reading the current issue"
    ),

  async maxIssueNumber() {
    return Math.max(await highestNumber(ISSUES), await highestNumber(SENDS));
  },

  async insertDraft(row) {
    const result = await db().from(ISSUES).insert({ ...row, updated_at: stamp() });
    if (result.error?.code === UNIQUE_VIOLATION) return false;
    check(result, "saving a new draft");
    return true;
  },

  async updateDraft(issueNumber, fields, now) {
    const result = await db()
      .from(ISSUES)
      .update({ ...fields, updated_at: stamp() })
      .eq("issue_number", issueNumber)
      .eq("status", "draft")
      .lt("send_lock_until", new Date(now).toISOString())
      .select("issue_number");
    if (result.error?.code === UNIQUE_VIOLATION) return false;
    return (check(result, "replacing a draft").data?.length ?? 0) > 0;
  },

  // One conditional UPDATE, so two callers cannot both get the lock.
  acquireLock: (issueNumber, token, now, until) =>
    firstIssue(
      db()
        .from(ISSUES)
        .update({ send_lock_token: token, send_lock_until: new Date(until).toISOString(), updated_at: stamp() })
        .eq("issue_number", issueNumber)
        .neq("status", "sent")
        .lt("send_lock_until", new Date(now).toISOString())
        .select("*")
        .maybeSingle(),
      "locking an issue"
    ),

  async publish(issueNumber, token, fields) {
    const result = await db()
      .from(ISSUES)
      .update({ ...fields, updated_at: stamp() })
      .eq("issue_number", issueNumber)
      .eq("send_lock_token", token)
      .select("issue_number");
    return (check(result, "publishing an issue").data?.length ?? 0) > 0;
  },

  async releaseLock(issueNumber, token) {
    const result = await db()
      .from(ISSUES)
      .update({ send_lock_until: UNLOCKED, send_lock_token: null, updated_at: stamp() })
      .eq("issue_number", issueNumber)
      .eq("send_lock_token", token);
    check(result, "unlocking an issue");
  },

  async markSent(issueNumber, token, sentAt) {
    const result = await db()
      .from(ISSUES)
      .update({ status: "sent", sent_at: sentAt, updated_at: stamp() })
      .eq("issue_number", issueNumber)
      .eq("send_lock_token", token)
      .select("issue_number");
    return (check(result, "marking an issue sent").data?.length ?? 0) > 0;
  },

  async activeSubscribers(offset) {
    const result = await db()
      .from(SUBSCRIBERS)
      .select("id, email, unsubscribe_token, referral_count")
      .eq("status", "active")
      .order("id")
      .range(offset, offset + PAGE - 1);
    return (check(result, "reading subscribers").data ?? []) as Subscriber[];
  },

  async sentSubscriberIds(issueNumber, offset) {
    const result = await db()
      .from(SENDS)
      .select("subscriber_id")
      .eq("issue_number", issueNumber)
      .order("subscriber_id")
      .range(offset, offset + PAGE - 1);
    return (check(result, "reading the send history").data ?? []).map((r) => r.subscriber_id);
  },

  countSends: (issueNumber) =>
    count(
      db().from(SENDS).select("subscriber_id", { count: "exact", head: true }).eq("issue_number", issueNumber),
      "counting sends"
    ),

  activeCount: () =>
    count(
      db().from(SUBSCRIBERS).select("id", { count: "exact", head: true }).eq("status", "active"),
      "counting subscribers"
    ),

  async claimSend(issueNumber, subscriberId, email) {
    const result = await db()
      .from(SENDS)
      .insert({ issue_number: issueNumber, subscriber_id: subscriberId, email_address: email });
    if (result.error?.code === UNIQUE_VIOLATION) return "duplicate";
    check(result, "recording a send");
    return "claimed";
  },

  async releaseSend(issueNumber, subscriberId) {
    const result = await db().from(SENDS).delete().eq("issue_number", issueNumber).eq("subscriber_id", subscriberId);
    check(result, "removing a send record");
  },
};

// ── For the public pages ─────────────────────────────────────────────
// These show nothing rather than fail: a database problem must not take the
// site or the signup form down.

/** Every issue that has been published, oldest first. Never the draft text. */
export async function getPublishedIssues(): Promise<PublishedIssue[]> {
  try {
    return await fetchAllPages(async (offset) => {
      const result = await db()
        .from(ISSUES)
        .select("issue_number, issue_date, published_markdown")
        .not("published_at", "is", null)
        .not("published_markdown", "is", null)
        .order("issue_number")
        .range(offset, offset + PAGE - 1);
      return (check(result, "reading published issues").data ?? []) as PublishedIssue[];
    });
  } catch (err) {
    console.error("Could not read published issues:", err);
    return [];
  }
}

/** One issue's row (draft text included), for the full-issue page. Null when there is none or the database fails. */
export async function getIssueRow(issueNumber: number): Promise<IssueRow | null> {
  try {
    return await supabaseStore.getIssue(issueNumber);
  } catch (err) {
    console.error(`Could not read issue ${issueNumber}:`, err);
    return null;
  }
}

export async function getLatestPublishedNumber(): Promise<number> {
  try {
    const result = await db()
      .from(ISSUES)
      .select("issue_number")
      .not("published_at", "is", null)
      .order("issue_number", { ascending: false })
      .limit(1);
    return (check(result, "reading the latest issue number").data?.[0]?.issue_number as number | undefined) ?? 0;
  } catch (err) {
    console.error("Could not read the latest issue number:", err);
    return 0;
  }
}
