// When an issue should go out and when it can no longer be sent. All results are
// epoch milliseconds. issueDate is the issue's own date, "YYYY-MM-DD".

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const EASTERN = "America/New_York";

// How far Eastern wall-clock time is from UTC at a given moment (negative).
function easternOffset(instant: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: EASTERN,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - instant;
}

/** 8:00 AM Eastern on the day before the issue date. */
export function proposedAt(issueDate: string): number {
  const wall = Date.parse(`${issueDate}T00:00:00Z`) - DAY + 8 * HOUR;
  // Two passes so the offset is the one in force at the result, not at the guess.
  const guess = wall - easternOffset(wall);
  return wall - easternOffset(guess);
}

/** The end of the Sunday after a Friday issue date (05:00 UTC on the Monday). */
export function expiresAt(issueDate: string): number {
  return Date.parse(`${issueDate}T00:00:00Z`) + 3 * DAY + 5 * HOUR;
}
