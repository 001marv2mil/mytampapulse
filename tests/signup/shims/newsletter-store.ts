// The one thing the signup routes ask the newsletter store.
export function getLatestPublishedNumber(): Promise<number> {
  return Promise.resolve(49);
}
