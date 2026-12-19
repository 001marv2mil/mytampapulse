// The rules for storing a draft and sending an approved issue. Pure code: the
// database and the mail service come in through Store and Mailer, so this file
// has no npm or "@/" imports and can be tested on its own.
import { buildIssue, renderNewsletterHTML } from "./newsletter-email";
import { isMockMarkdown, parseNewsletterMarkdown } from "./newsletter-parser";
import { PREVIEW_MS, signPreview } from "./newsletter-read";
import { expiresAt, proposedAt } from "./newsletter-time";

export const FIRST_ISSUE = 49;
export const BUDGET_MS = 90_000;
export const LEASE_MS = 150_000;
export const SEND_GAP_MS = 150;
const SEND_ATTEMPTS = 3;
const RECORD_ATTEMPTS = 3;
const MAX_UNCONFIRMED_IN_A_ROW = 2;
const MAX_REJECTED_IN_A_ROW = 10;
const MAX_MARKDOWN_CHARS = 100_000;
const DAY = 24 * 60 * 60 * 1000;

export interface IssueRow {
  issue_number: number;
  issue_date: string;
  markdown: string;
  published_markdown: string | null;
  status: "draft" | "sending" | "sent";
  published_at: string | null;
  sent_at: string | null;
  approved_hash: string | null;
  approved_by: string | null;
  send_lock_until: string;
  send_lock_token: string | null;
}

export interface Subscriber {
  id: string;
  email: string;
  unsubscribe_token: string;
  referral_count: number | null;
}

export interface PublishFields {
  published_markdown: string;
  status: "sending";
  published_at: string;
  approved_hash: string;
  approved_by: string;
}

/** Every method throws when the database does. */
export interface Store {
  getIssue(issueNumber: number): Promise<IssueRow | null>;
  getIssueByDate(issueDate: string): Promise<IssueRow | null>;
  /** The highest-numbered row still in 'draft'. */
  getDraft(): Promise<IssueRow | null>;
  /** The highest-numbered row that is not 'sent'. */
  currentIssue(): Promise<IssueRow | null>;
  /** Highest issue number in newsletter_issues or newsletter_sends, or 0. */
  maxIssueNumber(): Promise<number>;
  /** False when the number or date is already taken. */
  insertDraft(row: { issue_number: number; issue_date: string; markdown: string }): Promise<boolean>;
  /** Only a 'draft' row with no live lock. False when nothing was changed. */
  updateDraft(issueNumber: number, fields: { issue_date: string; markdown: string }, now: number): Promise<boolean>;
  /** Locks a row that is not 'sent' and not already locked. Null otherwise. */
  acquireLock(issueNumber: number, token: string, now: number, until: number): Promise<IssueRow | null>;
  /** Only while holding the lock. */
  publish(issueNumber: number, token: string, fields: PublishFields): Promise<boolean>;
  releaseLock(issueNumber: number, token: string): Promise<void>;
  /** Only while holding the lock. */
  markSent(issueNumber: number, token: string, sentAt: string): Promise<boolean>;
  /** One page of active subscribers, ordered by id, starting at offset. */
  activeSubscribers(offset: number): Promise<Subscriber[]>;
  /** One page of ids already recorded for this issue, starting at offset. */
  sentSubscriberIds(issueNumber: number, offset: number): Promise<string[]>;
  countSends(issueNumber: number): Promise<number>;
  activeCount(): Promise<number>;
  claimSend(issueNumber: number, subscriberId: string, email: string): Promise<"claimed" | "duplicate">;
  releaseSend(issueNumber: number, subscriberId: string): Promise<void>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
}

export interface SendError {
  name: string;
  statusCode: number | null;
}

export interface Mailer {
  send(message: EmailMessage, idempotencyKey: string): Promise<{ error: SendError | null }>;
}

export interface Deps {
  store: Store;
  mailer: Mailer;
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
  /** A new random string, used as the send lock's owner. */
  token: () => string;
  siteUrl: string;
  /**
   * The key that signs private preview links (the site's NEWSLETTER_SECRET). A test
   * copy of a real issue then opens the full issue in the browser before it is
   * approved. Without a key, or under 32 characters, there are no preview links.
   */
  previewKey?: string;
}

/** Reads a list to the end, however many rows the database returns per request. */
export async function fetchAllPages<T>(page: (offset: number) => Promise<T[]>): Promise<T[]> {
  const all: T[] = [];
  for (;;) {
    const rows = await page(all.length);
    if (rows.length === 0) return all;
    for (const row of rows) all.push(row);
  }
}

// ── Drafts ───────────────────────────────────────────────────────────

export type DraftReply =
  | { status: 200; body: { ok: true; number: number; result: "created" | "replaced" | "kept" } }
  | { status: 400 | 409; body: { error: string } };

// Days since 1970 for a real calendar date written as YYYY-MM-DD.
function dayNumber(issueDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) return null;
  const ms = Date.parse(`${issueDate}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== issueDate) return null;
  return ms / DAY;
}

// No reply from here repeats the submitted content.
export async function submitDraft(
  deps: Pick<Deps, "store" | "now">,
  input: { issueDate: unknown; markdown: unknown; replace: boolean }
): Promise<DraftReply> {
  const { store } = deps;
  const { issueDate, markdown, replace } = input;
  const bad = (error: string): DraftReply => ({ status: 400, body: { error } });
  const conflict = (error: string): DraftReply => ({ status: 409, body: { error } });
  const ok = (number: number, result: "created" | "replaced" | "kept"): DraftReply => ({
    status: 200,
    body: { ok: true, number, result },
  });

  if (typeof issueDate !== "string" || typeof markdown !== "string") return bad("issue_date and markdown are required");
  if (markdown.length > MAX_MARKDOWN_CHARS) return bad("markdown is too long");
  if (!markdown.startsWith("# Tampa Pulse")) return bad("markdown is not a Tampa Pulse issue");
  // A practice copy is written straight into the database, never handed in here.
  if (isMockMarkdown(markdown)) return bad("markdown is a mock issue");

  const parsed = parseNewsletterMarkdown(FIRST_ISSUE, markdown);
  if (!parsed.dateRange || !parsed.greeting || parsed.weekAtAGlance.length === 0) {
    return bad("markdown is missing the date range, greeting or Week at a Glance");
  }

  const day = dayNumber(issueDate);
  const today = Math.floor(deps.now() / DAY);
  if (day === null || day < today - 1 || day > today + 10) {
    return bad("issue_date must be a date from yesterday to 10 days ahead");
  }

  const sameDate = await store.getIssueByDate(issueDate);
  if (sameDate && sameDate.status !== "draft") return conflict("That date is already published");
  // A waiting practice copy never holds a real week's place.
  if (sameDate && !replace && !isMockMarkdown(sameDate.markdown)) return ok(sameDate.issue_number, "kept");

  // A draft nobody approved gives up its place, and its number, to the new one.
  const existing = sameDate ?? (await store.getDraft());
  if (existing) {
    const updated = await store.updateDraft(existing.issue_number, { issue_date: issueDate, markdown }, deps.now());
    return updated ? ok(existing.issue_number, "replaced") : conflict("That draft is locked, try again later");
  }

  const number = Math.max(FIRST_ISSUE - 1, await store.maxIssueNumber()) + 1;
  const inserted = await store.insertDraft({ issue_number: number, issue_date: issueDate, markdown });
  return inserted ? ok(number, "created") : conflict("Another draft was saved at the same moment, try again");
}

export interface CurrentDraft {
  id: string;
  number: number;
  subject: string;
  preheader: string;
  html: string;
  hash: string;
  proposed_at: number;
  expires_at: number;
  recipients: number;
  /** Already on the website, because a send of this issue started earlier. */
  online: boolean;
  /** How many people already have it. A count only. */
  sent: number;
}

/** What HQ shows for approval. Reads only: nothing is published or recorded. */
export async function currentDraft(
  deps: Pick<Deps, "store" | "now" | "siteUrl">
): Promise<CurrentDraft | null> {
  const row = await deps.store.currentIssue();
  if (!row || deps.now() > expiresAt(row.issue_date)) return null;

  const built = await buildIssue(row, deps.siteUrl);
  // HQ only hears a count when a send call returns, so tell it what really happened.
  const online = !!row.published_at;
  return {
    id: `web-${row.issue_number}`,
    number: row.issue_number,
    subject: built.subject,
    preheader: built.preheader,
    html: built.previewHtml,
    hash: built.hash,
    proposed_at: proposedAt(row.issue_date),
    expires_at: expiresAt(row.issue_date),
    // A practice copy goes to nobody, so HQ must not say it goes to the list.
    recipients: built.parsed.isMock ? 0 : await deps.store.activeCount(),
    online,
    sent: online ? await deps.store.countSends(row.issue_number) : 0,
  };
}

// ── Sending ──────────────────────────────────────────────────────────

export type SendReply =
  | {
      state: "progress" | "done" | "paused";
      sent: number;
      total: number;
      failed: number;
      unconfirmed: number;
      errors: string[];
      reason?: string;
    }
  | { state: "busy" }
  | { state: "changed" }
  | { state: "refused"; reason: "expired" | "not_found" };

function issueNumberFromId(id: string): number | null {
  const match = /^web-(\d{1,9})$/.exec(id);
  if (!match) return null;
  const number = Number(match[1]);
  return number >= FIRST_ISSUE ? number : null;
}

// Only the short code travels back to HQ. Error messages can quote an address.
function errorName(name: unknown): string {
  return typeof name === "string" && /^[a-z0-9_]{1,60}$/i.test(name) ? name : "unknown_error";
}

type Delivery =
  | { kind: "sent" }
  // May or may not have gone out: never try this person again.
  | { kind: "unconfirmed"; name: string }
  // The account or the quota refused, so every other send would be refused too.
  | { kind: "stop"; name: string }
  // This one message was refused for certain.
  | { kind: "rejected"; name: string };

async function deliver(deps: Deps, message: EmailMessage, key: string): Promise<Delivery> {
  let everUnknown = false;
  let last: SendError = { name: "unknown_error", statusCode: null };

  for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt++) {
    let error: SendError | null;
    try {
      error = (await deps.mailer.send(message, key)).error;
    } catch {
      error = { name: "exception", statusCode: null };
    }
    if (!error) return { kind: "sent" };

    last = { name: errorName(error.name), statusCode: error.statusCode ?? null };
    const unknown =
      last.statusCode === null ||
      last.statusCode >= 500 ||
      last.name === "concurrent_idempotent_requests" ||
      last.name === "invalid_idempotent_request";
    if (unknown) everUnknown = true;
    else if (last.name !== "rate_limit_exceeded") break;

    // Same message, same key: the mail service drops a repeat of one it took.
    if (attempt < SEND_ATTEMPTS) await deps.sleep(1000 * attempt);
  }

  if (everUnknown) return { kind: "unconfirmed", name: last.name };
  const accountProblem =
    last.statusCode === 401 || last.statusCode === 403 || last.statusCode === 429 || last.name.includes("quota");
  return { kind: accountProblem ? "stop" : "rejected", name: last.name };
}

// Removes the record of an email that certainly did not go out.
async function forgetSend(deps: Deps, issueNumber: number, subscriberId: string): Promise<boolean> {
  for (let attempt = 1; attempt <= RECORD_ATTEMPTS; attempt++) {
    try {
      await deps.store.releaseSend(issueNumber, subscriberId);
      return true;
    } catch (err) {
      console.error(`Could not remove the send record for subscriber ${subscriberId}:`, err);
      if (attempt < RECORD_ATTEMPTS) await deps.sleep(1000 * attempt);
    }
  }
  return false;
}

const compareIds = (a: unknown, b: unknown): number => {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};

// Everyone not yet recorded, by id, starting after the last one recorded. People
// refused in an earlier call have no record, so they come round again at the
// end instead of standing in front of everyone who has not had a turn.
function pendingSubscribers(active: Subscriber[], recorded: Set<string>): Subscriber[] {
  const unique = new Map(active.map((s) => [s.id, s]));
  const pending = [...unique.values()].filter((s) => !recorded.has(s.id)).sort((a, b) => compareIds(a.id, b.id));

  let last: string | undefined;
  for (const id of recorded) if (last === undefined || compareIds(id, last) > 0) last = id;
  if (last === undefined) return pending;
  return [
    ...pending.filter((s) => compareIds(s.id, last) > 0),
    ...pending.filter((s) => compareIds(s.id, last) <= 0),
  ];
}

/**
 * Emails an approved issue, for at most BUDGET_MS per call. HQ calls again until
 * the state is 'done'. Nothing goes out unless the stored text still has the
 * hash that was approved, and nobody is sent the same issue twice.
 */
export async function sendIssue(
  deps: Deps,
  input: { id: string; hash: string; approvedBy: string }
): Promise<SendReply> {
  const { store, siteUrl } = deps;

  const issueNumber = issueNumberFromId(input.id);
  const found = issueNumber === null ? null : await store.getIssue(issueNumber);
  if (issueNumber === null || !found) return { state: "refused", reason: "not_found" };

  if (found.status === "sent") {
    const sent = await store.countSends(issueNumber);
    return { state: "done", sent, total: sent, failed: 0, unconfirmed: 0, errors: [] };
  }
  if (deps.now() > expiresAt(found.issue_date)) return { state: "refused", reason: "expired" };

  const lock = deps.token();
  const started = deps.now();
  const row = await store.acquireLock(issueNumber, lock, started, started + LEASE_MS);
  if (!row) return { state: "busy" };

  try {
    // Rebuilt from the locked row. Text that no longer builds has also changed.
    const built = await buildIssue(row, siteUrl).catch(() => null);
    if (!built || built.hash !== input.hash) return { state: "changed" };

    // A practice copy goes through the whole approval and then stops: nothing is
    // put online, no subscriber is read, no email is sent. Marking it sent uses
    // up its number, as a real send would, so HQ's record and ours agree.
    if (built.parsed.isMock) {
      const finished = await store.markSent(issueNumber, lock, new Date(deps.now()).toISOString());
      return finished
        ? { state: "done", sent: 0, total: 0, failed: 0, unconfirmed: 0, errors: [] }
        : { state: "busy" };
    }

    const published = await store.publish(issueNumber, lock, {
      published_markdown: row.markdown,
      status: "sending",
      published_at: row.published_at ?? new Date(deps.now()).toISOString(),
      approved_hash: built.hash,
      approved_by: input.approvedBy,
    });
    if (!published) return { state: "busy" };

    const recorded = new Set(await fetchAllPages((offset) => store.sentSubscriberIds(issueNumber, offset)));
    const active = await fetchAllPages((offset) => store.activeSubscribers(offset));
    const pending = pendingSubscribers(active, recorded);
    const total = recorded.size + pending.length;

    const errors = new Set<string>();
    let failed = 0;
    let unconfirmed = 0;
    let rejectedInARow = 0;
    let unconfirmedInARow = 0;
    let reachedEnd = true;
    let reason: string | undefined;

    for (const subscriber of pending) {
      if (deps.now() - started >= BUDGET_MS) {
        reachedEnd = false;
        break;
      }

      const message: EmailMessage = {
        to: subscriber.email,
        subject: built.subject,
        html: renderNewsletterHTML(
          built.parsed,
          siteUrl,
          `${siteUrl}/unsubscribe?token=${subscriber.unsubscribe_token}`,
          issueNumber,
          subscriber.unsubscribe_token,
          subscriber.id,
          subscriber.referral_count ?? 0
        ),
      };

      // Recorded before sending: a crash can lose one email, never repeat one.
      let claim: "claimed" | "duplicate";
      try {
        claim = await store.claimSend(issueNumber, subscriber.id, subscriber.email);
      } catch (err) {
        console.error(`Could not record the send for subscriber ${subscriber.id}, stopping:`, err);
        errors.add("record_failed");
        reachedEnd = false;
        break;
      }
      if (claim === "duplicate") continue;

      const delivery = await deliver(deps, message, `tp-nl/${issueNumber}/${subscriber.id}/${lock}`);

      if (delivery.kind === "sent") {
        rejectedInARow = 0;
        unconfirmedInARow = 0;
      } else {
        console.error(`Issue ${issueNumber}, subscriber ${subscriber.id}: ${delivery.kind} (${delivery.name})`);
        errors.add(delivery.name);

        if (delivery.kind === "unconfirmed") {
          unconfirmed++;
          rejectedInARow = 0;
          if (++unconfirmedInARow >= MAX_UNCONFIRMED_IN_A_ROW) {
            reason = "Two sends in a row could not be confirmed";
            reachedEnd = false;
            break;
          }
        } else {
          unconfirmedInARow = 0;
          const forgotten = await forgetSend(deps, issueNumber, subscriber.id);
          if (!forgotten) errors.add("record_failed");
          if (delivery.kind === "rejected") failed++;
          if (!forgotten || delivery.kind === "stop" || ++rejectedInARow >= MAX_REJECTED_IN_A_ROW) {
            reachedEnd = false;
            break;
          }
        }
      }

      await deps.sleep(SEND_GAP_MS);
    }

    const sent = await store.countSends(issueNumber);
    let state: "progress" | "done" | "paused" = reason ? "paused" : "progress";
    // 'sent' is final, so someone who signs up later never gets an old issue.
    if (reachedEnd && (failed === 0 || sent > 0)) {
      if (await store.markSent(issueNumber, lock, new Date(deps.now()).toISOString())) state = "done";
    }

    return { state, sent, total, failed, unconfirmed, errors: [...errors], ...(reason ? { reason } : {}) };
  } finally {
    try {
      await store.releaseLock(issueNumber, lock);
    } catch (err) {
      // The lease runs out by itself.
      console.error(`Could not release the lock on issue ${issueNumber}:`, err);
    }
  }
}

export type TestReply = { state: "tested" } | { state: "refused"; reason: string };

/** One copy to one address. Records nothing and publishes nothing. */
export async function sendTest(deps: Deps, input: { id: string; to: string }): Promise<TestReply> {
  const { siteUrl } = deps;

  const issueNumber = issueNumberFromId(input.id);
  const row = issueNumber === null ? null : await deps.store.getIssue(issueNumber);
  if (issueNumber === null || !row) return { state: "refused", reason: "not_found" };
  if (deps.now() > expiresAt(row.issue_date)) return { state: "refused", reason: "expired" };

  const built = await buildIssue(row, siteUrl);
  // The issue is not online yet and the test token is nobody's, so the usual link
  // would land on the archive list. With a key, the test copy's links open a private
  // preview of the full issue instead, good for a week. A mock is never put online
  // and never gets one.
  const previewToken = built.parsed.isMock ? null : signPreview(deps.previewKey, issueNumber, deps.now() + PREVIEW_MS);
  const html = renderNewsletterHTML(
    built.parsed,
    siteUrl,
    `${siteUrl}/unsubscribe?token=test-preview-token`,
    issueNumber,
    "test-preview-token",
    "sample-subscriber-id",
    2,
    // Real sends never say they are a test copy.
    previewToken
      ? { testCopy: true, fullIssueUrl: `${siteUrl}/newsletter/${issueNumber}/read?pv=${previewToken}` }
      : { testCopy: true }
  );

  let error: SendError | null;
  try {
    const message = { to: input.to, subject: `[TEST] ${built.subject}`, html };
    error = (await deps.mailer.send(message, `tp-nl-test/${issueNumber}/${deps.token()}`)).error;
  } catch {
    error = { name: "exception", statusCode: null };
  }
  return error ? { state: "refused", reason: errorName(error.name) } : { state: "tested" };
}
