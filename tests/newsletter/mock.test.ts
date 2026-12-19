// A mock issue is a practice copy: HQ can preview it, send a test of it and
// approve it, but nothing about it ever reaches the subscriber list.
import assert from "node:assert/strict";
import { currentDraft, sendIssue, sendTest, submitDraft } from "../../site/lib/newsletter-engine.ts";
import { buildIssue, renderNewsletterHTML, renderPreview } from "../../site/lib/newsletter-email.ts";
import { isMockMarkdown, MOCK_MARKER, parseNewsletterMarkdown } from "../../site/lib/newsletter-parser.ts";
import { approvedDraft, FULL_ISSUE, setup, SITE, WRITER_ISSUE } from "./helpers.ts";

const MOCK_ISSUE = WRITER_ISSUE.replace("# Tampa Pulse\n", `# Tampa Pulse\n${MOCK_MARKER}. Practice copy.\n`);
const NOTHING_SENT = { state: "done", sent: 0, total: 0, failed: 0, unconfirmed: 0, errors: [] };

const email = (markdown: string) =>
  renderNewsletterHTML(parseNewsletterMarkdown(49, markdown), SITE, `${SITE}/unsubscribe?token=t`, 49, "t", "s", 0);

// A mock must never be able to read the list, send, or go online.
async function mockDraft(subscribers: number) {
  const ctx = await approvedDraft(subscribers, MOCK_ISSUE);
  ctx.store.activeSubscribers = async () => {
    throw new Error("the subscriber list was read for a mock issue");
  };
  return ctx;
}

function assertNobodyTouched(ctx: Awaited<ReturnType<typeof mockDraft>>) {
  const row = ctx.store.issues.get(49)!;
  assert.equal(ctx.mailer.calls.length, 0);
  assert.equal(ctx.store.sends.size, 0);
  assert.equal(row.published_at, null);
  assert.equal(row.published_markdown, null);
  assert.ok(!ctx.store.log.some((line) => line.startsWith("publish:")));
}

// ── What makes a mock ────────────────────────────────────────────────

Deno.test("only the header makes an issue a mock; the words further down are only text", () => {
  assert.notEqual(MOCK_ISSUE, WRITER_ISSUE);
  assert.equal(isMockMarkdown(MOCK_ISSUE), true);
  assert.equal(isMockMarkdown(MOCK_ISSUE.replace(/\n/g, "\r\n")), true);
  assert.equal(isMockMarkdown(WRITER_ISSUE), false);
  assert.equal(isMockMarkdown(FULL_ISSUE), false);
  // Below the first rule is the body of the issue, where event titles can say anything.
  assert.equal(isMockMarkdown(WRITER_ISSUE.replace("### 💡 Pro Tip", `${MOCK_MARKER}\n### 💡 Pro Tip`)), false);
  assert.equal(isMockMarkdown(WRITER_ISSUE.replace("Trust me on this one.", "A mock issue of a band.")), false);
  assert.equal(parseNewsletterMarkdown(49, WRITER_ISSUE).isMock, undefined);
  assert.equal(parseNewsletterMarkdown(49, FULL_ISSUE).isMock, undefined);
});

// A mistyped marker must still be a mock: the mistake would otherwise be a real send to the whole list.
const NEAR_MISSES = [
  "#### Mock Issue",
  "#### mock issue",
  "####MOCK ISSUE",
  "### MOCK ISSUE",
  "## MOCK  ISSUE",
  "MOCK ISSUE",
  "**MOCK ISSUE**",
  "<!-- MOCK ISSUE -->",
  "- #### MOCK ISSUE",
  "#### MOCK ISSUE",
  "#### MOCKISSUE",
  "   #### MOCK ISSUE   ",
];

Deno.test("a mistyped mock line in the header is still a mock", () => {
  for (const line of NEAR_MISSES) {
    const markdown = WRITER_ISSUE.replace("# Tampa Pulse\n", `# Tampa Pulse\n${line}\n`);
    assert.equal(isMockMarkdown(markdown), true, JSON.stringify(line));
    assert.equal(parseNewsletterMarkdown(49, markdown).title, "[MOCK] Issue #49", JSON.stringify(line));
  }
  // The mock line can sit anywhere in the header, including inside the date line.
  assert.equal(isMockMarkdown(WRITER_ISSUE.replace("### December", `### MOCK ISSUE December`)), true);
  assert.equal(isMockMarkdown(WRITER_ISSUE.replace("## The Bay, Simplified", "## The Bay, Simplified (mock issue)")), true);
});

Deno.test("approving any mistyped mock emails nobody", async () => {
  for (const line of NEAR_MISSES) {
    const ctx = await approvedDraft(5, WRITER_ISSUE.replace("# Tampa Pulse\n", `# Tampa Pulse\n${line}\n`));
    const reply = await sendIssue(ctx.deps, ctx.send);
    assert.deepEqual(reply, NOTHING_SENT, JSON.stringify(line));
    assert.equal(ctx.mailer.calls.length, 0, JSON.stringify(line));
    assert.equal(ctx.store.issues.get(49)!.published_at, null, JSON.stringify(line));
  }
});

Deno.test("the mock line changes only the subject and the mock flag", () => {
  const real = parseNewsletterMarkdown(49, WRITER_ISSUE);
  const mock = parseNewsletterMarkdown(49, MOCK_ISSUE);
  assert.equal(mock.isMock, true);
  assert.equal(mock.title, "[MOCK] Issue #49");
  assert.equal(real.title, "Issue #49");
  const { title: _a, isMock: _b, ...mockRest } = mock;
  const { title: _c, isMock: _d, ...realRest } = real;
  assert.deepEqual(mockRest, realRest);
});

Deno.test("a mock says so in the email, the preview and the subject, and a real issue does not", async () => {
  assert.match(email(MOCK_ISSUE), /MOCK ISSUE\. A practice copy/);
  assert.doesNotMatch(email(WRITER_ISSUE), /MOCK/);
  assert.doesNotMatch(email(FULL_ISSUE), /MOCK/);

  const built = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown: MOCK_ISSUE }, SITE);
  assert.equal(built.subject, "[MOCK] Issue #49");
  assert.match(built.previewHtml, /MOCK ISSUE, practice only/);
  assert.match(built.previewHtml, /nobody on the list is emailed/);
  assert.doesNotMatch(built.previewHtml, /emails each subscriber a short clip/);

  const real = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown: WRITER_ISSUE }, SITE);
  assert.equal(real.subject, "Issue #49");
  assert.doesNotMatch(real.previewHtml, /MOCK/);
  assert.match(real.previewHtml, /emails each subscriber a short clip of it with a Read the Full Issue button/);
  assert.notEqual(built.hash, real.hash);

  // buildIssue adds one thing to what the parser reads: the goodbye the issue wrote.
  const closer = "That's the week, Tampa. Stop reading, start going. I'll be back Thursday with more.\n\nMarv 🚀";
  const read = { ...parseNewsletterMarkdown(49, MOCK_ISSUE), closer };
  const preview = renderPreview(read, SITE, { number: 49, issueDate: "2026-12-04" });
  assert.equal(preview, built.previewHtml);
});

Deno.test("a mock's clip and its full issue both say it is a practice copy, and its preview does not promise a page", async () => {
  const built = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown: MOCK_ISSUE }, SITE);
  // At the very top of the email that goes out, and again at the top of the full issue under it.
  assert.equal(built.previewHtml.split("MOCK ISSUE. A practice copy").length - 1, 2);
  assert.ok(email(MOCK_ISSUE).indexOf("MOCK ISSUE. A practice copy") < email(MOCK_ISSUE).indexOf("Tampa Pulse"));
  // A mock is never put online, and the preview does not say its links open a page.
  assert.match(built.previewHtml, /a mock is never put online/);
  assert.doesNotMatch(built.previewHtml, /open the whole issue in the reader's browser/);
  assert.doesNotMatch(built.previewHtml, /gets this same text in this same bold layout/);
  assert.doesNotMatch(built.previewHtml, /readers get this same layout in their browser/);
  assert.match(built.previewHtml, /Full text of Issue #49 \(a mock is never put online\)/);
  // A real issue's preview says the opposite, and says one thing about when it goes online.
  const real = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown: WRITER_ISSUE }, SITE);
  assert.match(real.previewHtml, /open the whole issue in the reader's browser, in the same bold layout as the email, at \/newsletter\/49\/read\. A subscriber can read it there once the issue is approved and goes online at the time you pick/);
  assert.match(real.previewHtml, /gets this same text in this same bold layout/);
  assert.match(real.previewHtml, /Full text of Issue #49 \(readers get this same layout in their browser\)/);
  // The old, untrue description of the button is gone.
  assert.doesNotMatch(real.previewHtml, /plainer|in its own layout/);
  assert.doesNotMatch(real.previewHtml, /goes online when you approve/);
  assert.doesNotMatch(real.previewHtml, /a mock is never put online/);
});

// ── Nothing reaches the list ─────────────────────────────────────────

Deno.test("approving a mock emails nobody, reads no list and puts nothing online", async () => {
  const ctx = await mockDraft(2500);
  const reply = await sendIssue(ctx.deps, ctx.send);
  assert.deepEqual(reply, NOTHING_SENT);
  assertNobodyTouched(ctx);

  // It still ends the way a real send does, so HQ and the website agree.
  const row = ctx.store.issues.get(49)!;
  assert.equal(row.status, "sent");
  assert.ok(row.sent_at);
  assert.equal(row.send_lock_token, null);
});

Deno.test("HQ asking again after a mock is done changes nothing", async () => {
  const ctx = await mockDraft(10);
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), NOTHING_SENT);
  ctx.clock.t += 5 * 60_000;
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), NOTHING_SENT);
  assertNobodyTouched(ctx);
});

Deno.test("a mock approved with a wrong hash, or after the window, stays a draft", async () => {
  const wrong = await mockDraft(10);
  assert.deepEqual(await sendIssue(wrong.deps, { ...wrong.send, hash: "0".repeat(64) }), { state: "changed" });
  assert.equal(wrong.store.issues.get(49)!.status, "draft");
  assertNobodyTouched(wrong);

  const late = await mockDraft(10);
  late.clock.t = Date.parse("2026-12-07T05:00:01Z");
  assert.deepEqual(await sendIssue(late.deps, late.send), { state: "refused", reason: "expired" });
  assert.equal(late.store.issues.get(49)!.status, "draft");
  assertNobodyTouched(late);
});

Deno.test("a mock cannot be sent by dressing a real issue's id or hash as it", async () => {
  // Same number, but the stored text is real: the real hash is needed, and then it is a real send.
  const ctx = await approvedDraft(3);
  const mockHash = (await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown: MOCK_ISSUE }, SITE)).hash;
  assert.deepEqual(await sendIssue(ctx.deps, { ...ctx.send, hash: mockHash }), { state: "changed" });
  assert.equal(ctx.mailer.calls.length, 0);
});

Deno.test("Send a test works on a mock and says so", async () => {
  const ctx = await mockDraft(10);
  assert.deepEqual(await sendTest(ctx.deps, { id: "web-49", to: "founder@example.org" }), { state: "tested" });
  assert.equal(ctx.mailer.calls.length, 1);
  assert.equal(ctx.mailer.calls[0].to, "founder@example.org");
  assert.equal(ctx.mailer.calls[0].subject, "[TEST] [MOCK] Issue #49");
  assert.match(ctx.mailer.calls[0].html, /MOCK ISSUE\. A practice copy/);
  // A test copy of a mock says what its button does: nothing, because a mock is never put online.
  assert.match(ctx.mailer.calls[0].html, /TEST COPY: this is a practice issue and is never put online, so this button will not open it\./);
  assert.doesNotMatch(ctx.mailer.calls[0].html, /only after you approve it/);
  assert.equal(ctx.store.sends.size, 0);
  assert.equal(ctx.store.issues.get(49)!.status, "draft");
});

Deno.test("HQ is told a mock goes to nobody, and a real draft still goes to the list", async () => {
  const mock = await approvedDraft(40, MOCK_ISSUE);
  const draft = await currentDraft(mock.deps);
  assert.equal(draft?.id, "web-49");
  assert.equal(draft?.subject, "[MOCK] Issue #49");
  assert.equal(draft?.recipients, 0);
  assert.equal(draft?.online, false);
  assert.equal(draft?.sent, 0);
  assert.match(draft?.html ?? "", /MOCK ISSUE, practice only/);

  const real = await approvedDraft(40);
  const realDraft = await currentDraft(real.deps);
  assert.equal(realDraft?.subject, "Issue #49");
  assert.equal(realDraft?.recipients, 40);
});

// ── The weekly writer and a mock ─────────────────────────────────────

Deno.test("the writer cannot hand in a mock", async () => {
  const { deps, store } = setup();
  const reply = await submitDraft(deps, { issueDate: "2026-12-04", markdown: MOCK_ISSUE, replace: true });
  assert.deepEqual(reply, { status: 400, body: { error: "markdown is a mock issue" } });
  assert.equal(store.issues.size, 0);
});

Deno.test("a waiting mock never holds a real week's place, even on the same date", async () => {
  const ctx = await approvedDraft(5, MOCK_ISSUE);
  const reply = await submitDraft(ctx.deps, { issueDate: "2026-12-04", markdown: WRITER_ISSUE, replace: false });
  assert.deepEqual(reply, { status: 200, body: { ok: true, number: 49, result: "replaced" } });
  assert.equal(ctx.store.issues.get(49)!.markdown, WRITER_ISSUE);
  assert.equal(ctx.store.issues.size, 1);
});

Deno.test("a waiting mock on another date is replaced by the real draft and keeps its number", async () => {
  const ctx = setup();
  ctx.store.addRow(49, "2026-12-11", MOCK_ISSUE);
  const reply = await submitDraft(ctx.deps, { issueDate: "2026-12-04", markdown: WRITER_ISSUE, replace: false });
  assert.deepEqual(reply, { status: 200, body: { ok: true, number: 49, result: "replaced" } });
  assert.equal(ctx.store.issues.get(49)!.issue_date, "2026-12-04");
  assert.equal(ctx.store.issues.get(49)!.markdown, WRITER_ISSUE);
});

Deno.test("once the mock is replaced, the real issue is a real send to everyone", async () => {
  const ctx = await mockDraft(7);
  const staleApproval = ctx.send;
  const reply = await submitDraft(ctx.deps, { issueDate: "2026-12-04", markdown: WRITER_ISSUE, replace: false });
  assert.equal(reply.status, 200);

  // An approval given to the mock does not carry over to the real text.
  assert.deepEqual(await sendIssue(ctx.deps, staleApproval), { state: "changed" });
  assert.equal(ctx.mailer.calls.length, 0);

  ctx.store.activeSubscribers = ctx.store.constructor.prototype.activeSubscribers;
  const { hash } = await buildIssue(ctx.store.issues.get(49)!, SITE);
  const done = await sendIssue(ctx.deps, { ...staleApproval, hash });
  assert.deepEqual(done, { state: "done", sent: 7, total: 7, failed: 0, unconfirmed: 0, errors: [] });
  assert.equal(ctx.mailer.delivered.length, 7);
  assert.equal(ctx.store.issues.get(49)!.status, "sent");
  assert.equal(ctx.store.issues.get(49)!.published_markdown, WRITER_ISSUE);
});

Deno.test("a mock that was rehearsed uses up its number, so the next real draft is 50", async () => {
  const ctx = await mockDraft(5);
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), NOTHING_SENT);
  const reply = await submitDraft(ctx.deps, { issueDate: "2026-12-05", markdown: WRITER_ISSUE, replace: false });
  assert.deepEqual(reply, { status: 200, body: { ok: true, number: 50, result: "created" } });
  assert.equal(ctx.store.issues.get(50)!.status, "draft");
  assert.equal(ctx.store.issues.get(49)!.status, "sent");
});

Deno.test("a rehearsed mock keeps its date for good, so a mock must never use a date the writer produces", async () => {
  // The writer's date is always a Friday. A rehearsed mock dated on one blocks that week's real issue
  // (a 409 from the draft route, for the scheduled run and for a manual one). Give the mock another day.
  const ctx = await mockDraft(5);
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), NOTHING_SENT);
  for (const replace of [false, true]) {
    const reply = await submitDraft(ctx.deps, { issueDate: "2026-12-04", markdown: WRITER_ISSUE, replace });
    assert.deepEqual(reply, { status: 409, body: { error: "That date is already published" } });
  }
  // On a date that is not the mock's, the next real issue is created as normal.
  const other = await submitDraft(ctx.deps, { issueDate: "2026-12-05", markdown: WRITER_ISSUE, replace: true });
  assert.deepEqual(other, { status: 200, body: { ok: true, number: 50, result: "created" } });
});

Deno.test("if the website cannot mark a mock sent, the answer is busy and nobody is touched", async () => {
  const ctx = await mockDraft(5);
  ctx.store.markSent = async () => false;
  assert.deepEqual(await sendIssue(ctx.deps, ctx.send), { state: "busy" });
  assertNobodyTouched(ctx);
  assert.equal(ctx.store.issues.get(49)!.status, "draft");
});

Deno.test("the mock's preview says what approving does to the issue number", async () => {
  const built = await buildIssue({ issue_number: 49, issue_date: "2026-12-04", markdown: MOCK_ISSUE }, SITE);
  assert.match(built.previewHtml, /uses up issue number 49, so the next real issue would be #50/);
  assert.match(built.previewHtml, /Preview, Send a test and Skip do not/);
});
