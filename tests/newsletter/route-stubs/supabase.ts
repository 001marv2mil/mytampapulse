// A small stand-in for "@supabase/supabase-js", for running the real read route under Deno in tests/newsletter/read-route.test.ts.
// It remembers how the client was made and what was asked, and answers from the test's fake rows.
import type { RouteFake } from "./state.ts";

const fake = () => (globalThis as unknown as { __routeFake: RouteFake }).__routeFake;

export function createClient(url: string, key: string, options: unknown) {
  fake().clients.push({ url, key, options });
  return {
    from(table: string) {
      const asked = { table, select: "", filters: [] as [string, string][] };
      const chain = {
        select(columns: string) {
          asked.select = columns;
          return chain;
        },
        eq(column: string, value: string) {
          asked.filters.push([column, value]);
          return chain;
        },
        async maybeSingle() {
          fake().queries.push(asked);
          if (fake().subscriberError) return { data: null, error: { code: fake().subscriberError } };
          const row = fake().subscribers.find((candidate) => asked.filters.every(([column, value]) => String(candidate[column]) === value)) ?? null;
          return { data: row, error: null };
        },
      };
      return chain;
    },
  };
}
