import type { Store } from "../../../site/lib/newsletter-engine.ts";

// The one thing the signup routes ask the newsletter store.
export function getLatestPublishedNumber(): Promise<number> {
  return Promise.resolve(49);
}

// For the HQ route test, which puts its own fake store here.
export let supabaseStore: Store;
export function useStore(store: Store) {
  supabaseStore = store;
}
