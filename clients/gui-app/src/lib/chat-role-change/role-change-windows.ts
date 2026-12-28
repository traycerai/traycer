/** By task, how many open windows say themselves how its changes went. */
const openWindows = new Map<string, number>();

function count(epicId: string, by: 1 | -1): void {
  openWindows.set(epicId, (openWindows.get(epicId) ?? 0) + by);
}

/**
 * Keeps the app from saying how the changes of the task went, until the result
 * is called: a window says it itself.
 */
export function holdRoleChangeWindow(epicId: string): () => void {
  count(epicId, 1);
  return () => {
    count(epicId, -1);
  };
}

export function isRoleChangeWindowOpen(epicId: string): boolean {
  return (openWindows.get(epicId) ?? 0) > 0;
}
