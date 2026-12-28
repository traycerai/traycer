/**
 * How many places on the screen say themselves how changes end: by task the
 * windows, which say every end, and by chat the dialogs, which say a refusal.
 */
const openWindows = new Map<string, number>();

function count(key: string, by: 1 | -1): void {
  openWindows.set(key, (openWindows.get(key) ?? 0) + by);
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

/** The same for a dialog that says itself why its chat was not changed. */
export function holdRefusalOf(epicId: string, chatId: string): () => void {
  return holdRoleChangeWindow(JSON.stringify([epicId, chatId]));
}

export function isRefusalSaidInDialog(epicId: string, chatId: string): boolean {
  return isRoleChangeWindowOpen(JSON.stringify([epicId, chatId]));
}

export function isRoleChangeWindowOpen(epicId: string): boolean {
  return (openWindows.get(epicId) ?? 0) > 0;
}
