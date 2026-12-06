// Emails that anyone can set off by typing an address into a form are limited
// per inbox, with no database change.
//
// The Resend package only sends our key as an Idempotency-Key header. The rest
// happens on Resend's side, as its documentation describes it: a key is kept for
// 24 hours; the same message under the same key is answered as the first one was
// and not sent again; a different message under it, or one still in progress, is
// refused. The once-a-day key has no date in it, because a date would let two
// emails out a few minutes apart around midnight. Nothing here counts or checks
// sends itself.
import { createHash } from "crypto";
import type { Resend } from "resend";
import { mailboxOf } from "./subscribers";

type Message = { from: string; to: string; subject: string; html: string };

export function onceKey(purpose: string, email: string): string {
  // One key per inbox however it is spelled. Hashed, so the key holds no address.
  return `${purpose}/${createHash("sha256").update(mailboxOf(email)).digest("hex")}`;
}

// A repeat being held back, not a failure.
const HELD_BACK = ["invalid_idempotent_request", "concurrent_idempotent_requests"];

async function sendWithKey(resend: Resend, purpose: string, idempotencyKey: string, message: Message): Promise<void> {
  // Resend reports failures in the result rather than throwing.
  const { error } = await resend.emails.send(message, { idempotencyKey });
  // Only the name and status are logged: Resend's messages can quote the address.
  if (error && !HELD_BACK.includes(error.name)) {
    console.error(`${purpose} email failed:`, error.name, error.statusCode);
  }
}

/** The message must hold nothing the caller typed apart from the address it goes to. */
export function sendOncePer24h(resend: Resend, purpose: string, message: Message): Promise<void> {
  return sendWithKey(resend, purpose, onceKey(purpose, message.to), message);
}

/**
 * For mail the owner of an address may fairly want again soon: at most one per
 * inbox in each stretch of this many minutes, counted by the clock.
 */
export function sendOncePerWindow(resend: Resend, purpose: string, minutes: number, message: Message): Promise<void> {
  const stretch = Math.floor(Date.now() / (minutes * 60_000));
  return sendWithKey(resend, purpose, `${onceKey(purpose, message.to)}/${stretch}`, message);
}
