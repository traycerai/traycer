/** Whether a list's filter counts are as new as its rows. */
export type FilterCountsState = "current" | "behind";

/**
 * The filter counts are the slow part of a task list's answer, and only a list
 * with a filter menu draws them. While one is on screen every read asks for
 * them, so its rows and counts change in one step. Otherwise a refresh of the
 * plain list keeps the counts it has, which then fall behind its rows.
 */
const surfaces = new Set<symbol>();
/** Page identities whose counts are older than their rows. */
const behind = new Set<string>();

/** Until the returned call, this window's reads ask for the counts. */
export function showFilterCounts(): () => void {
  const surface = Symbol("filter counts");
  surfaces.add(surface);
  return () => {
    surfaces.delete(surface);
  };
}

export function filterCountsOnScreen(): boolean {
  return surfaces.size > 0;
}

export function filterCountsState(identity: string): FilterCountsState {
  return behind.has(identity) ? "behind" : "current";
}

export function noteFilterCounts(
  identity: string,
  state: FilterCountsState,
): void {
  if (state === "behind") behind.add(identity);
  else behind.delete(identity);
}
