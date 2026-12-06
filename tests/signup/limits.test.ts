// No form can be used to keep mailing one inbox.
import assert from "node:assert/strict";
import { addSubscriber, clock, db, HOUR, logged, mail, post, reset, SITE, START } from "./helpers.ts";
import { POST as subscribe } from "../../site/app/api/subscribe/route.ts";
import { POST as magicLink } from "../../site/app/api/send-magic-link/route.ts";
import { POST as sponsor } from "../../site/app/api/sponsor-inquiry/route.ts";

const MINUTE = HOUR / 60;
const MEMBER = "member@example.com";
const NOTE = /Someone signed up with your link/;
const MILESTONE = /referrals\. You've been entered/;

/** Signs up made-up addresses with one subscriber's referral id. */
async function refer(id: string, from: number, to: number) {
  for (let i = from; i < to; i++) {
    const { result, log } = await logged(() => post(subscribe, { email: `made.up${i}@example.com`, ref: id }));
    assert.equal(result.status, 200);
    assert.equal(log, "", "a held-back repeat is not a failure");
  }
}

// ── Referral emails ────────────────────────────────────────────────────────
Deno.test("many signups with one ref id: one note a day, plus each milestone once", async () => {
  reset();
  const member = addSubscriber(MEMBER);
  await refer(member.id, 0, 30);

  const got = mail.to(MEMBER);
  assert.equal(got.filter((m) => NOTE.test(m.subject)).length, 1);
  assert.equal(got.filter((m) => MILESTONE.test(m.subject)).length, 3);
  assert.equal(got.length, 4);
  // Every referral is still counted and recorded.
  assert.equal(member.referral_count, 30);
  assert.equal(db.rows("referrals").length, 30);

  clock.t = START + 25 * HOUR;
  await refer(member.id, 30, 33);
  assert.equal(mail.to(MEMBER).filter((m) => NOTE.test(m.subject)).length, 2);
});

Deno.test("the id handed back for a typed address cannot be used to flood it", async () => {
  reset();
  const first = await post(subscribe, { email: "victim@example.com" });
  await refer(first.body.ref, 0, 20);
  // The welcome, one note and the milestones at 5 and 10.
  assert.equal(mail.to("victim@example.com").length, 4);
});

// ── Access link ────────────────────────────────────────────────────────────
Deno.test("access link: at most one per inbox every 10 minutes, with the same reply each time", async () => {
  reset();
  addSubscriber(MEMBER);
  const ask = async (email: string) => {
    const { result, log } = await logged(() => post(magicLink, { email }));
    assert.deepEqual(result, { status: 200, body: { success: true } });
    assert.equal(log, "");
  };
  for (let i = 0; i < 20; i++) await ask(i % 2 ? "Member@Example.com" : MEMBER);
  clock.t = START + 9 * MINUTE;
  await ask(MEMBER);
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0].subject, "Your Tampa Pulse access link");
  assert.ok(!mail.requests[0].key!.includes("member@"), "the key holds the address");

  clock.t = START + 11 * MINUTE;
  await ask(MEMBER);
  assert.equal(mail.sent.length, 2, "they can ask again later");
});

Deno.test("access link: a real send failure is logged without the address", async () => {
  reset();
  addSubscriber(MEMBER);
  mail.refuse = () => ({ name: "daily_quota_exceeded", statusCode: 429 });
  const { result, log } = await logged(() => post(magicLink, { email: MEMBER }));
  assert.equal(result.status, 200);
  assert.match(log, /daily_quota_exceeded/);
  assert.ok(!log.includes("member@"));
});

// ── One inbox, many spellings ──────────────────────────────────────────────
Deno.test("sponsor confirmation: spellings of one inbox share the once-a-day limit", async () => {
  reset();
  for (
    const email of [
      "pat@gmail.com",
      "pat+1@gmail.com",
      "p.at@gmail.com",
      "PA.T+x@googlemail.com",
      "kim@example.com",
      "kim+2@example.com",
    ]
  ) {
    const { result, log } = await logged(() => post(sponsor, { name: "n", business: "b", email }));
    assert.deepEqual(result, { status: 200, body: { success: true } });
    assert.equal(log, "");
  }
  assert.deepEqual(mail.sent.map((m) => m.to), ["pat@gmail.com", "kim@example.com"]);
});

Deno.test("dots only count as the same inbox at Gmail", async () => {
  reset();
  await post(sponsor, { name: "n", business: "b", email: "jo.smith@example.com" });
  await post(sponsor, { name: "n", business: "b", email: "josmith@example.com" });
  assert.equal(mail.sent.length, 2);
});

Deno.test("welcome email: a new subscriber gets it, tag spellings of that inbox do not repeat it", async () => {
  reset();
  for (const email of ["lee@gmail.com", "lee+1@gmail.com", "l.ee@gmail.com", "lee+2@googlemail.com"]) {
    const { result, log } = await logged(() => post(subscribe, { email }));
    assert.equal(result.status, 200);
    assert.equal(log, "");
  }
  assert.deepEqual(mail.sent.map((m) => m.to), ["lee@gmail.com"]);
  for (const guide of ["events-guide.pdf", "neighborhoods.pdf", "first-timer.pdf"]) {
    assert.ok(mail.sent[0].html.includes(`${SITE}/${guide}`), guide);
  }
  // Another person is not affected.
  await post(subscribe, { email: "sam@gmail.com" });
  assert.equal(mail.to("sam@gmail.com").length, 1);
});
