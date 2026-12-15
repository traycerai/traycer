/** The task's outstanding changes in words, as its menu row names them. */
export function pendingChangesLabel(count: number): string {
  return count === 1 ? "1 pending change" : `${count} pending changes`;
}
