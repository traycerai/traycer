/** The names on one of a bot conversation's quiet lines. */
export function courierLineFindUnitId(lineId: string): string {
  return `courier-line:${lineId}`;
}

/** The documents a line counts instead of naming, in the list it opens. */
export function courierDocumentsListFindUnitId(lineId: string): string {
  return `courier-line:${lineId}:list`;
}

/** The chip of a thread, under the message it started from. */
export function courierThreadFindUnitId(threadId: string): string {
  return `courier-thread:${threadId}`;
}

/**
 * The top of a thread's conversation: its title and the message it started
 * from. It stands above the rows, so it is a row of its own to find.
 */
export const THREAD_OPENING_FIND_ID = "thread-opening";
