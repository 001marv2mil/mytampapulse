// Sending an approved issue: who gets it, how often, and what happens when
// something fails.
import assert from "node:assert/strict";
import { LEASE_MS, sendIssue, type SendReply, submitDraft } from "../../site/lib/newsletter-engine.ts";
import { approvedDraft, SITE, WRITER_ISSUE } from "./helpers.ts";

type Ctx = Awaited<ReturnType<typeof approvedDraft>>;

const rejected = { name: "validation_error", statusCode: 422 };
const address = (n: number) => `person${String(n).padStart(5, "0")}@example.com`;

// Calls the way HQ does: every five minutes until it is no longer in progress.
async function sendAll(ctx: Ctx, limit = 40): Promise<SendReply[]> {
  const replies: SendReply[] = [];
  do {
    replies.push(await sendIssue(ctx.deps, ctx.send));
    ctx.clock.t += 5 * 60_000;
  } while (replies[replies.length - 1].state === "progress" && replies.length < limit);
  return replies;
}

function counts(reply: SendReply) {
  assert.ok("sent" in reply, `unexpected reply ${JSON.stringify(reply)}`);
  return reply;
}

function assertNothingHappened(ctx: Ctx) {
  const row = ctx.store.issues.get(49)!;
  assert.equal(ctx.mailer.calls.length, 0);
  assert.equal(ctx.store.sends.size, 0);
  assert.equal(row.status, "draft");
  assert.equal(row.published_at, null);
  assert.equal(row.published_markdown, null);
  assert.equal(row.approved_hash, null);
}

// ── No approval, no send ─────────────────────────────────────────────

Deno.test("a wrong hash emails nobody and publishes nothing", async () => {
  const ctx = await approvedDraft(5);
  const reply = await sendIssue(ctx.deps, { ...ctx.send, hash: "0".repeat(64) });
  assert.deepEqual(reply, { state: "changed" });
  assertNothingHappened(ctx);
  assert.equal(ctx.store.issues.get(49)?.send_lock_token, null);
});

Deno.test("text edited after approval is not sent", async () => {
  const ctx = await approvedDraft(5);
  ctx.store.issues.get(49)!.markdown = WRITER_ISSUE.replace("Trust me on this one.", "Edited after approval.");
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), { state: "changed" });
  assertNothingHappened(ctx);
});

Deno.test("a draft broken after approval counts as changed", async () => {
  const ctx = await approvedDraft(5);
  ctx.store.issues.get(49)!.markdown = "nothing here";
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), { state: "changed" });
  assertNothingHappened(ctx);
});

Deno.test("an expired draft is refused", async () => {
  const ctx = await approvedDraft(5);
  ctx.clock.t = Date.parse("2026-12-07T05:00:01Z");
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), { state: "refused", reason: "expired" });
  assertNothingHappened(ctx);
});

Deno.test("an unknown or malformed id is refused", async () => {
  const ctx = await approvedDraft(5);
  for (const id of ["web-50", "web-48", "web-0", "49", "web-49x", "WEB-49", "web-", "web-99999999999999", ""]) {
    assert.deepEqual(await sendIssue(ctx.deps, { ...ctx.send, id }), { state: "refused", reason: "not_found" }, id);
  }
  assertNothingHappened(ctx);
});

Deno.test("a draft that is only saved sends nothing", async () => {
  const ctx = await approvedDraft(5);
  ctx.store.issues.clear();
  await submitDraft(ctx.deps, { issueDate: "2026-12-04", markdown: WRITER_ISSUE, replace: false });
  assertNothingHappened(ctx);
});

// ── Sending ──────────────────────────────────────────────────────────

Deno.test("2500 subscribers over several calls each get exactly one email", async () => {
  const ctx = await approvedDraft(2500);
  ctx.store.subscribers.push(
    { id: "sub-gone", email: "gone@example.com", unsubscribe_token: "t", referral_count: 0, status: "unsubscribed" },
  );
  ctx.mailer.latency = 250;

  // Published before the first email.
  const original = ctx.mailer.respond;
  ctx.mailer.respond = (to, attempt) => {
    assert.ok(ctx.store.issues.get(49)?.published_at);
    return original(to, attempt);
  };

  const replies = await sendAll(ctx);
  assert.ok(replies.length > 5, `only ${replies.length} calls`);
  assert.ok(replies.slice(0, -1).every((r) => r.state === "progress"));
  const last = counts(replies[replies.length - 1]);
  assert.deepEqual(
    [last.state, last.sent, last.total, last.failed, last.unconfirmed],
    ["done", 2500, 2500, 0, 0],
  );
  assert.equal(ctx.mailer.delivered.length, 2500);
  assert.equal(ctx.mailer.perAddress().size, 2500);
  assert.ok(!ctx.mailer.perAddress().has("gone@example.com"));
  assert.equal(ctx.store.log[0], "publish:49");
  assert.ok(counts(replies[0]).sent < 2500);

  const row = ctx.store.issues.get(49)!;
  assert.equal(row.status, "sent");
  assert.equal(row.published_markdown, WRITER_ISSUE);
  assert.equal(row.approved_hash, ctx.send.hash);
  assert.equal(row.approved_by, "Marv");
  assert.ok(row.sent_at);
  assert.equal(row.send_lock_token, null);
});

Deno.test("each email is recorded first and carries the reader's own links", async () => {
  const ctx = await approvedDraft(2);
  await sendIssue(ctx.deps, ctx.send);
  assert.deepEqual(ctx.store.log, [
    "publish:49",
    "claim:sub-00001",
    `email:${address(1)}`,
    "claim:sub-00002",
    `email:${address(2)}`,
  ]);
  const [first] = ctx.mailer.delivered;
  assert.equal(first.subject, "Issue #49");
  assert.equal(first.key, "tp-nl/49/sub-00001/lock-1");
  assert.ok(first.html.includes(`${SITE}/api/auth/sub?token=token-00001&to=/newsletter/49/read`));
  assert.ok(first.html.includes(`${SITE}/unsubscribe?token=token-00001`));
  assert.ok(first.html.includes(`${SITE}?ref=sub-00001`));
  assert.ok(first.html.includes("You have <strong>1</strong> referral. "));
});

Deno.test("lists are read to the end when the database returns smaller pages", async () => {
  const ctx = await approvedDraft(1000);
  ctx.store.pageCap = 300;
  ctx.mailer.latency = 100;
  const replies = await sendAll(ctx);
  assert.equal(replies[replies.length - 1].state, "done");
  assert.equal(ctx.mailer.delivered.length, 1000);
  assert.equal(ctx.mailer.perAddress().size, 1000);
});

Deno.test("once done, further calls send nothing, even to someone new", async () => {
  const ctx = await approvedDraft(3);
  assert.equal((await sendIssue(ctx.deps, ctx.send)).state, "done");
  ctx.store.addSubscribers(2, 100);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await sendIssue(ctx.deps, ctx.send), {
      state: "done", sent: 3, total: 3, failed: 0, unconfirmed: 0, errors: [],
    });
  }
  assert.equal(ctx.mailer.calls.length, 3);
});

Deno.test("two calls at once: one is busy and nobody gets two", async () => {
  const ctx = await approvedDraft(20);
  const replies = await Promise.all([sendIssue(ctx.deps, ctx.send), sendIssue(ctx.deps, ctx.send)]);
  assert.deepEqual(replies.map((r) => r.state).sort(), ["busy", "done"]);
  assert.equal(ctx.mailer.delivered.length, 20);
  assert.equal(ctx.mailer.perAddress().size, 20);
});

Deno.test("no subscribers is simply done", async () => {
  const ctx = await approvedDraft(0);
  assert.equal((await sendIssue(ctx.deps, ctx.send)).state, "done");
});

Deno.test("someone recorded since the history was read is skipped, not emailed", async () => {
  const ctx = await approvedDraft(3);
  const claim = ctx.store.claimSend.bind(ctx.store);
  ctx.store.claimSend = async (issueNumber, subscriberId, email) => {
    // The database's unique rule answering for a record written elsewhere.
    if (subscriberId === "sub-00002") await claim(issueNumber, subscriberId, email);
    return claim(issueNumber, subscriberId, email);
  };
  assert.equal((await sendIssue(ctx.deps, ctx.send)).state, "done");
  assert.deepEqual(ctx.mailer.calls.map((c) => c.to), [address(1), address(3)]);
});

// ── Failures ─────────────────────────────────────────────────────────

Deno.test("if a send cannot be recorded, nothing more is sent", async () => {
  const ctx = await approvedDraft(5);
  ctx.store.claimError = new Error("database unavailable");
  const reply = counts(await sendIssue(ctx.deps, ctx.send));
  assert.equal(reply.state, "progress");
  assert.deepEqual(reply.errors, ["record_failed"]);
  assert.equal(ctx.mailer.calls.length, 0);
  assert.equal(ctx.store.issues.get(49)?.send_lock_token, null);

  ctx.store.claimError = null;
  assert.equal((await sendIssue(ctx.deps, ctx.send)).state, "done");
  assert.equal(ctx.mailer.delivered.length, 5);
});

Deno.test("rate limited, then accepted: retried with the same key", async () => {
  const ctx = await approvedDraft(3);
  ctx.mailer.respond = (to, attempt) =>
    to === address(2) && attempt < 3 ? { name: "rate_limit_exceeded", statusCode: 429 } : null;
  const reply = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual([reply.state, reply.sent, reply.failed, reply.errors], ["done", 3, 0, []]);
  const keys = ctx.mailer.calls.filter((c) => c.to === address(2)).map((c) => c.key);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 1);
});

Deno.test("still rate limited after three tries: stop, and that person stays pending", async () => {
  const ctx = await approvedDraft(5);
  ctx.mailer.respond = () => ({ name: "rate_limit_exceeded", statusCode: 429 });
  const reply = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual([reply.state, reply.sent, reply.errors], ["progress", 0, ["rate_limit_exceeded"]]);
  assert.equal(ctx.mailer.calls.length, 3);
  assert.equal(ctx.store.sends.size, 0);
});

Deno.test("one refused address is dropped from the records and blocks nobody", async () => {
  const ctx = await approvedDraft(5);
  ctx.mailer.respond = (to) => (to === address(2) ? rejected : null);
  const reply = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual(
    [reply.state, reply.sent, reply.total, reply.failed, reply.errors],
    ["done", 4, 5, 1, ["validation_error"]],
  );
  assert.equal(ctx.mailer.calls.length, 5);
  assert.ok(!ctx.store.sends.has("49:sub-00002"));
  assert.equal(ctx.store.issues.get(49)?.status, "sent");
});

Deno.test("an account or quota refusal stops after one and keeps nobody recorded", async () => {
  const refusals = [
    { name: "daily_quota_exceeded", statusCode: 429 },
    { name: "monthly_quota_exceeded", statusCode: 429 },
    { name: "validation_error", statusCode: 403 },
    { name: "email_above_quota", statusCode: 403 },
    { name: "restricted_api_key", statusCode: 401 },
  ];
  for (const refusal of refusals) {
    const ctx = await approvedDraft(5);
    ctx.mailer.respond = () => refusal;
    const reply = counts(await sendIssue(ctx.deps, ctx.send));
    assert.deepEqual([reply.state, reply.sent, reply.failed, reply.errors], ["progress", 0, 0, [refusal.name]]);
    assert.equal(ctx.mailer.calls.length, 1, refusal.name);
    assert.equal(ctx.store.sends.size, 0, refusal.name);
    assert.equal(ctx.store.issues.get(49)?.status, "sending");

    ctx.mailer.respond = () => null;
    assert.equal((await sendIssue(ctx.deps, ctx.send)).state, "done");
    assert.equal(ctx.mailer.delivered.length, 5);
  }
});

Deno.test("unknown outcome: same key three times, record kept, paused after two people", async () => {
  const unknowns = [
    { name: "application_error", statusCode: null },
    { name: "internal_server_error", statusCode: 500 },
    { name: "concurrent_idempotent_requests", statusCode: 409 },
    { name: "invalid_idempotent_request", statusCode: 409 },
    "throw" as const,
  ];
  for (const unknown of unknowns) {
    const ctx = await approvedDraft(5);
    ctx.mailer.respond = () => unknown;
    const reply = counts(await sendIssue(ctx.deps, ctx.send));
    assert.deepEqual(
      [reply.state, reply.sent, reply.unconfirmed, reply.failed, reply.reason],
      ["paused", 2, 2, 0, "Two sends in a row could not be confirmed"],
    );
    assert.equal(ctx.mailer.calls.length, 6);
    assert.deepEqual(ctx.mailer.calls.map((c) => c.key), [
      ...Array(3).fill("tp-nl/49/sub-00001/lock-1"),
      ...Array(3).fill("tp-nl/49/sub-00002/lock-1"),
    ]);
    assert.equal(ctx.store.sends.size, 2);

    // "Try again" skips the two that may have gone out.
    ctx.mailer.respond = () => null;
    assert.equal((await sendIssue(ctx.deps, ctx.send)).state, "done");
    assert.deepEqual(ctx.mailer.delivered.map((m) => m.to), [address(3), address(4), address(5)]);
  }
});

Deno.test("unknown once then accepted counts as sent", async () => {
  const ctx = await approvedDraft(2);
  ctx.mailer.respond = (_to, attempt) => (attempt === 1 ? "throw" : null);
  const reply = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual([reply.state, reply.sent, reply.unconfirmed], ["done", 2, 0]);
});

Deno.test("unknown once then refused is still treated as possibly sent", async () => {
  const ctx = await approvedDraft(3);
  ctx.mailer.respond = (to, attempt) => (to !== address(1) ? null : attempt === 1 ? "throw" : rejected);
  const reply = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual([reply.state, reply.sent, reply.unconfirmed, reply.failed], ["done", 3, 1, 0]);
  assert.ok(ctx.store.sends.has("49:sub-00001"));
  assert.equal(ctx.mailer.calls.filter((c) => c.to === address(1)).length, 2);
});

Deno.test("a crash right after a send never emails that person again", async () => {
  const ctx = await approvedDraft(4);
  const sleep = ctx.deps.sleep;
  // The function dies after the first email, before it can release its lock.
  ctx.deps.sleep = async () => {
    throw new Error("process killed");
  };
  ctx.store.releaseLockError = new Error("process killed");
  const quiet = console.error;
  console.error = () => {};
  try {
    await assert.rejects(() => sendIssue(ctx.deps, ctx.send), /process killed/);
  } finally {
    console.error = quiet;
  }
  ctx.deps.sleep = sleep;
  ctx.store.releaseLockError = null;
  assert.equal(ctx.mailer.delivered.length, 1);

  ctx.clock.t += 60_000;
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), { state: "busy" });
  ctx.clock.t += LEASE_MS;
  assert.equal((await sendIssue(ctx.deps, ctx.send)).state, "done");
  assert.equal(ctx.mailer.delivered.length, 4);
  assert.equal(ctx.mailer.perAddress().get(address(1)), 1);
  assert.equal(ctx.mailer.perAddress().size, 4);
});

Deno.test("an edit after a partial send stops the rest", async () => {
  const ctx = await approvedDraft(10);
  ctx.mailer.latency = 40_000;
  const first = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual([first.state, first.sent, first.total], ["progress", 3, 10]);
  const publishedAt = ctx.store.issues.get(49)!.published_at;

  ctx.store.issues.get(49)!.markdown = WRITER_ISSUE.replace("Jazz on the Lawn", "Jazz on the Roof");
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), { state: "changed" });
  assert.equal(ctx.mailer.delivered.length, 3);
  assert.equal(ctx.store.issues.get(49)!.published_markdown, WRITER_ISSUE);
  assert.equal(ctx.store.issues.get(49)!.published_at, publishedAt);
});

Deno.test("a later call keeps the first publication time", async () => {
  const ctx = await approvedDraft(5);
  ctx.mailer.latency = 40_000;
  await sendIssue(ctx.deps, ctx.send);
  const publishedAt = ctx.store.issues.get(49)!.published_at;
  ctx.clock.t += 5 * 60_000;
  await sendIssue(ctx.deps, ctx.send);
  assert.equal(ctx.store.issues.get(49)!.published_at, publishedAt);
});

Deno.test("ten refusals in a row end the call", async () => {
  const ctx = await approvedDraft(30);
  ctx.mailer.respond = () => rejected;
  const reply = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual([reply.state, reply.sent, reply.failed], ["progress", 0, 10]);
  assert.equal(ctx.mailer.calls.length, 10);
  assert.equal(ctx.store.sends.size, 0);
  assert.equal(ctx.store.issues.get(49)?.status, "sending");
});

Deno.test("if every address is refused the issue is not marked sent", async () => {
  const ctx = await approvedDraft(3);
  ctx.mailer.respond = () => rejected;
  const reply = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual([reply.state, reply.sent, reply.failed], ["progress", 0, 3]);
  assert.equal(ctx.store.issues.get(49)?.status, "sending");
});

Deno.test("addresses refused in an earlier call do not block the people after them", async () => {
  const ctx = await approvedDraft(40);
  // Twelve refused addresses, spread out among the first 24 people.
  const refused = new Set(Array.from({ length: 12 }, (_, i) => address(2 * i + 1)));
  ctx.mailer.respond = (to) => (refused.has(to) ? rejected : null);
  ctx.mailer.latency = 3650; // 24 people fit in the first call

  const first = counts(await sendIssue(ctx.deps, ctx.send));
  assert.deepEqual([first.state, first.sent, first.failed], ["progress", 12, 12]);

  for (let i = 0; i < 4; i++) {
    ctx.clock.t += 5 * 60_000;
    await sendIssue(ctx.deps, ctx.send);
  }
  assert.equal(ctx.mailer.perAddress().size, 28, "everyone who can receive it did");
  assert.ok([...ctx.mailer.perAddress().values()].every((n) => n === 1));
});

Deno.test("no reply ever contains an address", async () => {
  const replies: unknown[] = [];
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const answer of [rejected, "throw" as const, { name: "bad address person00001@example.com", statusCode: 422 }]) {
      const ctx = await approvedDraft(3);
      ctx.mailer.respond = () => answer;
      replies.push(await sendIssue(ctx.deps, ctx.send));
      replies.push(await sendIssue(ctx.deps, ctx.send));
    }
    const ctx = await approvedDraft(3);
    ctx.store.claimError = new Error(`duplicate key (person00001@example.com)`);
    replies.push(await sendIssue(ctx.deps, ctx.send));
  } finally {
    console.error = quiet;
  }
  assert.ok(replies.length >= 7);
  for (const reply of replies) assert.ok(!JSON.stringify(reply).includes("@"), JSON.stringify(reply));
});
