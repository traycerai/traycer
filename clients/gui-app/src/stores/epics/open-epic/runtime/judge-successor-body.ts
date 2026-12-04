import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { sameBodyContent } from "./artifact-seed-coverage";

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
    /** The server that confirmed it. */
    readonly hostId: string;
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
    readonly hostId: string;
    readonly documentMinor: DocumentStreamMinor;
    /** The chain position its copy states, or null when it states none. */
    readonly publishedSeq: number | null;
    /** Its current copy as a whole Yjs history, or null while it has none. */
    readonly body: Uint8Array | null;
  };
}

/**
 * - `holds`: the new server's copy has taken in every edit the old one
 *   confirmed, by position or by the same content.
 * - `holds-own-copy`: neither shows it, and the copy is served by the computer
 *   that confirmed the edits ({@link servedByItsConfirmer}). The display may
 *   take it and no confirmed edit is placed, but the text can lack the words,
 *   so typing that followed them cannot count on finding them there.
 * - `behind`: it is not shown to, and may still get there.
 * - `never`: it serves the document's old room. No later copy of that server
 *   can be shown, and nothing typed there reaches the document.
 */
export type SuccessorBodyVerdict =
  | "holds"
  | "holds-own-copy"
  | "behind"
  | "never";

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
 * Whether the server of a copy is the computer that confirmed the edits. Such
 * a computer wrote each edit to its disk before it answered, and recovers its
 * disk before it serves the document again. A log it could not recover leaves
 * a copy without them, which a window that never left that computer follows
 * as well. Only for a document on the revision chain, whose editor keeps that
 * log. Never the pool: two sessions on it can be two servers.
 */
export function servedByItsConfirmer(
  onChain: boolean,
  confirmedBy: string,
  servedBy: string,
): boolean {
  return onChain && confirmedBy === servedBy && servedBy !== POOL_HOST_ID;
}

/** What the new copy itself shows: its position, or else its content. */
function copyShowsConfirmed(
  artifactId: string,
  confirmed: NonNullable<SuccessorBodyInput["confirmed"]>,
  successor: SuccessorBodyInput["successor"],
): boolean {
  if (confirmed.publishedSeq !== null && successor.publishedSeq !== null)
    return successor.publishedSeq >= confirmed.publishedSeq;
  return (
    confirmed.body !== null &&
    successor.body !== null &&
    sameBodyContent(artifactId, confirmed.body, successor.body)
  );
}

/**
 * Whether the new server's copy of one document holds what the old server
 * confirmed. Where both positions are stated they decide alone: the same text
 * at an earlier position is a copy that has not taken in the confirmed edit.
 * Where one is missing, the same content is the proof. A computer that serves
 * its own confirmed edits again needs neither.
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
  if (
    confirmed === null ||
    copyShowsConfirmed(artifactId, confirmed, successor)
  )
    return "holds";
  return successor.body !== null &&
    servedByItsConfirmer(onChain, confirmed.hostId, successor.hostId)
    ? "holds-own-copy"
    : "behind";
}
