// Buying a ticket never subscribes someone who unsubscribed.
import assert from "node:assert/strict";
import { addSubscriber, db, logged, mail, reset } from "./helpers.ts";
import { sessions } from "./shims/stripe.ts";
import { issueTicketsForSession } from "../../site/lib/awp-issue-tickets.ts";
import { TIERS } from "../../site/lib/all-white-party.ts";

function paid(email: string, newsletterOptIn = "true") {
  const id = `cs_test_${sessions.size + 1}`;
  sessions.set(id, {
    id,
    status: "complete",
    payment_status: "paid",
    amount_total: 100,
    customer_details: { email, name: "Test Buyer", phone: null },
    metadata: { items: JSON.stringify([{ id: TIERS[0].id, qty: 1 }]), newsletterOptIn },
  });
  return id;
}
const rows = () => db.rows("subscribers");

for (const [stored, typed] of [
  ["jo@example.com", "jo@example.com"],
  ["jo@example.com", "Jo@Example.com"],
  ["Jo@Example.com", "jo@example.com"],
]) {
  Deno.test(`ticket for "${typed}" leaves "${stored}" unsubscribed`, async () => {
    reset();
    const jo = addSubscriber(stored, { status: "unsubscribed" });
    assert.equal((await issueTicketsForSession(paid(typed))).issued, 1);
    assert.equal(rows().length, 1, "a second, active record was made");
    assert.equal(jo.status, "unsubscribed");
    assert.equal(mail.sent.length, 1, "the ticket email still goes");
  });
}

Deno.test("a new buyer who opted in is added in lower case, one who opted out is not", async () => {
  reset();
  await issueTicketsForSession(paid("New@Example.com"));
  await issueTicketsForSession(paid("no.thanks@example.com", "false"));
  assert.deepEqual(rows().map((r) => [r.email, r.status, r.source]), [["new@example.com", "active", "all-white-party"]]);
});

Deno.test("if the lookup fails the buyer is not added but still gets tickets", async () => {
  reset();
  db.fail = (table, op) => (table === "subscribers" && op === "select" ? { message: "database is down" } : null);
  const { result, log } = await logged(() => issueTicketsForSession(paid("jo@example.com")));
  assert.equal(result.issued, 1);
  assert.equal(rows().length, 0);
  assert.equal(mail.sent.length, 1);
  assert.ok(!log.includes("jo@"));
});
