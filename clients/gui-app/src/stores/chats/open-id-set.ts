/**
 * Preserve set identity when membership already matches so Zustand
 * can skip a no-op update.
 */
export function updateOpenIds(
  openIds: ReadonlySet<string>,
  id: string,
  open: boolean,
): ReadonlySet<string> {
  const wasOpen = openIds.has(id);
  if (wasOpen === open) return openIds;
  const next = new Set(openIds);
  if (open) {
    next.add(id);
  } else {
    next.delete(id);
  }
  return next;
}
