import assert from "node:assert/strict";
import { expiresAt, proposedAt } from "../../site/lib/newsletter-time.ts";

const iso = (ms: number) => new Date(ms).toISOString();

Deno.test("winter issue: proposed Thursday 8 AM Eastern, expires at the end of Sunday", () => {
  assert.equal(iso(proposedAt("2026-12-04")), "2026-12-03T13:00:00.000Z");
  assert.equal(iso(expiresAt("2026-12-04")), "2026-12-07T05:00:00.000Z");
});

Deno.test("summer issue: 8 AM Eastern is an hour earlier in UTC", () => {
  assert.equal(iso(proposedAt("2027-06-04")), "2027-06-03T12:00:00.000Z");
});

Deno.test("the day the clocks change still proposes 8 AM local", () => {
  // 14 March 2027 springs forward, 1 November 2026 falls back.
  assert.equal(iso(proposedAt("2027-03-15")), "2027-03-14T12:00:00.000Z");
  assert.equal(iso(proposedAt("2026-11-02")), "2026-11-01T13:00:00.000Z");
});
