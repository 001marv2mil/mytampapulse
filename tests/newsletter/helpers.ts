// Shared fakes for the newsletter tests. No network, no database, no real mail.
import { readFileSync } from "node:fs";
import type {
  Deps,
  EmailMessage,
  IssueRow,
  Mailer,
  PublishFields,
  SendError,
  Store,
  Subscriber,
} from "../../site/lib/newsletter-engine.ts";
import { buildIssue } from "../../site/lib/newsletter-email.ts";

export const SITE = "https://mytampapulse.com";

/** What the website's writer actually produced in an offline run with made-up events. */
export const WRITER_ISSUE = readFileSync(new URL("./writer-issue.md", import.meta.url), "utf-8").replace(/\r\n/g, "\n");

/** The writer's issue plus every optional section the parser understands. */
export const FULL_ISSUE = (() => {
  const s = WRITER_ISSUE.split("\n---\n").map((part) => part.trim());
  const [header, greeting, proTip, glance, weather, proTips, digest, gems, pick, roundup, closer, footer] = s;
  return [
    header,
    "[![Winter Gala](/promo/gala.jpg)](https://tickets.example.com/gala)",
    "### In Today's Pulse\n\n- TEASERMARK first thing\n- second thing",
    greeting,
    "### 🔁 Recap\n\nRECAPMARK last week was busy.",
    proTip,
    glance,
    "### 🌊 On the Water\n\n- WATERMARK 68 degrees",
    weather,
    proTips,
    "![IMAGEONE sunset](https://images.unsplash.com/photo-one)",
    digest,
    gems,
    "![IMAGETWO skyline](https://images.unsplash.com/photo-two)",
    pick,
    "### 🏪 New in Town\n\n- NEWTOWNMARK a bakery",
    "### 🏛️ Civic & Community\n\n- CIVICMARK park cleanup",
    "### 📆 Upcoming Themed Features\n\n- UPCOMINGMARK taco week",
    roundup,
    "![IMAGETHREE pier](https://images.unsplash.com/photo-three)",
    closer,
    footer,
  ].join("\n\n---\n\n") + "\n";
})();

export interface SendRecord {
  issue_number: number;
  subscriber_id: string;
  email_address: string;
}

const copy = <T>(value: T): T => (value === null || value === undefined ? value : { ...value });
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export class FakeStore implements Store {
  issues = new Map<number, IssueRow>();
  sends = new Map<string, SendRecord>();
  subscribers: (Subscriber & { status: string })[] = [];
  /** The database's own row limit per request. */
  pageCap = 1000;
  log: string[] = [];
  claimError: Error | null = null;
  releaseLockError: Error | null = null;

  addSubscribers(count: number, from = 1) {
    for (let i = from; i < from + count; i++) {
      const n = String(i).padStart(5, "0");
      this.subscribers.push({
        id: `sub-${n}`,
        email: `person${n}@example.com`,
        unsubscribe_token: `token-${n}`,
        referral_count: i % 4,
        status: "active",
      });
    }
  }

  addRow(issueNumber: number, issueDate: string, markdown: string, extra: Partial<IssueRow> = {}) {
    this.issues.set(issueNumber, {
      issue_number: issueNumber,
      issue_date: issueDate,
      markdown,
      published_markdown: null,
      status: "draft",
      published_at: null,
      sent_at: null,
      approved_hash: null,
      approved_by: null,
      send_lock_until: new Date(0).toISOString(),
      send_lock_token: null,
      ...extra,
    });
  }

  recordsFor(issueNumber: number): SendRecord[] {
    return [...this.sends.values()].filter((r) => r.issue_number === issueNumber);
  }

  private rows(): IssueRow[] {
    return [...this.issues.values()].sort((a, b) => b.issue_number - a.issue_number);
  }

  async getIssue(issueNumber: number) {
    return copy(this.issues.get(issueNumber) ?? null);
  }
  async getIssueByDate(issueDate: string) {
    return copy(this.rows().find((r) => r.issue_date === issueDate) ?? null);
  }
  async getDraft() {
    return copy(this.rows().find((r) => r.status === "draft") ?? null);
  }
  async currentIssue() {
    return copy(this.rows().find((r) => r.status !== "sent") ?? null);
  }
  async maxIssueNumber() {
    return Math.max(0, ...this.issues.keys(), ...[...this.sends.values()].map((r) => r.issue_number));
  }
  async insertDraft(row: { issue_number: number; issue_date: string; markdown: string }) {
    if (this.issues.has(row.issue_number) || this.rows().some((r) => r.issue_date === row.issue_date)) return false;
    this.addRow(row.issue_number, row.issue_date, row.markdown);
    return true;
  }
  async updateDraft(issueNumber: number, fields: { issue_date: string; markdown: string }, now: number) {
    const row = this.issues.get(issueNumber);
    if (!row || row.status !== "draft" || Date.parse(row.send_lock_until) >= now) return false;
    Object.assign(row, fields);
    return true;
  }
  async acquireLock(issueNumber: number, token: string, now: number, until: number) {
    const row = this.issues.get(issueNumber);
    if (!row || row.status === "sent" || Date.parse(row.send_lock_until) >= now) return null;
    row.send_lock_token = token;
    row.send_lock_until = new Date(until).toISOString();
    return copy(row);
  }
  async publish(issueNumber: number, token: string, fields: PublishFields) {
    const row = this.issues.get(issueNumber);
    if (!row || row.send_lock_token !== token) return false;
    Object.assign(row, fields);
    this.log.push(`publish:${issueNumber}`);
    return true;
  }
  async releaseLock(issueNumber: number, token: string) {
    if (this.releaseLockError) throw this.releaseLockError;
    const row = this.issues.get(issueNumber);
    if (row && row.send_lock_token === token) {
      row.send_lock_token = null;
      row.send_lock_until = new Date(0).toISOString();
    }
  }
  async markSent(issueNumber: number, token: string, sentAt: string) {
    const row = this.issues.get(issueNumber);
    if (!row || row.send_lock_token !== token) return false;
    row.status = "sent";
    row.sent_at = sentAt;
    return true;
  }
  async activeSubscribers(offset: number) {
    return this.subscribers
      .filter((s) => s.status === "active")
      .sort((a, b) => byId(a.id, b.id))
      .slice(offset, offset + this.pageCap)
      .map(({ status: _status, ...rest }) => rest);
  }
  async sentSubscriberIds(issueNumber: number, offset: number) {
    return this.recordsFor(issueNumber).map((r) => r.subscriber_id).sort(byId).slice(offset, offset + this.pageCap);
  }
  async countSends(issueNumber: number) {
    return this.recordsFor(issueNumber).length;
  }
  async activeCount() {
    return this.subscribers.filter((s) => s.status === "active").length;
  }
  async claimSend(issueNumber: number, subscriberId: string, email: string) {
    if (this.claimError) throw this.claimError;
    const key = `${issueNumber}:${subscriberId}`;
    if (this.sends.has(key)) return "duplicate" as const;
    this.sends.set(key, { issue_number: issueNumber, subscriber_id: subscriberId, email_address: email });
    this.log.push(`claim:${subscriberId}`);
    return "claimed" as const;
  }
  async releaseSend(issueNumber: number, subscriberId: string) {
    this.sends.delete(`${issueNumber}:${subscriberId}`);
  }
}

export type Answer = SendError | null | "throw";

export class FakeMailer implements Mailer {
  /** Every request made, including refused ones. */
  calls: (EmailMessage & { key: string })[] = [];
  /** Only the ones the fake service accepted. */
  delivered: (EmailMessage & { key: string })[] = [];
  /** How long one request takes on the fake clock. */
  latency = 0;
  respond: (to: string, attempt: number) => Answer = () => null;
  private attempts = new Map<string, number>();

  constructor(private clock: { t: number }, private store: FakeStore) {}

  async send(message: EmailMessage, idempotencyKey: string) {
    const attempt = (this.attempts.get(message.to) ?? 0) + 1;
    this.attempts.set(message.to, attempt);
    this.calls.push({ ...message, key: idempotencyKey });
    this.store.log.push(`email:${message.to}`);
    this.clock.t += this.latency;
    const answer = this.respond(message.to, attempt);
    if (answer === "throw") throw new Error(`socket closed while sending to ${message.to}`);
    if (!answer) this.delivered.push({ ...message, key: idempotencyKey });
    return { error: answer };
  }

  /** How many accepted emails each address received. */
  perAddress(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const m of this.delivered) counts.set(m.to, (counts.get(m.to) ?? 0) + 1);
    return counts;
  }
}

/** Thursday 3 December 2026, 8:00 AM Eastern: the proposed time for the 4 December issue. */
export const SEND_TIME = Date.parse("2026-12-03T13:00:00Z");

export function setup() {
  const clock = { t: SEND_TIME };
  const store = new FakeStore();
  const mailer = new FakeMailer(clock, store);
  let tokens = 0;
  const deps: Deps = {
    store,
    mailer,
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    token: () => `lock-${++tokens}`,
    siteUrl: SITE,
  };
  return { clock, store, mailer, deps };
}

/** A waiting draft numbered 49, some subscribers, and the hash an approval would carry. */
export async function approvedDraft(subscribers: number, markdown = WRITER_ISSUE) {
  const ctx = setup();
  ctx.store.addRow(49, "2026-12-04", markdown);
  ctx.store.addSubscribers(subscribers);
  const { hash } = await buildIssue(ctx.store.issues.get(49)!, SITE);
  return { ...ctx, send: { id: "web-49", hash, approvedBy: "Marv" } };
}
