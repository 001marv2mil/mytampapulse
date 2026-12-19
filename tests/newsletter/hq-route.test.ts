// What HQ's GET answers: the waiting draft and the subscriber count, never the
// list. This loads the real route file, so it needs the stand-ins the signup
// tests use. From the repo root, in PowerShell:
//
//   $env:DENO_NO_PACKAGE_JSON='1'; deno test --sloppy-imports --no-lock --no-config
//     --import-map=tests/signup/import_map.json --allow-read --allow-env tests/
import assert from "node:assert/strict";
import { GET } from "../../site/app/api/newsletter/hq/route.ts";
import { NextRequest } from "../signup/shims/next-server.ts";
import { useStore } from "../signup/shims/newsletter-store.ts";
import { FakeStore, SEND_TIME, SITE, WRITER_ISSUE } from "./helpers.ts";

const SECRET = "test-only-newsletter-secret-0123456789";

/** 355 people signed up and one of them left. No draft is waiting yet. */
function world() {
  Deno.env.set("NEWSLETTER_SECRET", SECRET);
  Deno.env.set("NEXT_PUBLIC_SUPABASE_URL", "https://database.invalid");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-only-service-role-value");
  Deno.env.set("RESEND_API_KEY", "test-only-resend-value");
  const store = new FakeStore();
  store.addSubscribers(355);
  store.subscribers[0].status = "unsubscribed";
  useStore(store);
  return store;
}

async function pull(secret = SECRET) {
  const real = { now: Date.now, error: console.error };
  const logged: unknown[][] = [];
  Date.now = () => SEND_TIME;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    const request = new NextRequest(`${SITE}/api/newsletter/hq`, { headers: { authorization: `Bearer ${secret}` } });
    const response = await GET(request);
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text), logged };
  } finally {
    Date.now = real.now;
    console.error = real.error;
  }
}

Deno.test("HQ is told how many are subscribed, and no address", async () => {
  const store = world();
  store.addRow(49, "2026-12-04", WRITER_ISSUE);
  const reply = await pull();
  assert.equal(reply.status, 200);
  assert.deepEqual(Object.keys(reply.body).sort(), ["draft", "subscribers"]);
  assert.equal(reply.body.subscribers, 354);
  assert.equal(reply.body.draft.number, 49);
  assert.equal(reply.body.draft.recipients, 354);
  assert.ok(!reply.text.includes("@example.com"));
  assert.ok(!reply.text.includes("token-0"));
});

Deno.test("the count is there with no draft waiting, and an empty list is 0, not null", async () => {
  const store = world();
  assert.deepEqual((await pull()).body, { draft: null, subscribers: 354 });
  store.subscribers = [];
  assert.deepEqual((await pull()).body, { draft: null, subscribers: 0 });
});

Deno.test("a count that fails is null, and the draft still comes", async () => {
  const store = world();
  store.addRow(49, "2026-12-04", WRITER_ISSUE);
  const count = store.activeCount.bind(store);
  let calls = 0;
  store.activeCount = () => (++calls === 1 ? Promise.reject(new Error("count timed out")) : count());
  const reply = await pull();
  assert.equal(reply.status, 200);
  assert.equal(reply.body.subscribers, null);
  assert.equal(reply.body.draft.number, 49);
  assert.equal(reply.body.draft.recipients, 354);
  assert.equal(reply.logged.length, 1);
});

// The draft carries its own recipients number from the same count. HQ shows it
// on the approval, so it is never made up.
Deno.test("when nothing can be counted, only a real draft is held back", async () => {
  const store = world();
  store.activeCount = () => Promise.reject(new Error("count refused"));
  const idle = await pull();
  assert.deepEqual([idle.status, idle.body], [200, { draft: null, subscribers: null }]);
  store.addRow(49, "2026-12-04", WRITER_ISSUE);
  const waiting = await pull();
  assert.deepEqual([waiting.status, waiting.body], [500, { error: "Internal error" }]);
});

Deno.test("without the secret there is no count, and nothing is counted", async () => {
  const store = world();
  let calls = 0;
  store.activeCount = () => Promise.resolve(++calls);
  const reply = await pull("wrong-secret");
  assert.deepEqual([reply.status, reply.body], [401, { error: "Unauthorized" }]);
  assert.equal(calls, 0);
});
