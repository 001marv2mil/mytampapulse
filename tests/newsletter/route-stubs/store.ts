// A small stand-in for "@/lib/newsletter-store", for running the real read route under Deno in tests/newsletter/read-route.test.ts.
import type { RouteFake } from "./state.ts";

const fake = () => (globalThis as unknown as { __routeFake: RouteFake }).__routeFake;

export async function getIssueRow(issueNumber: number) {
  fake().calls.push(`row:${issueNumber}`);
  return fake().rows.get(issueNumber) ?? null;
}

export async function getPublishedIssues() {
  fake().calls.push("published");
  if (fake().publishedError) throw new Error("the list is down");
  return fake().published;
}
