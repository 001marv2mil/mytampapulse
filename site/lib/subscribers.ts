// Reading email addresses, finding a subscriber by one, and the link that lets
// someone who unsubscribed come back. Server only.
import { createHash, createHmac, timingSafeEqual } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/** The one spelling an address is compared and stored in. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * One spelling per inbox: a "+tag" is dropped, and Gmail ignores dots and treats
 * googlemail.com as gmail.com. For comparing only, never to send to or store.
 */
export function mailboxOf(email: string): string {
  const address = normalizeEmail(email);
  const at = address.lastIndexOf("@");
  if (at < 0) return address;
  let local = address.slice(0, at);
  let domain = address.slice(at + 1);
  local = local.split("+")[0] || local;
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replace(/\./g, "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
}

/**
 * False for spellings that can reach an inbox while looking like another address:
 * invisible or look-alike characters, and stray dots in the domain. Use it as
 * well as isValidEmail, not instead of it.
 */
export function isPlainEmail(email: string): boolean {
  const address = email.trim();
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return /^[\x21-\x7e]+$/.test(address) && !domain.startsWith(".") && !domain.endsWith(".") && !domain.includes("..");
}

export interface ExistingSubscriber {
  id: string;
  email: string;
  unsubscribe_token: string;
  status: string;
}

// ilike ignores case but treats % _ * as wildcards.
const literal = (text: string) => text.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "_");

/**
 * The record for this address, whatever capitals it was typed with. Signup used
 * to store addresses as typed, so an exact match is not enough: "Jo@x.com" would
 * slip in beside an unsubscribed "jo@x.com" and subscribe them again.
 * If any copy is active the address is subscribed, so that one is returned.
 * An address with no record of its own still finds someone who unsubscribed
 * under another spelling of the same inbox (see mailboxOf).
 */
export async function findSubscriber(
  client: SupabaseClient,
  email: string
): Promise<{ subscriber: ExistingSubscriber | null; error: { message: string } | null }> {
  const wanted = normalizeEmail(email);
  const select = () => client.from("subscribers").select("id, email, unsubscribe_token, status");

  // Wildcards are escaped, then the exact address is confirmed.
  const exact = await select().ilike("email", literal(wanted)).limit(20);
  if (exact.error) return { subscriber: null, error: exact.error };

  const same = ((exact.data ?? []) as ExistingSubscriber[]).filter((row) => normalizeEmail(row.email) === wanted);
  const subscriber =
    same.find((row) => row.status === "active") ??
    same.find((row) => row.status === "unsubscribed") ??
    same[0] ??
    null;
  if (subscriber) return { subscriber, error: null };

  // Nothing under this spelling. The pattern is deliberately wide (Gmail dots can
  // be anywhere); mailboxOf decides what really is the same inbox.
  const mailbox = mailboxOf(wanted);
  const at = mailbox.lastIndexOf("@");
  const local = mailbox.slice(0, at);
  const domain = mailbox.slice(at + 1);
  const pattern = domain === "gmail.com"
    ? `${Array.from(local, literal).join("%")}%@g%mail.com`
    : `${literal(local)}%@${literal(domain)}`;
  const left = await select().eq("status", "unsubscribed").ilike("email", pattern).limit(1000);
  if (left.error) return { subscriber: null, error: left.error };

  const former = ((left.data ?? []) as ExistingSubscriber[]).find((row) => mailboxOf(row.email) === mailbox);
  return { subscriber: former ?? null, error: null };
}

// ── Coming back after unsubscribing ──────────────────────────────────────────
// The link is signed with a key only the server holds, so only the person who
// received that email can use it. The unsubscribe token will not do: it is in
// every email, including ones people forward.

const DAY_MS = 86_400_000;
export const RESUBSCRIBE_LINK_DAYS = 7;

function sign(subscriberId: string, lastDay: number): string | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return null;
  return createHmac("sha256", key).update(`resubscribe:${subscriberId}:${lastDay}`).digest("hex");
}

/** Null when the server key is missing: then no link is made, and none is accepted. */
export function resubscribeToken(subscriberId: string): string | null {
  // Counted in whole days, so a repeat request on the same day makes the same email.
  const lastDay = Math.floor(Date.now() / DAY_MS) + RESUBSCRIBE_LINK_DAYS;
  const signature = sign(subscriberId, lastDay);
  return signature && `${subscriberId}.${lastDay}.${signature}`;
}

/** The subscriber the link was made for, or null if it was altered or has expired. */
export function readResubscribeToken(token: unknown): string | null {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [subscriberId, lastDay, signature] = parts;

  const expected = sign(subscriberId, Number(lastDay));
  // Compared as hashes so the time taken says nothing about the signature.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (!expected || !timingSafeEqual(digest(signature), digest(expected))) return null;
  return Math.floor(Date.now() / DAY_MS) <= Number(lastDay) ? subscriberId : null;
}
