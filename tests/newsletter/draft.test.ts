// Saving the writer's draft, and what HQ pulls for approval.
import assert from "node:assert/strict";
import { currentDraft, sendIssue, sendTest, submitDraft } from "../../site/lib/newsletter-engine.ts";
import { approvedDraft, setup, SITE, WRITER_ISSUE } from "./helpers.ts";

const WEDNESDAY = Date.parse("2026-12-02T10:17:00Z");
const EDITED = WRITER_ISSUE.replace("Jazz on the Lawn", "Jazz on the Roof");

function writer() {
  const ctx = setup();
  ctx.clock.t = WEDNESDAY;
  const submit = (issueDate: unknown, markdown: unknown = WRITER_ISSUE, replace = false) =>
    submitDraft(ctx.deps, { issueDate, markdown, replace });
  return { ...ctx, submit };
}

Deno.test("the first number is 49, after sends for issues up to 48", async () => {
  const { store, submit } = writer();
  store.sends.set("48:old", { issue_number: 48, subscriber_id: "old", email_address: "old@example.com" });
  assert.deepEqual(await submit("2026-12-04"), { status: 200, body: { ok: true, number: 49, result: "created" } });
  assert.equal(store.issues.get(49)?.status, "draft");
  assert.equal(store.issues.get(49)?.published_at, null);
});

Deno.test("never below 49, and always past any number already used", async () => {
  const empty = writer();
  assert.equal((await empty.submit("2026-12-04")).body && empty.store.issues.has(49), true);

  const low = writer();
  low.store.sends.set("12:x", { issue_number: 12, subscriber_id: "x", email_address: "x@example.com" });
  await low.submit("2026-12-04");
  assert.deepEqual([...low.store.issues.keys()], [49]);

  const high = writer();
  high.store.sends.set("55:x", { issue_number: 55, subscriber_id: "x", email_address: "x@example.com" });
  await high.submit("2026-12-04");
  assert.deepEqual([...high.store.issues.keys()], [56]);
});

Deno.test("a scheduled rerun keeps the waiting draft", async () => {
  const { store, submit } = writer();
  await submit("2026-12-04");
  assert.deepEqual(await submit("2026-12-04", EDITED), { status: 200, body: { ok: true, number: 49, result: "kept" } });
  assert.equal(store.issues.get(49)?.markdown, WRITER_ISSUE);
});

Deno.test("a manual rerun replaces it", async () => {
  const { store, submit } = writer();
  await submit("2026-12-04");
  assert.deepEqual(await submit("2026-12-04", EDITED, true), {
    status: 200,
    body: { ok: true, number: 49, result: "replaced" },
  });
  assert.equal(store.issues.get(49)?.markdown, EDITED);
  assert.equal(store.issues.size, 1);
});

Deno.test("next week's draft takes over an unapproved one and keeps its number", async () => {
  const { store, clock, submit } = writer();
  await submit("2026-12-04");
  clock.t += 7 * 24 * 60 * 60 * 1000;
  // Even a scheduled run does this: it is a different week.
  assert.deepEqual(await submit("2026-12-11", EDITED), {
    status: 200,
    body: { ok: true, number: 49, result: "replaced" },
  });
  assert.equal(store.issues.size, 1);
  assert.equal(store.issues.get(49)?.issue_date, "2026-12-11");
  assert.equal(store.issues.get(49)?.markdown, EDITED);
});

Deno.test("a published date is refused, and the next date gets the next number", async () => {
  for (const status of ["sending", "sent"] as const) {
    const { store, submit } = writer();
    store.addRow(49, "2026-12-04", WRITER_ISSUE, { status });
    for (const replace of [false, true]) {
      assert.equal((await submit("2026-12-04", EDITED, replace)).status, 409, status);
    }
    assert.equal(store.issues.get(49)?.markdown, WRITER_ISSUE);
    assert.deepEqual(await submit("2026-12-11"), { status: 200, body: { ok: true, number: 50, result: "created" } });
  }
});

Deno.test("a draft that a send has locked is not changed", async () => {
  const { store, clock, submit } = writer();
  store.addRow(49, "2026-12-04", WRITER_ISSUE, {
    send_lock_token: "busy",
    send_lock_until: new Date(clock.t + 60_000).toISOString(),
  });
  assert.equal((await submit("2026-12-04", EDITED, true)).status, 409);
  assert.equal((await submit("2026-12-11", EDITED)).status, 409);
  assert.equal(store.issues.get(49)?.markdown, WRITER_ISSUE);
  assert.equal(store.issues.size, 1);
});

Deno.test("a thin or wrong draft is refused and nothing is saved", async () => {
  const without = (start: string, end: string) => {
    const from = WRITER_ISSUE.indexOf(start);
    return WRITER_ISSUE.slice(0, from) + WRITER_ISSUE.slice(WRITER_ISSUE.indexOf(end, from));
  };
  const bad: [string, unknown, unknown][] = [
    ["no glance list", "2026-12-04", without("### This Week at a Glance", "### 🌤️")],
    // The parser also accepts a later plain paragraph as the greeting, so the
    // closing one has to go too.
    ["no greeting", "2026-12-04", without("Tampa's got a lot going on", "### 💡 Pro Tip").replace(/That's the week.*\n/, "")],
    ["no date range", "2026-12-04", WRITER_ISSUE.replace("### December 04th to December 10th, 2026\n", "")],
    ["not an issue", "2026-12-04", `# Something else\n${WRITER_ISSUE}`],
    ["empty", "2026-12-04", ""],
    ["too long", "2026-12-04", WRITER_ISSUE + "x".repeat(100_000)],
    ["markdown not text", "2026-12-04", { a: 1 }],
    ["date not text", 20261204, WRITER_ISSUE],
    ["date badly written", "12/04/2026", WRITER_ISSUE],
    ["date that does not exist", "2026-11-31", WRITER_ISSUE],
    ["date long past", "2026-11-30", WRITER_ISSUE],
    ["date too far ahead", "2026-12-13", WRITER_ISSUE],
  ];
  for (const [name, issueDate, markdown] of bad) {
    const { store, submit } = writer();
    const reply = await submit(issueDate, markdown);
    assert.equal(reply.status, 400, name);
    assert.equal(store.issues.size, 0, name);
    assert.ok(!JSON.stringify(reply).includes("Riverwalk"), `${name} echoed the content`);
  }
});

Deno.test("yesterday and ten days ahead are the edges that pass", async () => {
  for (const issueDate of ["2026-12-01", "2026-12-12"]) {
    const { submit } = writer();
    assert.equal((await submit(issueDate)).status, 200, issueDate);
  }
});

Deno.test("what HQ pulls", async () => {
  const { store, deps, submit, clock } = writer();
  assert.equal(await currentDraft(deps), null);

  store.addSubscribers(355);
  store.subscribers[0].status = "unsubscribed";
  await submit("2026-12-04");
  const draft = await currentDraft(deps);
  assert.ok(draft);
  assert.deepEqual(Object.keys(draft).sort(), [
    "expires_at", "hash", "html", "id", "number", "online", "preheader", "proposed_at", "recipients", "sent", "subject",
  ]);
  assert.deepEqual([draft.online, draft.sent], [false, 0]);
  assert.equal(draft.id, "web-49");
  assert.equal(draft.number, 49);
  assert.equal(draft.subject, "Issue #49");
  assert.equal(draft.preheader, "December 04th to December 10th, 2026");
  assert.match(draft.html, /^<!DOCTYPE html>/i);
  assert.equal(draft.proposed_at, Date.parse("2026-12-03T13:00:00Z"));
  assert.equal(draft.expires_at, Date.parse("2026-12-07T05:00:00Z"));
  assert.equal(draft.recipients, 354);
  // Counts only: no subscriber's address or token goes to HQ.
  assert.ok(!JSON.stringify(draft).includes("@example.com"));
  assert.ok(!JSON.stringify(draft).includes("token-0"));

  // The subscriber count is not part of what was approved.
  store.addSubscribers(10, 1000);
  assert.equal((await currentDraft(deps))?.hash, draft.hash);

  clock.t = draft.expires_at;
  assert.ok(await currentDraft(deps));
  clock.t = draft.expires_at + 1;
  assert.equal(await currentDraft(deps), null);
});

// HQ has to know this, or a changed draft looks like one that never went out.
Deno.test("a part-sent issue is pulled as online, with how many already have it", async () => {
  const ctx = await approvedDraft(10);
  ctx.mailer.latency = 40_000; // three emails fit in one call
  await sendIssue(ctx.deps, ctx.send);
  ctx.store.issues.get(49)!.markdown = EDITED;
  const draft = await currentDraft(ctx.deps);
  assert.ok(draft);
  assert.deepEqual([draft.online, draft.sent, draft.recipients], [true, 3, 10]);
  assert.notEqual(draft.hash, ctx.send.hash);
  assert.ok(!JSON.stringify(draft).includes("@example.com"));
});

Deno.test("an issue that went online but reached nobody says so", async () => {
  const ctx = await approvedDraft(4);
  ctx.mailer.respond = () => ({ name: "daily_quota_exceeded", statusCode: 429 });
  const quiet = console.error;
  console.error = () => {};
  try {
    await sendIssue(ctx.deps, ctx.send);
  } finally {
    console.error = quiet;
  }
  const draft = await currentDraft(ctx.deps);
  assert.deepEqual([draft?.online, draft?.sent], [true, 0]);
});

Deno.test("the highest unsent issue is the one offered, and a sent one never is", async () => {
  const { store, deps } = writer();
  store.addRow(49, "2026-12-04", WRITER_ISSUE, { status: "sent" });
  assert.equal(await currentDraft(deps), null);
  store.addRow(50, "2026-12-11", EDITED);
  assert.equal((await currentDraft(deps))?.id, "web-50");
});

Deno.test("pulling and testing never publish, record or email a subscriber", async () => {
  const { store, mailer, deps, send } = await approvedDraft(5);
  assert.ok(await currentDraft(deps));
  assert.deepEqual(await sendTest(deps, { id: send.id, to: "founder@example.org" }), { state: "tested" });

  assert.equal(mailer.calls.length, 1);
  const [mail] = mailer.calls;
  assert.equal(mail.to, "founder@example.org");
  assert.equal(mail.subject, "[TEST] Issue #49");
  assert.ok(mail.html.includes(`${SITE}/unsubscribe?token=test-preview-token`));
  assert.ok(mail.html.includes("?ref=sample-subscriber-id"));
  assert.ok(!mail.html.includes("token-0"));
  // The test mail is the clip: it has the big button, to the full issue with the sample token,
  // and it says that the button only works after approval. Nothing from late in the issue is in it.
  assert.ok(mail.html.includes("Read the Full Issue"));
  assert.ok(mail.html.includes(`${SITE}/api/auth/sub?token=test-preview-token&to=/newsletter/49/read`));
  assert.ok(mail.html.includes("TEST COPY: this button and every other link to the full issue open it only after you approve it. Until then they land on the archive page."));
  assert.ok(!mail.html.includes("Safety Harbor pier at sunset"));

  const row = store.issues.get(49)!;
  assert.equal(store.sends.size, 0);
  assert.equal(row.status, "draft");
  assert.equal(row.published_at, null);
  assert.equal(row.published_markdown, null);
  assert.equal(row.send_lock_token, null);
});

Deno.test("a real send is the clip with each subscriber's own link, and never says it is a test copy", async () => {
  const ctx = await approvedDraft(3);
  // A test copy was made first, as HQ does; it must not leave anything behind that a real mail picks up.
  assert.deepEqual(await sendTest(ctx.deps, { id: ctx.send.id, to: "founder@example.org" }), { state: "tested" });
  assert.ok(ctx.mailer.calls[0].html.includes("TEST COPY"));
  ctx.mailer.calls.length = 0;
  ctx.mailer.delivered.length = 0;
  // What HQ approved (the preview) has no test line either, so the approval does not depend on it.
  const draft = await currentDraft(ctx.deps);
  assert.ok(draft);
  assert.ok(!draft.html.includes("TEST COPY"));
  assert.equal(draft.hash, ctx.send.hash);

  assert.equal((await sendIssue(ctx.deps, ctx.send)).state, "done");
  assert.equal(ctx.mailer.delivered.length, 3);
  for (const mail of ctx.mailer.delivered) {
    assert.ok(mail.html.includes("Read the Full Issue"));
    assert.ok(!mail.html.includes("TEST COPY"), "a real mail says it is a test copy");
    assert.ok(!mail.html.includes("test-preview-token"));
    assert.ok(!mail.html.includes("lands on the archive page"));
  }
  assert.ok(ctx.mailer.delivered[0].html.includes(`${SITE}/api/auth/sub?token=token-00001&to=/newsletter/49/read`));
});

Deno.test("a test that cannot go out says why, without an address", async () => {
  const { mailer, deps, clock, send } = await approvedDraft(0);
  mailer.respond = () => ({ name: "validation_error", statusCode: 422 });
  assert.deepEqual(await sendTest(deps, { id: send.id, to: "x@example.org" }), {
    state: "refused",
    reason: "validation_error",
  });
  mailer.respond = () => "throw";
  assert.deepEqual(await sendTest(deps, { id: send.id, to: "x@example.org" }), { state: "refused", reason: "exception" });
  assert.deepEqual(await sendTest(deps, { id: "web-50", to: "x@example.org" }), { state: "refused", reason: "not_found" });
  clock.t = Date.parse("2026-12-08T00:00:00Z");
  assert.deepEqual(await sendTest(deps, { id: send.id, to: "x@example.org" }), { state: "refused", reason: "expired" });
});
