// Shared setup for the signup tests: the real route files, with stand-ins for
// Next, Supabase, Resend and Stripe (see import_map.json). No network, no
// database, no real mail, nothing installed. From the repo root, in PowerShell:
//
//   $env:DENO_NO_PACKAGE_JSON='1'; deno test --sloppy-imports --no-lock --no-config
//     --import-map=tests/signup/import_map.json --allow-read --allow-env tests/
import { NextRequest } from "./shims/next-server.ts";
import { mail } from "./shims/resend.ts";
import { db, type Row } from "./shims/supabase.ts";

export { db, mail };

export const SITE = "https://mytampapulse.com";
export const HOUR = 60 * 60 * 1000;
export const START = Date.parse("2026-12-01T12:00:00Z");
export const clock = { t: START };
Date.now = () => clock.t;

/** A clean world. Every test starts with this. */
export function reset() {
  Deno.env.set("NEXT_PUBLIC_SUPABASE_URL", "https://database.invalid");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-only-service-role-value");
  Deno.env.set("RESEND_API_KEY", "test-only-resend-value");
  Deno.env.set("STRIPE_SECRET_KEY", "test-only-stripe-value");
  for (const name of ["NEXT_PUBLIC_SITE_URL", "SPONSOR_NOTIFY_EMAIL", "META_CAPI_TOKEN", "UPSTASH_REDIS_REST_URL"]) {
    Deno.env.delete(name);
  }
  db.reset();
  mail.reset();
  clock.t = START;
}

export function addSubscriber(email: string, extra: Row = {}): Row {
  const row = {
    id: crypto.randomUUID(),
    email,
    unsubscribe_token: crypto.randomUUID(),
    status: "active",
    referral_count: 0,
    ...extra,
  };
  db.rows("subscribers").push(row);
  return row;
}

type Handler = (req: never) => Promise<Response>;

export async function post(handler: Handler, body: unknown) {
  const request = new NextRequest(`${SITE}/api/test`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const response = await handler(request as never);
  return { status: response.status, body: await response.json() };
}

/** Runs something while keeping what it logs, so tests stay quiet and can look. */
export async function logged<T>(run: () => Promise<T>): Promise<{ result: T; log: string }> {
  const real = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => void lines.push(args.map((a) => JSON.stringify(a) ?? String(a)).join(" "));
  try {
    return { result: await run(), log: lines.join("\n") };
  } finally {
    console.error = real;
  }
}
