import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import { decodeReceiptSnapshot } from "./artifact-seed-coverage";
import { copyShowsChange } from "./copy-shows-change";
import { snapshotContainsBodyUpdate } from "./body-update-coverage";

/** A batch, in the history it was typed in and as the server was sent it. */
export interface SentBatch {
  readonly edit: Uint8Array;
  readonly sent: Uint8Array;
}

export interface SentBatchesInput {
  readonly artifactId: string;
  /** The server the batches were sent to, and the document it served. */
  readonly source: { readonly hostId: string; readonly docGuid: string };
  /** The text that computer confirmed, as a whole Yjs history. */
  readonly confirmedUpdate: Uint8Array;
  /** The batches it was given and never answered, oldest first. */
  readonly sentBatches: readonly SentBatch[];
  readonly successor: {
    readonly hostId: string;
    readonly docGuid: string;
    readonly update: Uint8Array;
    readonly receipt: ArtifactSeedCoverage | undefined;
    /** Nothing that the cloud already has is missing from the copy. */
    readonly reconciled: boolean;
  };
}

/**
 * - `hold`: the lost computer may have the batches, and this copy cannot say.
 * - `settled`: `baseUpdate` is the confirmed text with each batch this copy
 *   holds. What the window shows beyond it is placed on the copy. `certain`
 *   is false when a batch was not found and may still be there, changed by
 *   somebody else since.
 */
export type SentBatchesVerdict =
  | { readonly kind: "hold" }
  | {
      readonly kind: "settled";
      readonly baseUpdate: Uint8Array;
      readonly certain: boolean;
    };

function editsOf(batches: readonly SentBatch[]): readonly Uint8Array[] {
  return batches.map(({ edit }) => edit);
}

/** What the copy's receipt says it took from the old server's document. */
function receiptSnapshot({
  source,
  successor,
}: SentBatchesInput): Y.Snapshot | null {
  return successor.receipt?.docGuid === source.docGuid
    ? decodeReceiptSnapshot(successor.receipt.snapshotBase64)
    : null;
}

/** The copy itself, where it is the old server's document. */
function sameDocumentSnapshot({
  source,
  successor,
}: SentBatchesInput): Y.Snapshot | null {
  if (successor.docGuid !== source.docGuid) return null;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, successor.update);
    return Y.snapshot(doc);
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
  batches: readonly SentBatch[],
): number {
  for (let count = batches.length; count > 0; count -= 1) {
    const after = [...base, ...editsOf(batches.slice(0, count))];
    const copy = [successor.update];
    if (copyShowsChange({ artifactId, before: base, after, copy }))
      return count;
  }
  return 0;
}

/**
 * The batches that a receipt, or the same document, says the copy took. The
 * same document can have the others too: a server writes a window's words in a
 * room under its own ids.
 */
function batchesTaken(input: SentBatchesInput): readonly SentBatch[] {
  const taken = [receiptSnapshot(input), sameDocumentSnapshot(input)].filter(
    (snapshot) => snapshot !== null,
  );
  return input.sentBatches.filter((batch) =>
    taken.some((snapshot) => snapshotContainsBodyUpdate(snapshot, batch.sent)),
  );
}

/**
 * The confirmed text with every batch, where the copy has them all, and null
 * where it does not show that.
 */
export function creditSentBatches(input: SentBatchesInput): Uint8Array | null {
  const { artifactId, confirmedUpdate, sentBatches, successor } = input;
  const covered = batchesTaken(input);
  const before = [confirmedUpdate, ...editsOf(covered)];
  const after = [confirmedUpdate, ...editsOf(sentBatches)];
  return covered.length === sentBatches.length ||
    copyShowsChange({ artifactId, before, after, copy: [successor.update] })
    ? Y.mergeUpdates(after)
    : null;
}

/**
 * Where batches sent to a computer that never answered stand in a new server's
 * copy. The computer may hold them on its disk, so no other server is given
 * them until a copy settles it.
 *
 * A receipt that covers a batch settles it from any server. One that does not
 * says "never taken" only in the lost computer's own copy: a pool can serve an
 * older copy of that computer. Without one, the copy is compared with the batch.
 * One that shows it has it from the lost computer, so a pool's settles it too.
 * A pool's that does not says nothing, and neither does another computer's
 * until it is reconciled: the lost computer may have saved the batch to the
 * cloud.
 */
export function judgeSentBatches(input: SentBatchesInput): SentBatchesVerdict {
  const { source, successor, confirmedUpdate, sentBatches } = input;
  const covered = batchesTaken(input);
  const open = sentBatches.filter((batch) => !covered.includes(batch));
  const settled = (
    batches: readonly SentBatch[],
    certain: boolean,
  ): SentBatchesVerdict => ({
    kind: "settled",
    baseUpdate: Y.mergeUpdates([confirmedUpdate, ...editsOf(batches)]),
    certain,
  });
  if (open.length === 0) return settled(covered, true);
  if (successor.hostId === source.hostId && receiptSnapshot(input) !== null)
    return settled(covered, true);
  const base = [confirmedUpdate, ...editsOf(covered)];
  const shown = batchesShown(input, base, open);
  if (shown === open.length) return settled([...covered, ...open], true);
  if (successor.hostId === POOL_HOST_ID) return { kind: "hold" };
  if (successor.hostId !== source.hostId && !successor.reconciled)
    return { kind: "hold" };
  return settled([...covered, ...open.slice(0, shown)], false);
}
