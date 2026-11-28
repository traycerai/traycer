/**
 * Direct task-title writes have no queue projection. Keep their reservations
 * for the renderer, where they survive a row unmount or a session attachment.
 */
const directReservations = new Map<string, symbol>();
const listeners = new Set<() => void>();

export function hasDirectTaskTitleReservation(epicId: string): boolean {
  return directReservations.has(epicId);
}

export function subscribeToDirectTaskTitleReservations(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function tryReserveDirectTaskTitle(
  epicId: string,
  isLiveTitleBusy: () => boolean,
): (() => void) | null {
  if (directReservations.has(epicId) || isLiveTitleBusy()) return null;

  const token = Symbol();
  directReservations.set(epicId, token);
  for (const listener of listeners) listener();
  return () => {
    if (directReservations.get(epicId) !== token) return;
    directReservations.delete(epicId);
    for (const listener of listeners) listener();
  };
}
