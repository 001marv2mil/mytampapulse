// The real route file (site/app/newsletter/[issue]/read/route.ts), RUN, not read: it is loaded with small stand-ins for
// "next/server", the Supabase client and the newsletter store (tests/newsletter/route-stubs), and asked for pages. This is
// what checks the glue the library cannot see: the clock, the database wiring, the cookie, the address, and that the
// private headers really end up on the response, redirects included. (The built Next server is checked separately.)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expiredPreviewPage, PREVIEW_MS, signPreview } from "../../site/lib/newsletter-read.ts";
import type { RouteFake } from "./route-stubs/state.ts";
import { FULL_ISSUE, SITE, WRITER_ISSUE } from "./helpers.ts";

const KEY = "test-newsletter-secret-0123456789abcdef";
const SERVICE_KEY = "service-role-key-for-tests-not-real";
const ROUTE_PATH = new URL("../../site/app/newsletter/[issue]/read/route.ts", import.meta.url);
const stub = (name: string) => new URL(`./route-stubs/${name}`, import.meta.url).href;
const LIB = new URL("../../site/lib/newsletter-read.ts", import.meta.url).href;

/** What every answer must carry, written out here and not read from the library. Lower case, as a Headers object lists them. */
const PRIVATE: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "private, no-store, max-age=0",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; script-src 'sha256-ogaClTISOro9oqFlIs7vJ4rYB2VRINhywwc6/Spcyy4='; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

type Route = {
  GET(req: Request, ctx: { params: Promise<{ issue: string }> }): Promise<Response>;
};
type NextRequestClass = new (url: string, init?: RequestInit) => Request;

const state = () => (globalThis as unknown as { __routeFake: RouteFake }).__routeFake;
function freshState(): RouteFake {
  const fake: RouteFake = { clients: [], queries: [], calls: [], rows: new Map(), published: [], subscribers: [], subscriberError: null, publishedError: false };
  (globalThis as unknown as { __routeFake: RouteFake }).__routeFake = fake;
  return fake;
}

let loads = 0;
/** The route file with its four imports pointed at the stand-ins, written to a temporary folder and imported. */
async function loadRoute(): Promise<{ route: Route; NextRequest: NextRequestClass; fake: RouteFake }> {
  const fake = freshState();
  let source = readFileSync(ROUTE_PATH, "utf-8");
  const swaps: [string, string][] = [
    ['from "next/server"', `from "${stub("next-server.ts")}"`],
    ['from "@supabase/supabase-js"', `from "${stub("supabase.ts")}"`],
    ['from "@/lib/newsletter-read"', `from "${LIB}"`],
    ['from "@/lib/newsletter-store"', `from "${stub("store.ts")}"`],
  ];
  for (const [from, to] of swaps) {
    assert.equal(source.split(from).length - 1, 1, `the route no longer imports exactly once: ${from}`);
    source = source.replace(from, () => to);
  }
  // A new import in the route would not be stood in for: say so loudly rather than fail somewhere odd.
  const left = [...source.matchAll(/^import[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]).filter((from) => !from.startsWith("file:"));
  assert.deepEqual(left, [], `the route has an import this test does not stand in for: ${left.join(", ")}`);
  const dir = mkdtempSync(join(tmpdir(), "tp-read-route-"));
  try {
    const file = join(dir, `route-${++loads}.ts`);
    writeFileSync(file, source);
    const route = (await import(pathToFileURL(file).href)) as Route;
    const { NextRequest } = (await import(stub("next-server.ts"))) as { NextRequest: NextRequestClass };
    return { route, NextRequest, fake };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ENV = ["NEWSLETTER_SECRET", "NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"];
async function withEnv<T>(vars: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(ENV.map((name) => [name, Deno.env.get(name)]));
  for (const name of ENV) Deno.env.delete(name);
  for (const [name, value] of Object.entries(vars)) if (value !== undefined) Deno.env.set(name, value);
  try {
    return await run();
  } finally {
    for (const name of ENV) {
      if (saved[name] === undefined) Deno.env.delete(name);
      else Deno.env.set(name, saved[name] as string);
    }
  }
}
const GOOD_ENV = {
  NEWSLETTER_SECRET: KEY,
  NEXT_PUBLIC_SITE_URL: SITE,
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54399",
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
};

const quiet = async <T>(run: () => Promise<T>): Promise<T> => {
  const original = console.error;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = original;
  }
};

// Like quiet, but hands back what was logged, so a test can see that trouble is reported and not only hidden.
const logged = async <T>(run: () => Promise<T>): Promise<{ value: T; lines: string }> => {
  const original = console.error;
  const seen: string[] = [];
  console.error = (...args: unknown[]) => {
    seen.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "));
  };
  try {
    return { value: await run(), lines: seen.join("\n") };
  } finally {
    console.error = original;
  }
};

const draft = (markdown: string) => ({ issue_date: "2026-12-04", status: "draft", markdown, published_markdown: null, published_at: null });
const headersOf = (res: Response) => Object.fromEntries([...res.headers].filter(([name]) => name !== "location"));

async function ask(
  loaded: { route: Route; NextRequest: NextRequestClass },
  path: string,
  options: { cookie?: string; issue?: string; params?: Promise<{ issue: string }> } = {}
) {
  const issue = options.issue ?? path.split("/")[2];
  const request = new loaded.NextRequest(`http://localhost:3000${path}`, { headers: options.cookie ? { cookie: options.cookie } : {} });
  return await loaded.route.GET(request, { params: options.params ?? Promise.resolve({ issue }) });
}

Deno.test("route: loading it makes no database client, so a build without the server keys is fine", async () => {
  await withEnv({}, async () => {
    const { fake } = await loadRoute();
    assert.deepEqual(fake.clients, []);
  });
});

Deno.test("route: an active subscriber reads the published issue, asked the way the sign-in route asks, with their own values", async () => {
  await withEnv(GOOD_ENV, async () => {
    const loaded = await loadRoute();
    const { fake } = loaded;
    fake.published.push({ issue_number: 49, issue_date: "2026-12-04", published_markdown: FULL_ISSUE });
    fake.subscribers.push({ id: "sub-77", unsubscribe_token: "tok-abc", status: "active", referral_count: 3 });
    fake.subscribers.push({ id: "sub-78", unsubscribe_token: "tok-gone", status: "unsubscribed", referral_count: 9 });
    fake.subscribers.push({ id: "sub-79", unsubscribe_token: "tok-null", status: "active", referral_count: null });

    const res = await ask(loaded, "/newsletter/49/read", { cookie: "a=1; sp_token=tok-abc; b=2" });
    assert.equal(res.status, 200);
    assert.deepEqual(headersOf(res), PRIVATE);
    const body = await res.text();
    assert.ok(body.includes(`${SITE}/unsubscribe?token=tok-abc`) && body.includes(`${SITE}?ref=sub-77`));
    assert.ok(body.includes("You have <strong>3</strong> referrals.") && body.includes("NEWTOWNMARK"));
    // The client is made when first used, with the service key, and asks for an ACTIVE subscriber by token.
    assert.equal(fake.clients.length, 1);
    assert.deepEqual(fake.clients[0].url, "http://127.0.0.1:54399");
    assert.equal(fake.clients[0].key, SERVICE_KEY);
    assert.deepEqual(fake.clients[0].options, { auth: { persistSession: false } });
    assert.deepEqual(fake.queries, [
      { table: "subscribers", select: "id, referral_count", filters: [["unsubscribe_token", "tok-abc"], ["status", "active"]] },
    ]);

    // Somebody who unsubscribed gets the old page, a missing count reads as none.
    const gone = await ask(loaded, "/newsletter/49/read", { cookie: "sp_token=tok-gone" });
    assert.equal(gone.status, 307);
    assert.equal(new URL(gone.headers.get("location")!).pathname, "/newsletter/49");
    const nulls = await ask(loaded, "/newsletter/49/read", { cookie: "sp_token=tok-null" });
    assert.ok((await nulls.text()).includes("You have <strong>0</strong> referrals."));
  });
});

Deno.test("route: a preview link is judged on the real clock, and the draft is read from the store", async () => {
  await withEnv(GOOD_ENV, async () => {
    const loaded = await loadRoute();
    const { fake } = loaded;
    fake.rows.set(49, draft(FULL_ISSUE));
    const good = signPreview(KEY, 49, Date.now() + PREVIEW_MS)!;
    const res = await ask(loaded, `/newsletter/49/read?pv=${good}`);
    assert.equal(res.status, 200);
    assert.deepEqual(headersOf(res), PRIVATE);
    const body = await res.text();
    assert.ok(body.includes("DRAFT PREVIEW.") && body.includes("NEWTOWNMARK") && body.includes("test-preview-token"));
    assert.deepEqual(fake.calls, ["row:49"]);
    assert.equal(fake.clients.length, 0, "a preview needs no database client");

    // Run out a moment ago: the same page for every bad link, and the draft stays unread.
    fake.calls.length = 0;
    for (const bad of [signPreview(KEY, 49, Date.now() - 1000)!, signPreview(KEY, 50, Date.now() + PREVIEW_MS)!, "junk"]) {
      const refused = await ask(loaded, `/newsletter/49/read?pv=${bad}`);
      assert.equal(refused.status, 200);
      assert.deepEqual(headersOf(refused), PRIVATE);
      assert.equal(await refused.text(), expiredPreviewPage(SITE));
    }
    assert.deepEqual(fake.calls, []);
  });
});

Deno.test("route: the site address and the key come from the settings, and no key means no previews", async () => {
  await withEnv({ ...GOOD_ENV, NEXT_PUBLIC_SITE_URL: "https://staging.example.org" }, async () => {
    const loaded = await loadRoute();
    loaded.fake.rows.set(49, draft(WRITER_ISSUE));
    const body = await (await ask(loaded, `/newsletter/49/read?pv=${signPreview(KEY, 49, Date.now() + PREVIEW_MS)}`)).text();
    assert.ok(body.includes("https://staging.example.org/unsubscribe?token=test-preview-token"));
  });
  await withEnv({ ...GOOD_ENV, NEXT_PUBLIC_SITE_URL: undefined }, async () => {
    const loaded = await loadRoute();
    loaded.fake.rows.set(49, draft(WRITER_ISSUE));
    const body = await (await ask(loaded, `/newsletter/49/read?pv=${signPreview(KEY, 49, Date.now() + PREVIEW_MS)}`)).text();
    assert.ok(body.includes("https://mytampapulse.com/unsubscribe?token=test-preview-token"));
  });
  // A link made with the key is refused when the site has none (or one that is too short).
  const pv = signPreview(KEY, 49, Date.now() + PREVIEW_MS)!;
  for (const NEWSLETTER_SECRET of [undefined, "short"]) {
    await withEnv({ ...GOOD_ENV, NEWSLETTER_SECRET }, async () => {
      const loaded = await loadRoute();
      loaded.fake.rows.set(49, draft(WRITER_ISSUE));
      const res = await ask(loaded, `/newsletter/49/read?pv=${pv}`);
      assert.equal(await res.text(), expiredPreviewPage(SITE));
    });
  }
});

Deno.test("route: a redirect has the private headers too, and it stays on this site", async () => {
  await withEnv(GOOD_ENV, async () => {
    const loaded = await loadRoute();
    loaded.fake.published.push({ issue_number: 49, issue_date: "2026-12-04", published_markdown: FULL_ISSUE });
    loaded.fake.subscribers.push({ id: "s", unsubscribe_token: "tok", status: "active", referral_count: 1 });
    const cases: [string, string, string?][] = [
      ["a stranger on a published issue", "/newsletter/49/read", undefined],
      ["a stranger with a cookie nobody owns", "/newsletter/49/read", "sp_token=nobody"],
      // Nobody owns this cookie, so it is sent to the old page for issue 50 (which sends on to the archive, see the next
      // test); a subscriber, who is known, goes straight to the archive. Either way the visitor ends up in the same place.
      ["an issue nobody published, a cookie nobody owns", "/newsletter/50/read", "sp_token=nobody"],
      ["an issue nobody published, a subscriber", "/newsletter/50/read", "sp_token=tok"],
      ["a bad number", "/newsletter/forty/read", "sp_token=nobody"],
      ["a leading zero", "/newsletter/049/read", "sp_token=nobody"],
      ["an empty link is no link", "/newsletter/049/read?pv=", "sp_token=nobody"],
    ];
    const wanted = ["/newsletter/49", "/newsletter/49", "/newsletter/50", "/newsletter", "/newsletter", "/newsletter", "/newsletter"];
    for (const [i, [name, path, cookie]] of cases.entries()) {
      const res = await ask(loaded, path, { cookie });
      assert.equal(res.status, 307, name);
      assert.deepEqual(headersOf(res), PRIVATE, name);
      const to = new URL(res.headers.get("location")!);
      assert.equal(to.origin, "http://localhost:3000", name);
      assert.equal(to.pathname + to.search, wanted[i], name);
    }
    // The old page for an issue nobody published goes on to the archive: the visitor with the unknown cookie ends up there.
    const oldPage = readFileSync(new URL("../../site/app/newsletter/[issue]/page.tsx", import.meta.url), "utf-8");
    assert.match(oldPage, /if \(!row\) redirect\("\/newsletter"\);/);
  });
});

Deno.test("route: a preview link never ends in a redirect: a bad address gets the expired page with the private headers", async () => {
  await withEnv(GOOD_ENV, async () => {
    const loaded = await loadRoute();
    loaded.fake.rows.set(49, draft(FULL_ISSUE));
    loaded.fake.subscribers.push({ id: "s", unsubscribe_token: "tok", status: "active", referral_count: 1 });
    const good = signPreview(KEY, 49, Date.now() + PREVIEW_MS)!;
    for (const path of [`/newsletter/049/read?pv=${good}`, `/newsletter/forty/read?pv=${good}`, `/newsletter/0/read?pv=junk`, `/newsletter/4.9/read?pv=%20`]) {
      for (const cookie of [undefined, "sp_token=tok"]) {
        const res = await ask(loaded, path, { cookie });
        assert.equal(res.status, 200, path);
        assert.deepEqual(headersOf(res), PRIVATE, path);
        assert.equal(await res.text(), expiredPreviewPage(SITE), path);
      }
    }
    // The address segment cannot be read at all, and a link was given: the same page, not the archive.
    const unreadable = Promise.reject(new Error("no params"));
    unreadable.catch(() => {});
    const res = await quiet(() => ask(loaded, `/newsletter/49/read?pv=${good}`, { params: unreadable }));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), expiredPreviewPage(SITE));
    // Nothing was read for any of them.
    assert.deepEqual(loaded.fake.calls, []);
    assert.deepEqual(loaded.fake.queries, []);
  });
});

Deno.test("route: a cookie nobody owns reads no published issue, and one that is 201 characters long reads nothing at all", async () => {
  await withEnv(GOOD_ENV, async () => {
    const loaded = await loadRoute();
    loaded.fake.published.push({ issue_number: 49, issue_date: "2026-12-04", published_markdown: FULL_ISSUE });
    loaded.fake.subscribers.push({ id: "s", unsubscribe_token: "tok", status: "active", referral_count: 1 });
    // Nobody owns it: one question about the subscriber, and the list of published issues stays unread.
    const stranger = await ask(loaded, "/newsletter/49/read", { cookie: "sp_token=nobody" });
    assert.equal(stranger.status, 307);
    assert.deepEqual(loaded.fake.queries.map((q) => q.filters[0][1]), ["nobody"]);
    assert.deepEqual(loaded.fake.calls, []);
    // A subscriber: asked about first, then the list is read, then the page.
    const mine = await ask(loaded, "/newsletter/49/read", { cookie: "sp_token=tok" });
    assert.equal(mine.status, 200);
    assert.deepEqual(loaded.fake.calls, ["published"]);
    assert.equal(loaded.fake.queries.length, 2);
    // Too long to be a token: no question and no read.
    loaded.fake.calls.length = 0;
    loaded.fake.queries.length = 0;
    const long = await ask(loaded, "/newsletter/49/read", { cookie: `sp_token=${"x".repeat(201)}` });
    assert.equal(long.status, 307);
    assert.equal(new URL(long.headers.get("location")!).pathname, "/newsletter/49");
    assert.deepEqual(loaded.fake.queries, []);
    assert.deepEqual(loaded.fake.calls, []);
  });
});

Deno.test("route: trouble is a redirect, never a 500, and an address that cannot be read goes to the archive", async () => {
  await withEnv(GOOD_ENV, async () => {
    const loaded = await loadRoute();
    loaded.fake.published.push({ issue_number: 49, issue_date: "2026-12-04", published_markdown: FULL_ISSUE });
    loaded.fake.subscribers.push({ id: "s", unsubscribe_token: "tok", status: "active", referral_count: 1 });

    // The list of published issues fails.
    loaded.fake.publishedError = true;
    const a = await quiet(() => ask(loaded, "/newsletter/49/read", { cookie: "sp_token=tok" }));
    assert.equal(a.status, 307);
    assert.deepEqual(headersOf(a), PRIVATE);
    assert.equal(new URL(a.headers.get("location")!).pathname, "/newsletter/49");
    loaded.fake.publishedError = false;

    // The subscriber query answers with an error.
    loaded.fake.subscriberError = "XX000";
    // The reader still goes to the gate (the same place as "not a subscriber"), but the failure is REPORTED in the
    // log, not swallowed: otherwise a broken database would look exactly like a reader who is not signed in.
    const { value: b, lines } = await logged(() => ask(loaded, "/newsletter/49/read", { cookie: "sp_token=tok" }));
    assert.equal(b.status, 307);
    assert.deepEqual(headersOf(b), PRIVATE);
    assert.equal(new URL(b.headers.get("location")!).pathname, "/newsletter/49");
    assert.match(lines, /Could not show issue 49 in the browser/);
    assert.match(lines, /Database error while reading a subscriber: XX000/);
    loaded.fake.subscriberError = null;
    // And a reader who is simply not a subscriber is NOT an error: nothing is logged.
    const quietly = await logged(() => ask(loaded, "/newsletter/49/read", { cookie: "sp_token=somebody-else" }));
    assert.equal(quietly.value.status, 307);
    assert.equal(quietly.lines, "");

    // The address segment cannot be read at all.
    const unreadable = Promise.reject(new Error("no params"));
    unreadable.catch(() => {});
    const c = await quiet(() => ask(loaded, "/newsletter/49/read", { cookie: "sp_token=tok", params: unreadable }));
    assert.equal(c.status, 307);
    assert.deepEqual(headersOf(c), PRIVATE);
    assert.equal(new URL(c.headers.get("location")!).pathname, "/newsletter");
  });
});

Deno.test("route: the link in the address is never used as the cookie, and the cookie never as the link", async () => {
  await withEnv(GOOD_ENV, async () => {
    const loaded = await loadRoute();
    loaded.fake.published.push({ issue_number: 49, issue_date: "2026-12-04", published_markdown: FULL_ISSUE });
    loaded.fake.rows.set(49, draft(FULL_ISSUE));
    loaded.fake.subscribers.push({ id: "s", unsubscribe_token: "tok", status: "active", referral_count: 1 });
    // pv=tok with no cookie: not a subscriber lookup, and no page.
    const a = await ask(loaded, "/newsletter/49/read?pv=tok");
    assert.equal(await a.text(), expiredPreviewPage(SITE));
    assert.deepEqual(loaded.fake.queries, []);
    // A good preview in the cookie slot opens nothing.
    const good = signPreview(KEY, 49, Date.now() + PREVIEW_MS)!;
    const b = await ask(loaded, "/newsletter/49/read", { cookie: `sp_token=${good}` });
    assert.equal(b.status, 307);
    assert.equal(new URL(b.headers.get("location")!).pathname, "/newsletter/49");
    assert.ok(!loaded.fake.calls.includes("row:49"));
    // An empty link is no link.
    const c = await ask(loaded, "/newsletter/49/read?pv=");
    assert.equal(c.status, 307);
  });
});

/** The page's script elements, whole. */
const scriptTags = (page: string) => [...page.matchAll(/<script\b[^>]*>[^]*?<\/script>/gi)].map((m) => m[0]);
/** What a policy calls a script, worked out here from its text: 'sha256-' and the base 64 of its SHA-256. */
const sourceOf = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

Deno.test("route: the headers it really sends name the one script on the page by its hash, for a subscriber and for both kinds of preview; the expired page has no bar", async () => {
  await withEnv(GOOD_ENV, async () => {
    const loaded = await loadRoute();
    loaded.fake.published.push({ issue_number: 49, issue_date: "2026-12-04", published_markdown: FULL_ISSUE });
    loaded.fake.subscribers.push({ id: "s", unsubscribe_token: "tok", status: "active", referral_count: 1 });
    loaded.fake.rows.set(49, draft(FULL_ISSUE));
    const good = signPreview(KEY, 49, Date.now() + PREVIEW_MS)!;
    const answers = {
      subscriber: await ask(loaded, "/newsletter/49/read", { cookie: "sp_token=tok" }),
      draftPreview: await ask(loaded, `/newsletter/49/read?pv=${good}`),
    };
    // The same issue once it is published: the other kind of preview.
    loaded.fake.rows.set(49, { ...draft(FULL_ISSUE), status: "sent", published_markdown: FULL_ISSUE, published_at: "2026-12-04T13:00:00Z" });
    const livePreview = await ask(loaded, `/newsletter/49/read?pv=${good}`);
    for (const [name, res] of Object.entries({ ...answers, livePreview })) {
      assert.equal(res.status, 200, name);
      assert.deepEqual(headersOf(res), PRIVATE, name);
      const csp = res.headers.get("content-security-policy")!;
      const body = await res.text();
      // The one script on the page is the progress bar's; the header lets exactly that text run, by its hash, and nothing else.
      const tags = scriptTags(body);
      assert.equal(tags.length, 1, name);
      assert.match(tags[0], /^<script>[^\r\n]+<\/script>$/, name);
      const text = tags[0].slice("<script>".length, -"</script>".length);
      assert.equal(csp.match(/script-src ([^;]*)/)![1], sourceOf(text), name);
      assert.equal(csp.match(/script-src ([^;]*)/)![1], "'sha256-ogaClTISOro9oqFlIs7vJ4rYB2VRINhywwc6/Spcyy4='", `${name}: the script changed, its hash is now ${sourceOf(text)}`);
      assert.ok(!/script-src[^;]*('unsafe-|'nonce-|'strict-dynamic'|https:|\*)/.test(csp), name);
      // The bar is on the page, hidden from screen readers.
      assert.ok(body.includes('<div id="tp-read-progress" aria-hidden="true"><div id="tp-read-fill"></div></div>'), name);
    }
    // The expired page carries the same headers (same policy, nothing to run) and has no bar and no script.
    const expiredRes = await ask(loaded, "/newsletter/49/read?pv=junk");
    assert.equal(expiredRes.status, 200);
    assert.deepEqual(headersOf(expiredRes), PRIVATE);
    const expiredBody = await expiredRes.text();
    assert.equal(expiredBody, expiredPreviewPage(SITE));
    assert.ok(scriptTags(expiredBody).length === 0 && !expiredBody.includes("tp-read"));
    // A redirect has the same headers and no page at all.
    const redirect = await ask(loaded, "/newsletter/49/read");
    assert.equal(redirect.status, 307);
    assert.deepEqual(headersOf(redirect), PRIVATE);
  });
});
