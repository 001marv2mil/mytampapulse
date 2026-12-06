// Another spelling of an inbox cannot bring back someone who unsubscribed.
import assert from "node:assert/strict";
import { addSubscriber, db, logged, mail, post, reset } from "./helpers.ts";
import { sessions } from "./shims/stripe.ts";
import { POST as subscribe } from "../../site/app/api/subscribe/route.ts";
import { POST as sponsor } from "../../site/app/api/sponsor-inquiry/route.ts";
import { issueTicketsForSession } from "../../site/lib/awp-issue-tickets.ts";
import { TIERS } from "../../site/lib/all-white-party.ts";

const rows = () => db.rows("subscribers");

const SAME_INBOX = [
  ["jo.smith@gmail.com", "jo.smith+1@gmail.com"],
  ["jo.smith@gmail.com", "josmith@gmail.com"],
  ["jo.smith@gmail.com", "j.o.s.mith@gmail.com"],
  ["jo.smith@gmail.com", "Jo.Smith@googlemail.com"],
  ["JoSmith@googlemail.com", "jo.smith@gmail.com"],
  ["jo.smith+news@gmail.com", "josmith@gmail.com"],
  ["jo@example.com", "jo+tampa@example.com"],
  ["jo+tampa@example.com", "jo@example.com"],
  ["jo_b@example.com", "jo_b+1@example.com"],
];

for (const [stored, typed] of SAME_INBOX) {
  Deno.test(`"${stored}" unsubscribed, "${typed}" typed: no new record, they are asked`, async () => {
    reset();
    const jo = addSubscriber(stored, { status: "unsubscribed" });
    const referrer = addSubscriber("referrer@example.com");

    const reply = await post(subscribe, { email: typed, ref: referrer.id });

    assert.equal(reply.status, 200);
    assert.equal(rows().length, 2, "a second record was made");
    assert.equal(jo.status, "unsubscribed");
    assert.equal(referrer.referral_count, 0);
    // Only the address on file hears about it.
    assert.deepEqual(mail.sent.map((m) => m.to), [stored]);
    assert.match(mail.sent[0].subject, /confirm/i);
  });
}

for (
  const [stored, typed] of [
    ["jo.smith@example.com", "josmith@example.com"],
    ["jo@example.com", "john@example.com"],
    ["jo@gmail.com", "joe@gmail.com"],
    ["jo@example.com", "jo@gmail.com"],
    ["jo_b@example.com", "joxb+1@example.com"],
  ]
) {
  Deno.test(`"${typed}" is not "${stored}"`, async () => {
    reset();
    addSubscriber(stored, { status: "unsubscribed" });
    await post(subscribe, { email: typed });
    assert.equal(rows().length, 2);
    assert.equal(rows()[1].status, "active");
    assert.deepEqual(mail.sent.map((m) => m.to), [typed]);
  });
}

Deno.test("an active record for the exact address typed still counts as subscribed", async () => {
  reset();
  addSubscriber("jo@gmail.com", { status: "unsubscribed" });
  addSubscriber("jo+tampa@gmail.com");
  await post(subscribe, { email: "jo+tampa@gmail.com" });
  assert.equal(rows().length, 2);
  assert.equal(mail.sent.length, 0);
});

Deno.test("if the second lookup fails, nobody is added", async () => {
  reset();
  let selects = 0;
  db.fail = (table, op) => (table === "subscribers" && op === "select" && ++selects === 2 ? { message: "down" } : null);
  const { result } = await logged(() => post(subscribe, { email: "new@example.com" }));
  assert.equal(result.status, 500);
  assert.equal(rows().length, 0);
  assert.equal(mail.sent.length, 0);
});

// Invisible and look-alike characters, and stray dots, reach the same inbox.
const ODD = [
  "jo@example.com.",
  "jo@exa­mple.com",
  "jo@ｅxample.com",
  "jo@exam⁠ple.com",
  "jo@example.com​",
  "j​o@example.com",
  "jo@example..com",
  "jo@.example.com",
];

for (const email of ODD) {
  Deno.test(`the odd spelling ${JSON.stringify(email)} (${email.length} characters) is refused`, async () => {
    reset();
    const jo = addSubscriber("jo@example.com", { status: "unsubscribed" });
    assert.equal((await post(subscribe, { email })).status, 400);
    assert.equal((await post(sponsor, { name: "n", business: "b", email })).status, 400);
    assert.equal(jo.status, "unsubscribed");
    assert.equal(rows().length, 1);
    assert.deepEqual(db.writes, []);
    assert.equal(mail.requests.length, 0);
  });
}

Deno.test("ordinary addresses with punctuation are still accepted", async () => {
  reset();
  for (const email of [" First.Last+tag@Sub.Example.co ", "o'brien@example.com", "a_b-c%d@example.org"]) {
    assert.equal((await post(subscribe, { email })).status, 200, email);
  }
  assert.equal(rows().length, 3);
});

function paid(email: string) {
  const id = `cs_test_spelling_${sessions.size + 1}`;
  sessions.set(id, {
    id,
    status: "complete",
    payment_status: "paid",
    amount_total: 100,
    customer_details: { email, name: "Test Buyer", phone: null },
    metadata: { items: JSON.stringify([{ id: TIERS[0].id, qty: 1 }]), newsletterOptIn: "true" },
  });
  return id;
}

for (const typed of ["j.o+ticket@gmail.com", "jo@gmail.com."]) {
  Deno.test(`a ticket bought as "${typed}" adds nobody beside an unsubscribed jo@gmail.com`, async () => {
    reset();
    const jo = addSubscriber("jo@gmail.com", { status: "unsubscribed" });
    assert.equal((await issueTicketsForSession(paid(typed))).issued, 1);
    assert.equal(rows().length, 1);
    assert.equal(jo.status, "unsubscribed");
    assert.equal(mail.sent.length, 1, "the ticket email still goes");
  });
}
