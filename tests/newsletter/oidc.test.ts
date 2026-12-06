// A locally made RSA key stands in for GitHub's.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { type GithubClaims, verifyGithubOidc } from "../../site/lib/github-oidc.ts";

const REPOSITORY = "owner/site";
const NOW = Date.parse("2026-12-02T10:17:00Z");
const seconds = NOW / 1000;

const algorithm = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};
const keys = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
const otherKeys = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
const publicJwk = await crypto.subtle.exportKey("jwk", keys.publicKey);

const options = {
  getJwks: async () => ({ keys: [{ ...publicJwk, kid: "k1" }] }),
  now: () => NOW,
  repository: REPOSITORY,
  audience: "tampa-pulse-newsletter",
  ref: "refs/heads/main",
  workflowRef: `${REPOSITORY}/.github/workflows/generate-newsletter.yml@refs/heads/main`,
};

const good: GithubClaims = {
  iss: "https://token.actions.githubusercontent.com",
  aud: "tampa-pulse-newsletter",
  exp: seconds + 300,
  nbf: seconds - 300,
  repository: REPOSITORY,
  ref: "refs/heads/main",
  workflow_ref: options.workflowRef,
  event_name: "schedule",
};

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

async function sign(claims: object, header: object = { alg: "RS256", kid: "k1", typ: "JWT" }, key = keys.privateKey) {
  const body = `${encode(header)}.${encode(claims)}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(signature).toString("base64url")}`;
}

Deno.test("a genuine token from the writer workflow passes", async () => {
  const claims = await verifyGithubOidc(await sign(good), options);
  assert.equal(claims?.event_name, "schedule");
  const manual = await verifyGithubOidc(await sign({ ...good, event_name: "workflow_dispatch" }), options);
  assert.equal(manual?.event_name, "workflow_dispatch");
});

Deno.test("a minute of clock difference is tolerated", async () => {
  assert.ok(await verifyGithubOidc(await sign({ ...good, exp: seconds - 30, nbf: seconds + 30 }), options));
});

const wrong: [string, object][] = [
  ["audience", { aud: "something-else" }],
  ["issuer", { iss: "https://example.com" }],
  ["repository", { repository: "someone/fork" }],
  ["ref", { ref: "refs/heads/other" }],
  ["workflow", { workflow_ref: `${REPOSITORY}/.github/workflows/other.yml@refs/heads/main` }],
  ["pull request event", { event_name: "pull_request" }],
  ["push event", { event_name: "push" }],
  ["expired", { exp: seconds - 120 }],
  ["not yet valid", { nbf: seconds + 120 }],
  ["no expiry", { exp: undefined }],
  ["no start time", { nbf: undefined }],
];

for (const [name, change] of wrong) {
  Deno.test(`rejected: wrong ${name}`, async () => {
    assert.equal(await verifyGithubOidc(await sign({ ...good, ...change }), options), null);
  });
}

Deno.test("rejected: signed with a different key", async () => {
  const forged = await sign(good, { alg: "RS256", kid: "k1" }, otherKeys.privateKey);
  assert.equal(await verifyGithubOidc(forged, options), null);
});

Deno.test("rejected: a key id GitHub does not publish", async () => {
  assert.equal(await verifyGithubOidc(await sign(good, { alg: "RS256", kid: "k2" }), options), null);
});

Deno.test("rejected: alg none, other algorithms and a missing signature", async () => {
  assert.equal(await verifyGithubOidc(`${encode({ alg: "none", kid: "k1" })}.${encode(good)}.`, options), null);
  assert.equal(await verifyGithubOidc(await sign(good, { alg: "HS256", kid: "k1" }), options), null);
  const [header, body] = (await sign(good)).split(".");
  assert.equal(await verifyGithubOidc(`${header}.${body}.`, options), null);
});

Deno.test("rejected: payload changed after signing", async () => {
  const [header, , signature] = (await sign({ ...good, event_name: "schedule" })).split(".");
  const tampered = `${header}.${encode({ ...good, event_name: "workflow_dispatch" })}.${signature}`;
  assert.equal(await verifyGithubOidc(tampered, options), null);
});

Deno.test("rejected: not a token at all", async () => {
  for (const junk of ["", "abc", "a.b.c", "....", `${encode(null)}.${encode(null)}.x`]) {
    assert.equal(await verifyGithubOidc(junk, options), null, junk);
  }
});
