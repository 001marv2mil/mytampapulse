// A stand-in for the Resend package. No mail is sent. Idempotency keys behave as
// Resend's documentation describes them (this is a model, not the real service):
// kept for 24 hours; the same message under the same key gets the first answer
// and is not sent again; a different message under it is refused with 409.

export interface Message {
  from: string;
  to: string;
  subject: string;
  html: string;
}
export type Mail = Message & { key: string | null };
export interface SendError {
  name: string;
  statusCode: number | null;
  message: string;
}

const KEPT_MS = 24 * 60 * 60 * 1000;

export const mail = {
  /** Every request made, including repeats and refused ones. */
  requests: [] as Mail[],
  /** Only what would really have gone out. */
  sent: [] as Mail[],
  keys: new Map<string, { body: string; at: number; id: string }>(),
  /** Return a refusal for a request, or null to accept it. */
  refuse: ((_mail: Mail) => null) as (mail: Mail) => { name: string; statusCode: number | null } | null,
  to(address: string): Mail[] {
    return this.sent.filter((m) => m.to === address);
  },
  reset() {
    this.requests = [];
    this.sent = [];
    this.keys = new Map();
    this.refuse = () => null;
  },
};

export class Resend {
  constructor(_key?: string) {}

  emails = {
    send: (message: Message, options: { idempotencyKey?: string } = {}) => {
      type Reply = { data: { id: string } | null; error: SendError | null };
      const request: Mail = { ...message, key: options.idempotencyKey ?? null };
      mail.requests.push(request);
      const reply = (id: string | null, error: Omit<SendError, "message"> | null): Promise<Reply> =>
        Promise.resolve({
          data: id ? { id } : null,
          // Real Resend messages can quote the address, so this one does too.
          error: error ? { ...error, message: `refused for ${message.to}` } : null,
        });

      const refusal = mail.refuse(request);
      if (refusal) return reply(null, refusal);

      const id = `fake-${mail.requests.length}`;
      if (request.key) {
        if (request.key.length > 256) return reply(null, { name: "invalid_idempotency_key", statusCode: 400 });
        const body = JSON.stringify(message);
        const earlier = mail.keys.get(request.key);
        if (earlier && Date.now() - earlier.at < KEPT_MS) {
          return earlier.body === body
            ? reply(earlier.id, null)
            : reply(null, { name: "invalid_idempotent_request", statusCode: 409 });
        }
        mail.keys.set(request.key, { body, at: Date.now(), id });
      }
      mail.sent.push(request);
      return reply(id, null);
    },
  };
}
