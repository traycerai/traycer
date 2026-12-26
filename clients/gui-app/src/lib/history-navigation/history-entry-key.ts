/**
 * The stable key of the entry a location names, or `null` when the router has
 * not stamped one - a document the app did not navigate to.
 *
 * Read defensively rather than through a declared shape. `HistoryState` is an
 * augmentable interface that promises nothing about `__TSR_key`; the router
 * stamps it, but a session restored into an entry someone else pushed carries
 * whatever that writer put there.
 */
export function readHistoryEntryKey(location: {
  readonly state: unknown;
}): string | null {
  const state: unknown = location.state;
  if (typeof state !== "object" || state === null) return null;
  if (!("__TSR_key" in state)) return null;
  const key: unknown = state.__TSR_key;
  return typeof key === "string" ? key : null;
}
