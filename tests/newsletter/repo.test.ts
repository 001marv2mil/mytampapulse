// Checks on the files themselves: the old unapproved send paths must stay gone.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const exists = (path: string) => existsSync(new URL(path, root));
const read = (path: string) => readFileSync(new URL(path, root), "utf-8").replace(/\r\n/g, "\n");

// Every source file under site/, skipping what is installed or built.
function sourceFiles(dir: string): string[] {
  return readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", ".next", ".vercel"].includes(entry.name)) return [];
    const path = `${dir}${encodeURIComponent(entry.name)}`;
    if (entry.isDirectory()) return sourceFiles(`${path}/`);
    return /\.(ts|tsx|mts|js|jsx|mjs|json)$/.test(entry.name) ? [path] : [];
  });
}

Deno.test("the old send route and send workflow are gone", () => {
  assert.ok(!exists("site/app/api/send-newsletter"));
  assert.ok(!exists(".github/workflows/send-newsletter.yml"));
  assert.ok(!exists("site/scripts/check-issue.mts"));
  for (const path of sourceFiles("site/")) {
    assert.ok(!read(path).includes("api/send-newsletter"), path);
  }
});

Deno.test("Vercel has no scheduled job", () => {
  assert.equal(JSON.parse(read("site/vercel.json")).crons, undefined);
});

Deno.test("nothing on the site reads newsletter files from the repository", () => {
  const files = sourceFiles("site/");
  assert.ok(files.length > 50, "the walk found too little to mean anything");
  for (const path of files) {
    const text = read(path);
    assert.ok(!/content[\/\\]+newsletters/.test(text), path);
    assert.ok(!/["'`]content["'`]\s*,\s*["'`]newsletters["'`]/.test(text), path);
  }
  assert.ok(!read("site/next.config.ts").includes("outputFileTracingIncludes"));
  assert.ok(!/from ["'](node:)?(fs|path)["']/.test(read("site/lib/newsletter-parser.ts")));
});

Deno.test("the writer workflow can prove who it is but cannot change the repository", () => {
  const yml = read(".github/workflows/generate-newsletter.yml");
  assert.match(yml, /\n  id-token: write\b/);
  assert.match(yml, /\n  contents: read\b/);
  assert.ok(!/contents:\s*write/.test(yml));
  assert.ok(!/git\s+(add|commit|push)/.test(yml));
  // Wednesday night in Tampa is already Thursday in UTC, which is what GitHub's schedule uses
  assert.match(yml, /cron: '17 1 \* \* 4'/);
  assert.match(yml, /cron: '17 4 \* \* 4'/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /NEWSLETTER_OUTPUT_DIR: \$\{\{ runner\.temp \}\}\/draft/);
  assert.match(yml, /audience=tampa-pulse-newsletter/);
  assert.match(yml, /https:\/\/www\.mytampapulse\.com\/api\/newsletter\/draft/);
  // The log is public: no tracing, and neither the draft nor the token is printed.
  assert.ok(!/set -[a-z]*x/.test(yml));
  assert.ok(!/(echo|cat|printf)[^\n]*(\$token|body\.json|\$\{drafts|ACTIONS_ID_TOKEN)/.test(yml));
  assert.ok(!yml.includes("CRON_SECRET"));
});

Deno.test("the writer writes a dated draft and does not number issues", () => {
  const py = read("automation/generate_newsletter.py");
  assert.ok(!py.includes("determine_issue_number"));
  assert.ok(!py.includes("issue_num"));
  assert.match(py, /NEWSLETTER_OUTPUT_DIR/);
  assert.match(py, /f'draft-\{issue_date\}\.md'/);
  assert.ok(!/['"]content['"]/.test(py));
  assert.ok(!/Vercel cron/.test(py));
});

Deno.test("the database script locks the table and stops double sends", () => {
  const sql = read("site/supabase/migrations/20261129_newsletter_issues.sql");
  assert.match(sql, /create table if not exists newsletter_issues/);
  assert.match(sql, /check \(issue_number >= 49\)/);
  assert.match(sql, /alter table newsletter_issues enable row level security;/);
  assert.ok(!/create policy/i.test(sql));
  assert.match(sql, /create unique index if not exists newsletter_sends_once_49\s+on newsletter_sends \(issue_number, subscriber_id\)\s+where issue_number >= 49;/);
});

// New Supabase tables are no longer opened to the service key by themselves:
// without this the website gets "permission denied" on its own table.
Deno.test("the database script lets the server key, and only it, use the new table", () => {
  const sql = read("site/supabase/migrations/20261129_newsletter_issues.sql").replace(/--.*$/gm, "");
  const grants = [...sql.matchAll(/\bgrant\s+([\s\S]*?)\s+on\s+(?:table\s+)?([\w.]+)\s+to\s+([^;]+);/gi)].map((m) => ({
    rights: m[1].split(",").map((r) => r.trim().toLowerCase()),
    table: m[2].toLowerCase().replace(/^public\./, ""),
    roles: m[3].trim().toLowerCase(),
    at: m.index!,
  }));
  // The send records are an older table, but the website now also deletes from it
  // (a send the mail service refused), which nothing did before.
  assert.deepEqual(grants.map((g) => [g.table, g.roles]), [["newsletter_issues", "service_role"], ["newsletter_sends", "service_role"]]);
  assert.ok(grants[0].at > sql.indexOf("create table"), "the table has to exist first");
  assert.ok(grants.at(-1)!.at < sql.lastIndexOf("select issue_number"), "the check query stays last");

  // Everything the website does with those tables is covered.
  const store = read("site/lib/newsletter-store.ts");
  const usedOn = (from: RegExp) => [...new Set([...store.matchAll(from)].map((m) => m[1]))].sort();
  const issues = usedOn(/\.from\((?:ISSUES|table)\)\s*\.(\w+)\(/g);
  const sends = usedOn(/\.from\(SENDS\)\s*\.(\w+)\(/g);
  assert.deepEqual(issues, ["insert", "select", "update"]);
  assert.deepEqual(sends, ["delete", "insert", "select"]);
  for (const right of issues) assert.ok(grants[0].rights.includes(right), `${right} on newsletter_issues`);
  for (const right of sends) assert.ok(grants[1].rights.includes(right), `${right} on newsletter_sends`);
});

// The founder approves what the preview shows, so the page must not show a
// banner or picture the preview left out.
Deno.test("the issue page takes its banner and pictures through the same rule as the preview", () => {
  const page = read("site/app/newsletter/[issue]/page.tsx");
  assert.match(page, /shownMedia\(newsletter\)/);
  assert.ok(!/newsletter\.(bannerImage|images)\b/.test(page), "the page reads an unchecked address");
});

Deno.test("the engine and its parts need no installed packages", () => {
  const pure = ["newsletter-engine", "newsletter-email", "newsletter-parser", "newsletter-time", "github-oidc", "marv-signoffs"];
  for (const name of pure) {
    const imports = [...read(`site/lib/${name}.ts`).matchAll(/^import[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
    assert.ok(imports.every((from) => from.startsWith("./")), `${name} imports ${imports.join(", ")}`);
  }
});

Deno.test("the newsletter store never falls back to the public key", () => {
  assert.ok(!read("site/lib/newsletter-store.ts").includes("ANON_KEY"));
  assert.ok(!read("site/app/api/newsletter/hq/route.ts").includes("ANON_KEY"));
  assert.ok(!read("site/app/api/newsletter/draft/route.ts").includes("ANON_KEY"));
});
