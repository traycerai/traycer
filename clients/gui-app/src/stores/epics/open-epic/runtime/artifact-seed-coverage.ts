import { replaceEqualDeep } from "@tanstack/react-query";
import type {
  ArtifactBodyReplaySource,
  ArtifactBodyTakeoverSeed,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  artifactSeedCoverageSchema,
  type ArtifactSeedCoverage,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import {
  snapshotContainsBodyUpdate,
  snapshotContainsSnapshot,
} from "./body-update-coverage";
import type { AcknowledgedBodyCarry } from "./worker/named-body-obligations";
import { artifactProofSchema } from "./worker/artifact-replay-schema";
import {
  readArtifactBodyReplayProof,
  stageArtifactBodyReplay,
  type ArtifactBodyReplayProof,
} from "./worker/stage-artifact-body-replay";

export function decodeReceiptSnapshot(base64: string): Y.Snapshot | null {
  try {
    const decoded = atob(base64);
    if (btoa(decoded) !== base64) return null;
    const bytes = Uint8Array.from(decoded, (character) =>
      character.charCodeAt(0),
    );
    const snapshot = Y.decodeSnapshot(bytes);
    const encoded = Y.encodeSnapshot(snapshot);
    if (
      encoded.length !== bytes.length ||
      encoded.some((byte, index) => byte !== bytes[index])
    ) {
      return null;
    }
    return snapshot;
  } catch {
    return null;
  }
}

function decodeArchiveAuthority(
  artifactId: string,
  update: Uint8Array,
): ArtifactBodyReplayProof | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    return readArtifactBodyReplayProof(doc, artifactId);
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

export interface AcknowledgedArchiveProof {
  readonly seedSnapshot: Uint8Array;
  /** Each captured archive cut is identified; true means the seed covers it. */
  readonly cuts: ReadonlyMap<string, boolean>;
}

/**
 * The cuts a seed's receipt proves it holds: the receipt names the cut's own
 * document, and that document's state up to the receipt contains the cut. The
 * seed's base holds that state, so the cut is in the seed whatever later
 * words the seed holds besides, which a structural comparison cannot see past.
 */
function receiptCoveredCuts(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  receipt: ArtifactSeedCoverage | undefined,
): ReadonlySet<string> {
  const covered = new Set<string>();
  if (
    receipt === undefined ||
    !artifactSeedCoverageSchema.safeParse(receipt).success
  )
    return covered;
  const offered = decodeReceiptSnapshot(receipt.snapshotBase64);
  if (offered === null) return covered;
  for (const { cutId, source } of archive) {
    if (source.sourceDocGuid !== receipt.docGuid) continue;
    const local = decodeArchiveAuthority(artifactId, source.localUpdate);
    if (local !== null && snapshotContainsSnapshot(offered, local.snapshot))
      covered.add(cutId);
  }
  return covered;
}

function sameArchiveContent(
  a: ArtifactBodyReplayProof,
  b: ArtifactBodyReplayProof,
): boolean {
  const bodyMatches =
    a.body === null ? b.body === null : b.body !== null && a.body.eq(b.body);
  return bodyMatches && replaceEqualDeep(a.canvas, b.canvas) === a.canvas;
}

/**
 * Whether two whole histories of one body hold the same content: nodes,
 * marks, structure and canvas layout, whatever Yjs wrote them. A body no
 * server has written to yet reads as empty. False when either history is
 * incomplete or holds content this app cannot read.
 */
function sameBodyContent(
  artifactId: string,
  left: Uint8Array,
  right: Uint8Array,
): boolean {
  const a = decodeArchiveAuthority(artifactId, left);
  const b = decodeArchiveAuthority(artifactId, right);
  if (a === null || b === null) return false;
  const empty = artifactProofSchema.topNodeType.create();
  return sameArchiveContent(
    { ...a, body: a.body ?? empty },
    { ...b, body: b.body ?? empty },
  );
}

/**
 * Recover the offered prefix from local history after the successor's receipt
 * has proved it was saved. A fully covered cut already carries its endpoint.
 * For a partial cut, verify reconstructed content against the served body:
 * history after a deletion may no longer retain the old content.
 */
export function readReceiptedReplayBase(
  artifactId: string,
  source: ArtifactBodyReplaySource,
  receipt: ArtifactSeedCoverage,
  successor: Uint8Array,
): Uint8Array | null {
  if (receipt.docGuid !== source.sourceDocGuid) return null;
  const snapshot = decodeReceiptSnapshot(receipt.snapshotBase64);
  if (snapshot === null) return null;

  const local = new Y.Doc({ gc: false });
  const prefix = new Y.Doc();
  try {
    Y.applyUpdate(local, source.localUpdate);
    if (
      local.store.pendingStructs !== null ||
      local.store.pendingDs !== null ||
      !snapshotContainsBodyUpdate(snapshot, source.baseUpdate)
    )
      return null;
    const endpoint = Y.snapshot(local);
    if (snapshotContainsSnapshot(snapshot, endpoint)) {
      return snapshotContainsBodyUpdate(endpoint, source.baseUpdate)
        ? source.localUpdate
        : null;
    }
    if (!snapshotContainsSnapshot(endpoint, snapshot)) return null;
    Y.createDocFromSnapshot(local, snapshot, prefix);
    const base = Y.encodeStateAsUpdate(prefix);
    return Y.equalSnapshots(Y.snapshot(prefix), snapshot) &&
      sameBodyContent(artifactId, base, successor)
      ? base
      : null;
  } catch {
    return null;
  } finally {
    prefix.destroy();
    local.destroy();
  }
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
 *
 * After position, receipt and native coverage, a set of pool cut IDs asks
 * shared placement to check which of those writes the destination already
 * contains. A caller that has certified the entire archive can pass true.
 */
export function proveAcknowledgedArchive(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  seed: ArchiveProofSeed,
  cloudAcknowledged: boolean | ReadonlySet<string>,
): AcknowledgedArchiveProof | null {
  if (archive.length === 0) return null;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, seed.update);
    const destination = readArtifactBodyReplayProof(doc, artifactId);
    if (destination === null) return null;
    const unpositioned = archive.filter(
      ({ publishedSeq }) =>
        !positionCoversAcknowledgement(publishedSeq, seed.publishedSeq),
    );
    const receipted = receiptCoveredCuts(
      artifactId,
      unpositioned,
      seed.receipt,
    );
    const cuts = new Map(
      archive.map(({ cutId, source, publishedSeq }) => [
        cutId,
        cloudAcknowledged === true ||
          positionCoversAcknowledgement(publishedSeq, seed.publishedSeq) ||
          receipted.has(cutId) ||
          snapshotContainsBodyUpdate(destination.snapshot, source.localUpdate),
      ]),
    );
    if (typeof cloudAcknowledged !== "boolean") {
      for (const { cutId, source } of archive) {
        if (!cloudAcknowledged.has(cutId) || cuts.get(cutId)) continue;
        const placed = stageArtifactBodyReplay(artifactId, doc, source, {
          previous: new Map(),
          translated: new Map(),
          later: undefined,
          last: undefined,
          served: () => true,
          client: undefined,
        });
        // A placement that changed this scratch document cannot certify a later cut.
        if (placed.kind !== "placed" || placed.update !== null) break;
        cuts.set(cutId, true);
      }
    }
    if (![...cuts.values()].some(Boolean)) return null;
    return { seedSnapshot: Y.encodeSnapshot(destination.snapshot), cuts };
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}
