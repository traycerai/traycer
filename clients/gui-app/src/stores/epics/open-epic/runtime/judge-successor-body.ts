/**
 * The first minor of `artifact.subscribe` whose servers serve a document from
 * its revision chain. A server below it keeps reading and writing the
 * document's old room, which is no longer the document.
 */
export const ARTIFACT_CHAIN_MINOR = 2;

/**
 * The minor one server's document stream agreed on. `"unknown"` until it has
 * agreed on one; `"unsupported"` for a server that has no document stream.
 */
export type DocumentStreamMinor = number | "unknown" | "unsupported";

/**
 * Whether a server's document stream is too old for a document on the chain:
 * whatever copy it serves is the document's old room.
 */
export function servesOnlyTheRoom(documentMinor: DocumentStreamMinor): boolean {
  return (
    documentMinor === "unsupported" ||
    (documentMinor !== "unknown" && documentMinor < ARTIFACT_CHAIN_MINOR)
  );
}

/** While the pool still serves, wait for a stated position only if both
 * replicas participate in the chain and report comparable positions.
 */
export function canReturnAtPosition(
  minor: DocumentStreamMinor,
  required: number | null,
  served: number | null,
): boolean {
  return (
    typeof minor === "number" &&
    !servesOnlyTheRoom(minor) &&
    (required === null || served === null || served >= required)
  );
}
