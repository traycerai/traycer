import type { ArtifactBodyTakeoverSeed } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import * as Y from "yjs";
import {
  readBodyBatchProof,
  snapshotContainsBodyUpdate,
} from "./body-update-coverage";
import {
  ArrivedEdits,
  withReceipt,
  type SessionRecords,
} from "./session-records";
import type { AcknowledgedBodyCarry } from "./worker/named-body-obligations";
import type { OwedBodyWork } from "./worker/owed-body-work";
import { readArtifactBodyReplayProof } from "./worker/stage-artifact-body-replay";

export interface AcknowledgedArchiveProof {
  readonly seedSnapshot: Uint8Array;
  /** Each captured archive cut is identified; true means the seed covers it. */
  readonly cuts: ReadonlyMap<string, boolean>;
}

/**
 * The cuts a seed's chain position proves it holds. A revision lands only on
 * the head and takes the next position, so a copy at position `s` descends
 * from every revision at or below `s`, and an entry acknowledged in the
 * revision at `p <= s` is in it. Local to this seed: it retires nothing.
 */
export function positionCoversAcknowledgement(
  publishedSeq: number | null,
  seedPublishedSeq: number | undefined,
): boolean {
  // Both producers name positions on the artifact's cloud revision chain.
  return (
    publishedSeq !== null &&
    seedPublishedSeq !== undefined &&
    seedPublishedSeq >= publishedSeq
  );
}

/**
 * Whether the seed's chain position alone holds every entry of `archive`:
 * each was acknowledged with a position, at or below the seed's. False for an
 * empty archive or a seed that states no position.
 */
export function positionProvesArchive(
  archive: readonly AcknowledgedBodyCarry[],
  seedPublishedSeq: number | undefined,
): boolean {
  return (
    archive.length > 0 &&
    archive.every(({ publishedSeq }) =>
      positionCoversAcknowledgement(publishedSeq, seedPublishedSeq),
    )
  );
}

/** The seed an archive is proved against: its bytes, receipt and position. */
export type ArchiveProofSeed = Pick<
  ArtifactBodyTakeoverSeed,
  "update" | "receipt" | "publishedSeq"
>;

/**
 * Only a certified prefix can be retired before replaying the remaining work.
 * A cut is certified by position, by the server's records or by its own bytes
 * in the seed, never by what the text reads like.
 */
export function proveAcknowledgedArchive(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  seed: ArchiveProofSeed,
  records: SessionRecords,
): AcknowledgedArchiveProof | null {
  if (archive.length === 0) return null;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, seed.update);
    const destination = readArtifactBodyReplayProof(doc, artifactId);
    if (destination === null) return null;
    const edits = archive.map((cut) => ({
      ...cut,
      edit: readBodyBatchProof(cut.source.rawUpdate),
    }));
    const arrived = new ArrivedEdits(withReceipt(records, seed.receipt), null);
    for (const { source, edit } of edits) arrived.hold(source, () => edit);
    const cuts = new Map(
      edits.map(({ cutId, source, publishedSeq, edit }) => [
        cutId,
        positionCoversAcknowledgement(publishedSeq, seed.publishedSeq) ||
          arrived.has(source.sourceDocGuid, edit, () => source.rawUpdate) ||
          snapshotContainsBodyUpdate(destination.snapshot, source.localUpdate),
      ]),
    );
    if (![...cuts.values()].some(Boolean)) return null;
    return { seedSnapshot: Y.encodeSnapshot(destination.snapshot), cuts };
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

/**
 * Notes position-covered edits that cancelled themselves (letters typed and
 * deleted again within position-covered edits of the same source document)
 * when the server's records do not already hold them, so the window's placed
 * statement bridges the clock gap without re-placing cancelled text.
 */
export function notePositionRetiredSelfDeletions(
  archive: readonly AcknowledgedBodyCarry[],
  seedPublishedSeq: number | undefined,
  records: SessionRecords,
  work: Pick<OwedBodyWork, "noteGone">,
): void {
  if (archive.length === 0 || seedPublishedSeq === undefined) return;
  const edits = archive.flatMap((cut) => {
    if (
      cut.source.restored ||
      !positionCoversAcknowledgement(cut.publishedSeq, seedPublishedSeq)
    ) {
      return [];
    }
    return [
      {
        source: cut.source,
        edit: readBodyBatchProof(cut.source.rawUpdate),
      },
    ];
  });
  if (edits.length === 0) return;
  const arrived = new ArrivedEdits(records, null);
  for (const { source, edit } of edits) arrived.hold(source, () => edit);
  const byDoc = new Map<string, Uint8Array[]>();
  for (const { source, edit } of edits) {
    if (arrived.has(source.sourceDocGuid, edit, () => source.rawUpdate))
      continue;
    const missing = byDoc.get(source.sourceDocGuid) ?? [];
    missing.push(source.rawUpdate);
    byDoc.set(source.sourceDocGuid, missing);
  }
  for (const [docGuid, updates] of byDoc) work.noteGone(docGuid, updates);
}
