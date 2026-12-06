// Coming back: only the button on the page from the emailed link does it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { addSubscriber, clock, db, HOUR, logged, mail, post, reset, START } from "./helpers.ts";
import { POST as subscribe } from "../../site/app/api/subscribe/route.ts";
import * as resubscribeRoute from "../../site/app/api/resubscribe/route.ts";

const GONE = "jo@example.com";
const DAY = 24 * HOUR;

/** An unsubscribed person who has just been sent the confirm email. */
async function asked() {
  reset();
  const jo = addSubscriber(GONE, { status: "unsubscribed" });
  const referrer = addSubscriber("referrer@example.com", { referral_count: 2 });
  await post(subscribe, { email: GONE, ref: referrer.id });
  const link = new URL(mail.sent[0].html.match(/href="([^"]*\/resubscribe\?t=[^"]*)"/)![1]);
  mail.sent.length = 0;
  db.writes.length = 0;
  return { jo, referrer, link, token: link.searchParams.get("t")! };
}
const press = (token: unknown) => post(resubscribeRoute.POST, { token });

Deno.test("pressing the button brings them back, with no email and no referral credit", async () => {
  const { jo, referrer, token } = await asked();
  const reply = await press(token);
  assert.deepEqual(reply, { status: 200, body: { success: true } });
  assert.equal(jo.status, "active");
  assert.deepEqual(db.writes, [{ table: "subscribers", op: "update", values: { status: "active" } }]);
  assert.equal(referrer.referral_count, 2);
  assert.equal(db.rows("referrals").length, 0);
  assert.equal(mail.sent.length, 0);
  // Pressing it again is fine.
  assert.equal((await press(token)).status, 200);
});

Deno.test("opening the link can change nothing: only a POST from the button does", async () => {
  const { link } = await asked();
  // The email leads to a page, not to the route that changes things.
  assert.equal(link.pathname, "/resubscribe");
  // The route answers nothing but POST (Next replies 405 to the rest).
  assert.deepEqual(Object.keys(resubscribeRoute), ["POST"]);
  // The page calls it only from the button's handler, never on loading.
  const page = readFileSync(new URL("../../site/app/resubscribe/page.tsx", import.meta.url), "utf-8");
  assert.ok(!/useEffect|useLayoutEffect/.test(page));
  assert.equal(page.match(/fetch\(/g)!.length, 1);
  assert.match(page, /const handleConfirm = async \(\) => \{[\s\S]*?fetch\("\/api\/resubscribe", \{\s*method: "POST"/);
  assert.equal(page.match(/handleConfirm/g)!.length, 2);
  assert.match(page, /onClick=\{handleConfirm\}/);
});

Deno.test("the link works for 7 days and not for 9", async () => {
  const first = await asked();
  clock.t = START + 7 * DAY;
  assert.equal((await press(first.token)).status, 200);

  const second = await asked();
  clock.t = START + 9 * DAY;
  assert.equal((await press(second.token)).status, 400);
  assert.equal(second.jo.status, "unsubscribed");
});

Deno.test("an altered or made-up link is refused", async () => {
  const { jo, token } = await asked();
  const other = addSubscriber("other@example.com", { status: "unsubscribed" });
  const [id, day, signature] = token.split(".");
  for (const bad of [
    `${other.id}.${day}.${signature}`,
    `${id}.${Number(day) + 30}.${signature}`,
    `${id}.${day}.${"0".repeat(signature.length)}`,
    `${id}.${day}.é`,
    `${id}.${day}`,
    `${token}.x`,
    jo.id,
    jo.unsubscribe_token,
    "",
    null,
    123,
  ]) {
    assert.equal((await press(bad)).status, 400, String(bad));
  }
  assert.equal(jo.status, "unsubscribed");
  assert.equal(other.status, "unsubscribed");
  assert.deepEqual(db.writes, []);
});

Deno.test("only an unsubscribed record is switched on", async () => {
  const { jo, token } = await asked();
  jo.status = "bounced";
  assert.equal((await press(token)).status, 404);
  assert.equal(jo.status, "bounced");
});

Deno.test("a database failure is reported as a failure", async () => {
  const { jo, token } = await asked();
  db.fail = (_table, op) => (op === "update" ? { message: "database is down" } : null);
  const { result } = await logged(() => press(token));
  assert.equal(result.status, 500);
  assert.equal(jo.status, "unsubscribed");
});

Deno.test("without the server key no link is made or accepted", async () => {
  const { jo, token } = await asked();
  Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
  assert.equal((await press(token)).status, 400);
  assert.equal(jo.status, "unsubscribed");

  mail.reset();
  const { result, log } = await logged(() => post(subscribe, { email: GONE }));
  assert.equal(result.status, 200);
  assert.equal(mail.requests.length, 0);
  assert.match(log, /SUPABASE_SERVICE_ROLE_KEY is not set/);
});

// A guard for later changes: no other code switches a subscriber on.
Deno.test("the confirm route is the only place that sets a subscriber to active", () => {
  const root = new URL("../../site/", import.meta.url);
  const files = (dir: string): string[] =>
    readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) => {
      if (["node_modules", ".next", ".vercel", "public"].includes(entry.name)) return [];
      const path = `${dir}${encodeURIComponent(entry.name)}`;
      if (entry.isDirectory()) return files(`${path}/`);
      return /\.(ts|tsx|mts|js|jsx|mjs)$/.test(entry.name) ? [path] : [];
    });
  const setsActive = files("").filter((path) =>
    /\.(update|upsert)\(\s*\{[^}]*status:\s*["']active["']/.test(readFileSync(new URL(path, root), "utf-8"))
  );
  assert.deepEqual(setsActive, ["app/api/resubscribe/route.ts"]);
});
