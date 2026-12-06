// A stand-in for Stripe: checkout sessions come from this map.
// deno-lint-ignore no-explicit-any
export const sessions = new Map<string, any>();

class Stripe {
  constructor(_key: string) {}
  checkout = {
    sessions: {
      retrieve: (id: string): Promise<Stripe.Checkout.Session> =>
        sessions.has(id) ? Promise.resolve(sessions.get(id)) : Promise.reject(new Error("no such session")),
    },
  };
}

declare namespace Stripe {
  namespace Checkout {
    // deno-lint-ignore no-explicit-any
    type Session = any;
  }
}

export default Stripe;
