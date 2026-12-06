// An in-memory stand-in for the parts of supabase-js the signup code uses. Like
// the real one, a query does nothing until it is awaited, only the selected
// columns come back, and one subscriber per exact (case-sensitive) address.

// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>;
export interface Write {
  table: string;
  op: string;
  values: Row | Row[] | null;
}
export interface Failure {
  message: string;
  code?: string;
}
// deno-lint-ignore no-explicit-any
type Result = { data: any; error: Failure | null };

export const db = {
  tables: {} as Record<string, Row[]>,
  writes: [] as Write[],
  /** Return a failure to make that kind of request on that table fail. */
  fail: ((_table: string, _op: string) => null) as (table: string, op: string) => Failure | null,
  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  },
  reset() {
    this.tables = {};
    this.writes = [];
    this.fail = () => null;
  },
};

const UNIQUE: Record<string, string> = { subscribers: "email", awp_orders: "session_id" };

// LIKE with backslash escapes, ignoring case. PostgREST reads "*" as "%".
function like(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    let c = pattern[i];
    if (c === "%" || c === "*") {
      out += ".*";
      continue;
    }
    if (c === "_") {
      out += ".";
      continue;
    }
    if (c === "\\") c = pattern[++i] ?? "";
    out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "is");
}

class Query implements PromiseLike<Result> {
  private op = "select";
  private values: Row | Row[] | null = null;
  private filters: ((row: Row) => boolean)[] = [];
  private max = Infinity;
  private shape: "many" | "single" | "maybe" = "many";
  private columns: string | null = null;

  constructor(private table: string) {}

  select(columns = "*") {
    this.columns = columns;
    return this;
  }
  insert(values: Row | Row[]) {
    this.op = "insert";
    this.values = values;
    return this;
  }
  update(values: Row) {
    this.op = "update";
    this.values = values;
    return this;
  }
  upsert(values: Row | Row[], _options?: unknown) {
    this.op = "upsert";
    this.values = values;
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  ilike(column: string, pattern: string) {
    const match = like(pattern);
    this.filters.push((row) => typeof row[column] === "string" && match.test(row[column]));
    return this;
  }
  limit(count: number) {
    this.max = count;
    return this;
  }
  single() {
    this.shape = "single";
    return this;
  }
  maybeSingle() {
    this.shape = "maybe";
    return this;
  }

  then<A = Result, B = never>(
    onDone?: ((value: Result) => A | PromiseLike<A>) | null,
    onError?: ((reason: unknown) => B | PromiseLike<B>) | null
  ): Promise<A | B> {
    return Promise.resolve().then(() => this.run()).then(onDone, onError);
  }

  private run(): Result {
    const failure = db.fail(this.table, this.op);
    if (failure) return { data: null, error: failure };

    const rows = db.rows(this.table);
    const matching = () => rows.filter((row) => this.filters.every((keep) => keep(row)));
    if (this.op !== "select") db.writes.push({ table: this.table, op: this.op, values: this.values });

    let found: Row[];
    if (this.op === "insert" || this.op === "upsert") {
      found = [];
      for (const value of [this.values!].flat()) {
        const unique = UNIQUE[this.table];
        if (this.op === "insert" && unique && rows.some((row) => row[unique] === value[unique])) {
          return { data: null, error: { code: "23505", message: "duplicate key value" } };
        }
        const defaults = this.table === "subscribers"
          ? { id: crypto.randomUUID(), unsubscribe_token: crypto.randomUUID(), status: "active", referral_count: 0 }
          : {};
        const row = { ...defaults, ...value };
        rows.push(row);
        found.push(row);
      }
    } else {
      found = matching().slice(0, this.max);
      if (this.op === "update") for (const row of found) Object.assign(row, this.values);
    }

    // A write hands rows back only when .select() was asked for.
    if (this.columns === null) return { data: null, error: null };
    const names = this.columns.split(",").map((c) => c.trim());
    const data = found.map((row) =>
      names.includes("*") ? { ...row } : Object.fromEntries(names.map((name) => [name, row[name]]))
    );

    if (this.shape === "many") return { data, error: null };
    if (data.length === 1) return { data: data[0], error: null };
    if (data.length === 0 && this.shape === "maybe") return { data: null, error: null };
    return { data: null, error: { code: "PGRST116", message: "not exactly one row" } };
  }
}

export interface SupabaseClient {
  from(table: string): Query;
}

export function createClient(_url: string, _key: string, _options?: unknown): SupabaseClient {
  return { from: (table: string) => new Query(table) };
}
