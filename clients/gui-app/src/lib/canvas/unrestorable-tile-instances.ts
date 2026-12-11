/**
 * Tile instances that must not come back, from the moment they are ruled
 * ineligible until their Back/Forward payloads and reopen entries are gone.
 * Every path that restores a closed instance asks {@link
 * isTileInstanceUnrestorable} first and treats a marked instance as one whose
 * payload is gone.
 */
const unrestorable = new Set<string>();

export function markTileInstancesUnrestorable(
  instanceIds: Iterable<string>,
): void {
  for (const id of instanceIds) unrestorable.add(id);
}

export function isTileInstanceUnrestorable(instanceId: string): boolean {
  return unrestorable.has(instanceId);
}

/** Called once the instances' payloads and reopen entries have been removed. */
export function forgetUnrestorableTileInstances(
  instanceIds: Iterable<string>,
): void {
  for (const id of instanceIds) unrestorable.delete(id);
}
