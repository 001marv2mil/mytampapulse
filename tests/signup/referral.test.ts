// Emails to a referrer carry the referrer's own links, never the new subscriber's.
import assert from "node:assert/strict";
import { addSubscriber, db, mail, post, reset, SITE } from "./helpers.ts";
import { POST as subscribe } from "../../site/app/api/subscribe/route.ts";

const REFERRER = "referrer@example.com";
const NEWCOMER = "newcomer@example.com";

// 0 referrals so far gives the ordinary email; 4, 9 and 24 hit the three milestones.
for (const before of [0, 4, 9, 24]) {
  Deno.test(`referral number ${before + 1}: the referrer gets only their own id and token`, async () => {
    reset();
    const referrer = addSubscriber(REFERRER, { referral_count: before });

    const reply = await post(subscribe, { email: NEWCOMER, ref: referrer.id });
    assert.equal(reply.status, 200);
    const newcomer = db.rows("subscribers").find((r) => r.email === NEWCOMER)!;

    const [toReferrer, ...more] = mail.to(REFERRER);
    assert.equal(more.length, 0);
    const text = toReferrer.subject + toReferrer.html;
    assert.ok(text.includes(`${SITE}/unsubscribe?token=${referrer.unsubscribe_token}`), "own unsubscribe link");
    assert.ok(text.includes(`${SITE}?ref=${referrer.id}`), "own referral link");
    assert.ok(!text.includes(newcomer.unsubscribe_token), "the new subscriber's token reached the referrer");
    assert.ok(!text.includes(newcomer.id), "the new subscriber's id reached the referrer");
    assert.ok(!text.includes(NEWCOMER), "the new subscriber's address reached the referrer");
    assert.equal(referrer.referral_count, before + 1);

    // The welcome email still carries the new subscriber's own links.
    const [welcome] = mail.to(NEWCOMER);
    assert.ok(welcome.html.includes(`${SITE}/unsubscribe?token=${newcomer.unsubscribe_token}`));
    assert.ok(welcome.html.includes(`${SITE}?ref=${newcomer.id}`));
    assert.ok(!welcome.html.includes(referrer.unsubscribe_token));
  });
}
