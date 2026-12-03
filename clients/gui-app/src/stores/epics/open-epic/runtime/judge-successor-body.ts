import { sameBodyContent } from "./artifact-seed-coverage";

/**
 * The first minor of `artifact.subscribe` whose servers serve a document from
 * its revision chain. A server below it keeps reading and writing the
 * document's old room, which is no longer the document.
 */
const ARTIFACT_CHAIN_MINOR = 2;

/**
 * The minor one server's document stream agreed on. `"unknown"` until it has
 * agreed on one; `"unsupported"` for a server that has no document stream.
 */
export type DocumentStreamMinor = number | "unknown" | "unsupported";

export interface SuccessorBodyInput {
  readonly artifactId: string;
  /**
   * Whether the document has left its room for the revision chain, as far as
   * this window knows. It never goes back, so anything that ever showed it
   * counts, from any server.
   */
  readonly onChain: boolean;
  /**
   * What the new copy must hold: the old server's copy as it confirmed it to
   * this window, without anything in flight or never sent. Null only when
   * this window has no confirmed edit to prove and owes nothing: typing that
   * was never sent was made on a copy, and can be placed only on one that
   * holds it.
   */
  readonly confirmed: {
    /**
     * The position that covers that whole copy: the higher of the last
     * confirmed edit's and the one the copy states. Null when the last
     * confirmed edit has none.
     */
    readonly publishedSeq: number | null;
    /** A whole Yjs history, or null while it cannot be read. */
    readonly body: Uint8Array | null;
  } | null;
  readonly successor: {
    readonly documentMinor: DocumentStreamMinor;
    /** The chain position its copy states, or null when it states none. */
    readonly publishedSeq: number | null;
    /** Its current copy as a whole Yjs history, or null while it has none. */
    readonly body: Uint8Array | null;
  };
}

/**
 * - `holds`: the new server's copy has every edit the old one confirmed.
 * - `behind`: it is not shown to, and may still get there.
 * - `never`: it serves the document's old room. No later copy of that server
 *   can be shown, and nothing typed there reaches the document.
 */
export type SuccessorBodyVerdict = "holds" | "behind" | "never";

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

/**
 * Whether the new server's copy of one document holds what the old server
 * confirmed. Where both positions are stated they decide alone: the same text
 * at an earlier position is a copy that has not taken in the confirmed edit.
 * Anywhere else the same content is the only proof.
 */
export function judgeSuccessorBody({
  artifactId,
  onChain,
  confirmed,
  successor,
}: SuccessorBodyInput): SuccessorBodyVerdict {
  if (onChain) {
    if (servesOnlyTheRoom(successor.documentMinor)) return "never";
    if (successor.documentMinor === "unknown") return "behind";
  }
  if (confirmed === null) return "holds";
  if (confirmed.publishedSeq !== null && successor.publishedSeq !== null)
    return successor.publishedSeq >= confirmed.publishedSeq
      ? "holds"
      : "behind";
  return confirmed.body !== null &&
    successor.body !== null &&
    sameBodyContent(artifactId, confirmed.body, successor.body)
    ? "holds"
    : "behind";
}
