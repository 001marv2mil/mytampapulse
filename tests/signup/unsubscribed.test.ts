// Typing an address into a signup form never subscribes someone who unsubscribed.
import assert from "node:assert/strict";
import { addSubscriber, clock, db, HOUR, logged, mail, post, reset, SITE, START } from "./helpers.ts";
import { POST as subscribe } from "../../site/app/api/subscribe/route.ts";

const GONE = "jo@example.com";
const rows = () => db.rows("subscribers");

Deno.test("typing an unsubscribed address changes nothing and asks them by email", async () => {
  reset();
  const jo = addSubscriber(GONE, { status: "unsubscribed" });

  const reply = await post(subscribe, { email: GONE });

  assert.deepEqual(reply, { status: 200, body: { success: true, ref: jo.id } });
  assert.equal(jo.status, "unsubscribed");
  assert.equal(rows().length, 1);
  assert.deepEqual(db.writes, []);
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0].to, GONE);
  assert.match(mail.sent[0].subject, /confirm/i);
  assert.ok(mail.sent[0].html.includes(`${SITE}/resubscribe?t=`));
  // The unsubscribe token must not be what brings someone back, so it is not here.
  assert.ok(!mail.sent[0].html.includes(jo.unsubscribe_token));
});

// The database allows one row per exact address, so capitals used to get round it.
for (const [stored, typed] of [
  [GONE, "JO@Example.com"],
  [GONE, "  jo@example.com "],
  ["Jo@Example.com", GONE],
  ["jo_b%1@example.com", "JO_B%1@example.com"],
]) {
  Deno.test(`stored as "${stored}", typed as "${typed}": still unsubscribed`, async () => {
    reset();
    const jo = addSubscriber(stored, { status: "unsubscribed" });
    const referrer = addSubscriber("referrer@example.com");

    await post(subscribe, { email: typed, ref: referrer.id });

    assert.equal(rows().length, 2, "a second record was made");
    assert.equal(jo.status, "unsubscribed");
    assert.equal(referrer.referral_count, 0);
    assert.equal(db.rows("referrals").length, 0);
    // One email, to the address on file, and none to the referrer.
    assert.deepEqual(mail.sent.map((m) => m.to), [stored]);
  });
}

Deno.test("a look-alike address is a different person", async () => {
  reset();
  const other = addSubscriber("joXb@example.com", { status: "unsubscribed" });
  await post(subscribe, { email: "jo_b@example.com" });
  assert.equal(rows().length, 2);
  assert.equal(other.status, "unsubscribed");
  assert.deepEqual(mail.sent.map((m) => m.to), ["jo_b@example.com"]);
});

Deno.test("coming back through the form earns the referrer nothing", async () => {
  reset();
  addSubscriber(GONE, { status: "unsubscribed" });
  const referrer = addSubscriber("referrer@example.com", { referral_count: 4 });

  await post(subscribe, { email: GONE, ref: referrer.id });

  assert.equal(referrer.referral_count, 4);
  assert.equal(db.rows("referrals").length, 0);
  assert.equal(mail.to("referrer@example.com").length, 0);
});

Deno.test("at most one confirm email per address in 24 hours, with no error to the visitor", async () => {
  reset();
  addSubscriber(GONE, { status: "unsubscribed" });
  const submit = async (email: string, source?: string) => {
    const { result, log } = await logged(() => post(subscribe, { email, source }));
    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(log, "", "a held-back repeat is not a failure");
  };

  await submit(GONE);
  await submit("JO@EXAMPLE.COM", "black-mask");
  clock.t = START + 13 * HOUR; // the next UTC day, so the link inside differs
  await submit(GONE);
  clock.t = START + 23 * HOUR;
  await submit(GONE);
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.requests.length, 4);
  assert.equal(new Set(mail.requests.map((m) => m.key)).size, 1);
  assert.ok(!mail.requests[0].key!.includes("jo@"), "the key holds the address");

  clock.t = START + 25 * HOUR;
  await submit(GONE);
  assert.equal(mail.sent.length, 2);
});

Deno.test("midnight UTC does not allow a second confirm email", async () => {
  reset();
  addSubscriber(GONE, { status: "unsubscribed" });
  clock.t = Date.parse("2026-12-01T23:59:00Z");
  await post(subscribe, { email: GONE });
  clock.t = Date.parse("2026-12-02T00:01:00Z");
  await post(subscribe, { email: GONE });
  assert.equal(mail.sent.length, 1);
});

Deno.test("a send Resend reports as still in progress is not an error either", async () => {
  reset();
  addSubscriber(GONE, { status: "unsubscribed" });
  mail.refuse = () => ({ name: "concurrent_idempotent_requests", statusCode: 409 });
  const { result, log } = await logged(() => post(subscribe, { email: GONE }));
  assert.equal(result.status, 200);
  assert.equal(log, "");
});

Deno.test("a real send failure is logged without the address, and the visitor sees success", async () => {
  reset();
  addSubscriber(GONE, { status: "unsubscribed" });
  mail.refuse = () => ({ name: "daily_quota_exceeded", statusCode: 429 });
  const { result, log } = await logged(() => post(subscribe, { email: GONE }));
  assert.equal(result.status, 200);
  assert.match(log, /daily_quota_exceeded/);
  assert.ok(!log.includes("jo@"));
});

Deno.test("if the lookup fails, nobody is added", async () => {
  reset();
  db.fail = (table, op) => (table === "subscribers" && op === "select" ? { message: "database is down" } : null);
  const { result } = await logged(() => post(subscribe, { email: GONE }));
  assert.equal(result.status, 500);
  assert.equal(rows().length, 0);
  assert.equal(mail.sent.length, 0);
});

Deno.test("an active subscriber typed with other capitals is not added twice", async () => {
  reset();
  const jo = addSubscriber("Jo@Example.com");
  const reply = await post(subscribe, { email: GONE });
  assert.deepEqual(reply.body, { success: true, ref: jo.id });
  assert.equal(rows().length, 1);
  assert.equal(mail.sent.length, 0);
});

Deno.test("if any copy of an address is active, it is treated as subscribed", async () => {
  reset();
  addSubscriber("Jo@Example.com", { status: "unsubscribed" });
  addSubscriber(GONE);
  await post(subscribe, { email: GONE });
  assert.equal(mail.sent.length, 0);
  assert.deepEqual(rows().map((r) => r.status), ["unsubscribed", "active"]);
});

Deno.test("a new address is stored once, in lower case", async () => {
  reset();
  await post(subscribe, { email: " New.Person@Example.COM " });
  await post(subscribe, { email: "new.person@example.com" });
  assert.deepEqual(rows().map((r) => r.email), ["new.person@example.com"]);
  assert.equal(mail.sent.length, 1);
});

Deno.test("two signups at the same moment make one record and one welcome email", async () => {
  reset();
  await Promise.all([
    post(subscribe, { email: "Twice@example.com" }),
    post(subscribe, { email: "twice@EXAMPLE.com" }),
  ]);
  assert.equal(rows().length, 1);
  assert.equal(mail.sent.length, 1);
});
