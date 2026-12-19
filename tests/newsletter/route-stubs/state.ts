// What the stand-ins in this folder share with the test that sets them up.
export interface RouteFake {
  clients: { url: string; key: string; options: unknown }[];
  queries: { table: string; select: string; filters: [string, string][] }[];
  calls: string[];
  rows: Map<number, { issue_date: string; status: string; markdown: string; published_markdown: string | null; published_at: string | null }>;
  published: { issue_number: number; issue_date: string; published_markdown: string }[];
  subscribers: Record<string, unknown>[];
  /** An error code for the subscriber query to answer with, or null. */
  subscriberError: string | null;
  /** Make the list of published issues throw. */
  publishedError: boolean;
}
