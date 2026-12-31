/**
 * Disk records bypass prBaseCoordinatesSchema. Apply its positive integer
 * rule here or a corrupt number can become a tile id that subscribes to a
 * nonexistent PR.
 */
export function isPersistedPrNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}
