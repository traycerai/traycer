/**
 * The `anchorRemovedAt` a held row keeps after a row carrying `incoming`
 * arrives: the held value if there is one, else the incoming one.
 *
 * Fill-only, from every source. The value is set once a removal is confirmed
 * and never withdrawn, so a row without it (an older host's, a replica the
 * cloud has not told yet, or one from before the removal) says nothing, and
 * the first known value stands.
 */
export function landedAnchorRemovedAt(
  incoming: number | undefined,
  held: number | undefined,
): number | undefined {
  return held ?? incoming;
}
