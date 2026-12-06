// The public forms cannot be used to send someone words of your choosing, or to
// keep sending them mail. Dinner Club is closed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addSubscriber, clock, db, HOUR, logged, mail, post, reset, SITE, START } from "./helpers.ts";
import { POST as subscribe } from "../../site/app/api/subscribe/route.ts";
import { POST as sponsor } from "../../site/app/api/sponsor-inquiry/route.ts";
import { POST as dinnerClub } from "../../site/app/api/dinner-club/route.ts";

const PLANTED = ["Claim your prize", "call 8135550100", "evil.example"];
const NASTY = "Claim your prize, call 8135550100 <a href=//evil.example>now</a>";
const clean = (m: { subject: string; html: string }) => {
  for (const words of PLANTED) {
    assert.ok(!(m.subject + m.html).toLowerCase().includes(words.toLowerCase()), `typed text in the email: ${words}`);
  }
};
const GUIDES = ["events-guide.pdf", "neighborhoods.pdf", "first-timer.pdf"];

// ── Welcome email ──────────────────────────────────────────────────────────
for (const source of [undefined, "join", "black-mask", "Claim your prize", NASTY, "__proto__", "constructor"]) {
  Deno.test(`welcome email with source ${JSON.stringify(source) ?? "none"}: the 3 guides, no typed text`, async () => {
    reset();
    await post(subscribe, { email: "new@example.com", source });
    assert.equal(mail.sent.length, 1);
    const [welcome] = mail.sent;
    assert.equal(welcome.to, "new@example.com");
    for (const guide of GUIDES) assert.ok(welcome.html.includes(`${SITE}/${guide}`), guide);
    clean(welcome);
    assert.ok(!/__proto__|constructor|\[object|function/.test(welcome.subject + welcome.html));
    if (source === "black-mask") assert.match(welcome.html, /The next Black Mask Social is coming/);
    else if (source && source !== "join") assert.match(welcome.html, /The next event is coming/);
    else assert.match(welcome.html, /Welcome to the Pulse/);
  });
}

// ── "You're already on the list" ───────────────────────────────────────────
Deno.test("already on the list: one email per address in 24 hours, with no typed text", async () => {
  reset();
  addSubscriber("member@example.com");
  for (const source of [NASTY, "Claim your prize", "black-mask", "Black Mask Social"]) {
    const { result, log } = await logged(() => post(subscribe, { email: "Member@Example.com", source }));
    assert.equal(result.status, 200);
    assert.equal(log, "");
  }
  clock.t = START + 23 * HOUR;
  await post(subscribe, { email: "member@example.com", source: "black-mask" });
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0].to, "member@example.com");
  assert.match(mail.sent[0].subject, /we'll hit you when the next event drops/);
  clean(mail.sent[0]);

  clock.t = START + 25 * HOUR;
  await post(subscribe, { email: "member@example.com", source: "black-mask" });
  assert.equal(mail.sent.length, 2);
  assert.match(mail.sent[1].subject, /when Black Mask Social drops/);
});

Deno.test("each address has its own 24 hours", async () => {
  reset();
  addSubscriber("one@example.com");
  addSubscriber("two@example.com");
  await post(subscribe, { email: "one@example.com", source: "black-mask" });
  await post(subscribe, { email: "two@example.com", source: "black-mask" });
  assert.deepEqual(mail.sent.map((m) => m.to), ["one@example.com", "two@example.com"]);
});

// ── Sponsor inquiry ────────────────────────────────────────────────────────
const OWNERS = "owners@example.com";
const inquiry = (extra: Record<string, unknown> = {}) => ({
  name: "Claim your prize",
  business: "call 8135550100",
  email: "Typed@Example.com",
  package: "evil.example",
  message: NASTY,
  ...extra,
});

Deno.test("the sponsor confirmation holds nothing typed and goes once in 24 hours", async () => {
  reset();
  Deno.env.set("SPONSOR_NOTIFY_EMAIL", OWNERS);
  for (const extra of [{}, { name: "Someone Else", message: "another" }, { email: "typed@example.com" }]) {
    const { result, log } = await logged(() => post(sponsor, inquiry(extra)));
    assert.deepEqual(result, { status: 200, body: { success: true } });
    assert.equal(log, "");
  }
  const confirmations = mail.to("typed@example.com");
  assert.equal(confirmations.length, 1);
  clean(confirmations[0]);
  assert.ok(!confirmations[0].html.includes("Someone Else"));
  // Every inquiry is still saved and passed to the owners.
  assert.equal(db.rows("sponsor_inquiries").length, 3);
  assert.equal(mail.to(OWNERS).length, 3);

  clock.t = START + 25 * HOUR;
  await post(sponsor, inquiry());
  assert.equal(mail.to("typed@example.com").length, 2);
});

Deno.test("the owners' notification keeps the details, escaped", async () => {
  reset();
  Deno.env.set("SPONSOR_NOTIFY_EMAIL", OWNERS);
  await post(sponsor, inquiry({ name: "<b>Pat</b>", email: "pat&co=1@example.com" }));
  const [note] = mail.to(OWNERS);
  assert.ok(note.html.includes("&lt;b&gt;Pat&lt;&#x2F;b&gt;"));
  assert.ok(note.html.includes("call 8135550100"));
  assert.ok(note.html.includes("evil.example"));
  assert.ok(note.html.includes("Claim your prize"));
  assert.ok(!note.html.includes("<a href=//evil"));
  assert.ok(note.html.includes("pat&amp;co&#x3D;1@example.com"));
  assert.ok(!note.html.includes("pat&co=1@example.com"));
  assert.equal(mail.to("pat&co=1@example.com").length, 1, "the confirmation goes to the unescaped address");
});

Deno.test("a 409 from Resend is not shown to the person asking about sponsorship", async () => {
  for (const name of ["invalid_idempotent_request", "concurrent_idempotent_requests"]) {
    reset();
    mail.refuse = () => ({ name, statusCode: 409 });
    const { result, log } = await logged(() => post(sponsor, inquiry()));
    assert.deepEqual(result, { status: 200, body: { success: true } });
    assert.equal(log, "");
  }
});

// ── Dinner Club ────────────────────────────────────────────────────────────
Deno.test("Dinner Club saves nothing and sends nothing", async () => {
  reset();
  addSubscriber("member@example.com");
  for (const body of [{ email: "member@example.com", firstName: "A" }, { email: "anyone@example.com" }, {}]) {
    const reply = await post(dinnerClub, body);
    assert.equal(reply.status, 410);
    assert.match(reply.body.error, /closed/i);
  }
  assert.deepEqual(db.writes, []);
  assert.equal(mail.requests.length, 0);
});

Deno.test("the Dinner Club page says signups are closed and offers no form", () => {
  const page = readFileSync(new URL("../../site/app/dinner-club/page.tsx", import.meta.url), "utf-8");
  assert.match(page, />Signups are closed</);
  assert.ok(!/<DinnerClubForm|Next dinner|Save your seat/.test(page));
});
