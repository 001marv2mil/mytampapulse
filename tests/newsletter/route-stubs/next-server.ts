// A small stand-in for "next/server", for running the real read route under Deno in tests/newsletter/read-route.test.ts.
// Only what the route uses: a request with cookies, and a redirect.

export class NextRequest extends Request {
  get cookies() {
    const jar = new Map<string, string>();
    for (const part of (this.headers.get("cookie") ?? "").split(";")) {
      const at = part.indexOf("=");
      if (at > 0) jar.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
    }
    return {
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) as string } : undefined),
    };
  }
}

export const NextResponse = {
  /** Like Next's: a response with no body, a Location, and headers that can still be set. */
  redirect(url: URL | string, status = 307) {
    return new Response(null, { status, headers: { location: String(url) } });
  },
};
