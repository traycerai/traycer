/** A task's last edit or the viewer's more recent activity, as in History. */
export function taskActivityAt(
  updatedAt: number,
  recentAt: number | undefined,
): number {
  return Math.max(updatedAt, recentAt ?? updatedAt);
}
