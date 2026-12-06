// Checks the identity token GitHub gives a workflow run, so the newsletter
// writer can prove which run it is without any stored password. Web Crypto only.

const ISSUER = "https://token.actions.githubusercontent.com";
const SKEW_MS = 60_000;
const ALLOWED_EVENTS = ["schedule", "workflow_dispatch"];

export interface Jwk {
  kid?: string;
  kty?: string;
  n?: string;
  e?: string;
}

export interface GithubClaims {
  iss: string;
  aud: string | string[];
  exp: number;
  nbf: number;
  repository: string;
  ref: string;
  workflow_ref: string;
  event_name: string;
}

export interface OidcOptions {
  /** GitHub's published signing keys. */
  getJwks: () => Promise<{ keys: Jwk[] }>;
  now: () => number;
  repository: string;
  audience: string;
  ref: string;
  workflowRef: string;
}

function fromBase64Url(text: string) {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const decodeJson = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64Url(part)));

/** The token's claims, or null if anything about it is wrong. */
export async function verifyGithubOidc(token: string, options: OidcOptions): Promise<GithubClaims | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  let header: { alg?: unknown; kid?: unknown } | null;
  let claims: GithubClaims | null;
  let signature: ReturnType<typeof fromBase64Url>;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
    signature = fromBase64Url(parts[2]);
  } catch {
    return null;
  }
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !claims) return null;

  const now = options.now();
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const acceptable =
    claims.iss === ISSUER &&
    audiences.includes(options.audience) &&
    typeof claims.exp === "number" &&
    typeof claims.nbf === "number" &&
    now < claims.exp * 1000 + SKEW_MS &&
    now >= claims.nbf * 1000 - SKEW_MS &&
    claims.repository === options.repository &&
    claims.ref === options.ref &&
    claims.workflow_ref === options.workflowRef &&
    ALLOWED_EVENTS.includes(claims.event_name);
  if (!acceptable) return null;

  const jwk = (await options.getJwks()).keys.find((k) => k.kid === header.kid && k.kty === "RSA");
  if (!jwk) return null;

  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const genuine = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    signature,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  return genuine ? claims : null;
}
