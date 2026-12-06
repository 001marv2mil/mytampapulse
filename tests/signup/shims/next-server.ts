// The parts of next/server the signup routes use.
export class NextRequest extends Request {}

export class NextResponse extends Response {
  static override json(body: unknown, init: ResponseInit = {}): NextResponse {
    const headers = new Headers(init.headers);
    headers.set("content-type", "application/json");
    return new NextResponse(JSON.stringify(body), { ...init, headers });
  }
}
