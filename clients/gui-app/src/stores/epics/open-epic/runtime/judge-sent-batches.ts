import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import { decodeReceiptSnapshot } from "./artifact-seed-coverage";
import { copyHoldsChange } from "./body-change-in-copy";
import { snapshotContainsBodyUpdate } from "./body-update-coverage";
import { readArtifactBodyReplayProof } from "./worker/stage-artifact-body-replay";

export interface SentBatchesInput {
  readonly artifactId: string;
  /** The computer the batches were sent to, and the document it served. */
  readonly source: { readonly hostId: string; readonly docGuid: string };
  /** The text that computer confirmed, as a whole Yjs history. */
  readonly confirmedUpdate: Uint8Array;
  /** The batches it was given and never answered, oldest first. */
  readonly sentBatches: readonly Uint8Array[];
  readonly successor: {
    readonly hostId: string;
    readonly docGuid: string;
    readonly update: Uint8Array;
    readonly receipt: ArtifactSeedCoverage | undefined;
  };
}

/**
 * - `hold`: the lost computer may have the batches, and this copy cannot say.
 * - `settled`: `baseUpdate` is the confirmed text with each batch this copy
 *   holds. What the window shows beyond it is placed on the copy, once.
 */
export type SentBatchesVerdict =
  | { readonly kind: "hold" }
  | { readonly kind: "settled"; readonly baseUpdate: Uint8Array };

/**
 * What the copy says it took from the lost computer's document: by its
 * receipt, or by itself when it is that document.
 */
function takenFromSource({
  source,
  successor,
}: SentBatchesInput): Y.Snapshot | null {
  if (successor.docGuid === source.docGuid) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, successor.update);
      return Y.snapshot(doc);
    } finally {
      doc.destroy();
    }
  }
  return successor.receipt?.docGuid === source.docGuid
    ? decodeReceiptSnapshot(successor.receipt.snapshotBase64)
    : null;
}

function readBody(artifactId: string, updates: readonly Uint8Array[]) {
  const doc = new Y.Doc();
  try {
    for (const update of updates) Y.applyUpdate(doc, update);
    const proof = readArtifactBodyReplayProof(doc, artifactId);
    return proof?.canvas === null ? proof.body : null;
  } finally {
    doc.destroy();
  }
}

/**
 * How many of `batches` the copy shows, counted from the oldest. A batch sent
 * after a reconnect repeats the one before it, so the longest run that the
 * copy shows is the one the computer took.
 */
function batchesShown(
  { artifactId, successor }: SentBatchesInput,
  base: readonly Uint8Array[],
  batches: readonly Uint8Array[],
): number {
  const before = readBody(artifactId, base);
  const copy = readBody(artifactId, [successor.update]);
  if (before === null || copy === null) return 0;
  for (let count = batches.length; count > 0; count -= 1) {
    const after = readBody(artifactId, [...base, ...batches.slice(0, count)]);
    if (after !== null && copyHoldsChange(before, after, copy)) return count;
  }
  return 0;
}

/**
 * Where batches sent to a computer that never answered stand in a new server's
 * copy. The computer may hold them on its disk, so no other server is given
 * them until a copy settles it.
 *
 * A receipt that covers a batch settles it from any server. One that does not
 * says "never taken" only in the lost computer's own copy: a pool can serve an
 * older copy of that computer. Without one, a computer's copy is compared with
 * the batch, and a pool's says nothing.
 */
export function judgeSentBatches(input: SentBatchesInput): SentBatchesVerdict {
  const { source, successor, confirmedUpdate, sentBatches } = input;
  const taken = takenFromSource(input);
  const covered =
    taken === null
      ? []
      : sentBatches.filter((batch) => snapshotContainsBodyUpdate(taken, batch));
  const open = sentBatches.filter((batch) => !covered.includes(batch));
  const settled = (batches: readonly Uint8Array[]): SentBatchesVerdict => ({
    kind: "settled",
    baseUpdate: Y.mergeUpdates([confirmedUpdate, ...batches]),
  });
  if (open.length === 0) return settled(covered);
  if (successor.hostId === POOL_HOST_ID) return { kind: "hold" };
  if (taken !== null && successor.hostId === source.hostId)
    return settled(covered);
  const shown = batchesShown(input, [confirmedUpdate, ...covered], open);
  return settled([...covered, ...open.slice(0, shown)]);
}
