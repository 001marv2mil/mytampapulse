// lib/security.ts imports Upstash for rate limiting. The tests leave its
// variables unset, so nothing here is ever used.
export class Ratelimit {
  constructor(_options: unknown) {}
  static slidingWindow(_count: number, _window: string): never {
    throw new Error("rate limiting is not part of these tests");
  }
  limit(_key: string): Promise<{ success: boolean; limit: number; remaining: number; reset: number }> {
    return Promise.reject(new Error("rate limiting is not part of these tests"));
  }
}
export class Redis {
  constructor(_options: unknown) {}
}
