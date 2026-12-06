import { NextRequest, NextResponse } from "next/server";
import { verifyGithubOidc } from "@/lib/github-oidc";
import { submitDraft } from "@/lib/newsletter-engine";
import { supabaseStore } from "@/lib/newsletter-store";

// POST /api/newsletter/draft  { issue_date, markdown }
// The weekly writer hands its draft in here. It proves it is that workflow with
// the identity token GitHub issues to the run, so there is no password to store.
// Saving a draft publishes and emails nothing.

export const dynamic = "force-dynamic";

const AUDIENCE = "tampa-pulse-newsletter";
const REPOSITORY = "001marv2mil/mytampapulse";
const REF = "refs/heads/main";
const WORKFLOW_REF = `${REPOSITORY}/.github/workflows/generate-newsletter.yml@${REF}`;
const JWKS_URL = "https://token.actions.githubusercontent.com/.well-known/jwks";
const MAX_BODY_CHARS = 500_000;

async function getJwks() {
  const res = await fetch(JWKS_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`GitHub key list answered ${res.status}`);
  return res.json();
}

export async function POST(req: NextRequest) {
  try {
    const header = req.headers.get("authorization") ?? "";
    const claims = header.startsWith("Bearer ")
      ? await verifyGithubOidc(header.slice(7), {
          getJwks,
          now: Date.now,
          repository: REPOSITORY,
          audience: AUDIENCE,
          ref: REF,
          workflowRef: WORKFLOW_REF,
        })
      : null;
    if (!claims) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.NEXT_PUBLIC_SUPABASE_URL) {
      return NextResponse.json({ error: "Newsletter database is not configured" }, { status: 503 });
    }

    let body: { issue_date?: unknown; markdown?: unknown } | null = null;
    try {
      const text = await req.text();
      if (text.length <= MAX_BODY_CHARS) body = JSON.parse(text);
    } catch {
      body = null;
    }
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const reply = await submitDraft(
      { store: supabaseStore, now: Date.now },
      {
        issueDate: body.issue_date,
        markdown: body.markdown,
        // Only a person pressing "Run workflow" may overwrite a waiting draft.
        replace: claims.event_name === "workflow_dispatch",
      }
    );
    return NextResponse.json(reply.body, { status: reply.status });
  } catch (err) {
    console.error("Newsletter draft error:", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
