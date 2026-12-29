/**
 * Numbers the task sessions of this app (`OpenEpicState.ingestFenceIdentity`):
 * one value per store construction, module-monotonic so no two generations
 * (even of the same epic) ever share one.
 *
 * It imports nothing: a query that only asks for the number would else load the
 * store, whose imports lead back to the queries.
 */
let newest = 0;

export function mintIngestFenceIdentity(): number {
  newest += 1;
  return newest;
}

/** The last one minted, 0 before the first store. */
export function newestIngestFenceIdentity(): number {
  return newest;
}
