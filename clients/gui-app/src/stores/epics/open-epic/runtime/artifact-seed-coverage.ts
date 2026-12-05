import { replaceEqualDeep } from "@tanstack/react-query";
import { containsUniqueBodyBasis } from "@/lib/editor/place-uncovered-body-changes";
import type {
  ArtifactBodyCarryManifest,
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
  type ArtifactBodyReplayProof,
} from "./worker/stage-artifact-body-replay";

export type ArtifactSeedCoverageVerdict =
  | "covered"
  | "insufficient"
  | "unknown";

function decodeReceiptSnapshot(base64: string): Y.Snapshot | null {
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

/** The two receipts must describe this artifact's same originating editor. */
export function compareArtifactSeedCoverage(
  candidate: ArtifactSeedCoverage | undefined,
  required: ArtifactSeedCoverage,
): ArtifactSeedCoverageVerdict {
  if (
    candidate === undefined ||
    candidate.docGuid !== required.docGuid ||
    !artifactSeedCoverageSchema.safeParse(candidate).success ||
    !artifactSeedCoverageSchema.safeParse(required).success
  ) {
    return "unknown";
  }
  const snapshot = decodeReceiptSnapshot(candidate.snapshotBase64);
  const needed = decodeReceiptSnapshot(required.snapshotBase64);
  if (snapshot === null || needed === null) return "unknown";
  for (const [client, clock] of needed.sv) {
    if ((snapshot.sv.get(client) ?? 0) < clock) return "insufficient";
  }
  const combinedDeletes = Y.mergeDeleteSets([snapshot.ds, needed.ds]);
  return Y.equalDeleteSets(snapshot.ds, combinedDeletes)
    ? "covered"
    : "insufficient";
}

export type ArtifactSeedRequirement = NonNullable<
  ArtifactBodyCarryManifest["seedRequirements"]
>[number];

type SeedCoverageRequirement = Omit<
  ArtifactSeedRequirement,
  "offered" | "publishedSeq"
>;

/**
 * `selected`, offered when its server was given an unanswered edit of the same
 * document in any copy: an archived one can stand beside the live one.
 */
export function withUnansweredEdits(
  selected: ArtifactSeedRequirement,
  requirements: readonly ArtifactSeedRequirement[],
): ArtifactSeedRequirement {
  return {
    ...selected,
    offered: requirements.some(
      ({ artifactId, sourceDocGuid, offered }) =>
        offered &&
        artifactId === selected.artifactId &&
        sourceDocGuid === selected.sourceDocGuid,
    ),
  };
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
export function sameBodyContent(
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
 * has proved it was saved. The served body also has to match the recovered
 * prefix: history after a deletion may no longer retain the old content.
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
function positionCoveredCuts(
  archive: readonly AcknowledgedBodyCarry[],
  seedPublishedSeq: number | undefined,
): ReadonlySet<string> {
  const covered = new Set<string>();
  if (seedPublishedSeq === undefined) return covered;
  for (const { cutId, publishedSeq } of archive) {
    if (publishedSeq !== null && seedPublishedSeq >= publishedSeq)
      covered.add(cutId);
  }
  return covered;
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
  const covered = positionCoveredCuts(archive, seedPublishedSeq);
  return archive.length > 0 && archive.every(({ cutId }) => covered.has(cutId));
}

/** The seed an archive is proved against: its bytes, receipt and position. */
export type ArchiveProofSeed = Pick<
  ArtifactBodyTakeoverSeed,
  "update" | "receipt" | "publishedSeq"
>;

/** Only a certified prefix can be retired before replaying the remaining work. */
export function proveAcknowledgedArchive(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  seed: ArchiveProofSeed,
): AcknowledgedArchiveProof | null {
  const destination = decodeArchiveAuthority(artifactId, seed.update);
  if (destination === null || archive.length === 0) return null;
  const receipted = receiptCoveredCuts(artifactId, archive, seed.receipt);
  const positioned = positionCoveredCuts(archive, seed.publishedSeq);
  const cuts = new Map(
    archive.map(({ cutId, source }) => [
      cutId,
      positioned.has(cutId) ||
        receipted.has(cutId) ||
        snapshotContainsBodyUpdate(destination.snapshot, source.localUpdate),
    ]),
  );
  if (![...cuts.values()].some(Boolean)) return null;
  return { seedSnapshot: Y.encodeSnapshot(destination.snapshot), cuts };
}

function sharesHistory(a: Y.Snapshot, b: Y.Snapshot): boolean {
  return [...a.sv.keys()].some((client) => b.sv.has(client));
}

function containsIndependentBasis(
  needed: ArtifactBodyReplayProof,
  seed: ArtifactBodyReplayProof,
): boolean {
  return (
    needed.canvas === null &&
    seed.canvas === null &&
    needed.body !== null &&
    seed.body !== null &&
    containsUniqueBodyBasis(needed.body, seed.body)
  );
}

/**
 * The seed's receipt holds every word the outgoing host confirmed. What the
 * window offered beyond those the host never acknowledged, so it is owed work,
 * placed on the seed as such.
 */
function coversConfirmedBasis(
  requirement: SeedCoverageRequirement,
  receipt: ArtifactSeedCoverage | undefined,
): boolean {
  if (receipt === undefined || requirement.coveredUpdate === null) return false;
  const offered = decodeReceiptSnapshot(receipt.snapshotBase64);
  if (offered === null) return false;
  const confirmed = new Y.Doc();
  try {
    Y.applyUpdate(confirmed, requirement.coveredUpdate);
    if (
      confirmed.store.pendingStructs !== null ||
      confirmed.store.pendingDs !== null
    )
      return false;
    return snapshotContainsSnapshot(offered, Y.snapshot(confirmed));
  } catch {
    return false;
  } finally {
    confirmed.destroy();
  }
}

export function seedCoversOutgoingBody(
  requirement: SeedCoverageRequirement,
  receipt: ArtifactSeedCoverage | undefined,
  seedUpdate: Uint8Array,
): boolean {
  const verdict =
    requirement.receipt === null
      ? "unknown"
      : compareArtifactSeedCoverage(receipt, requirement.receipt);
  if (verdict === "covered") return true;
  if (verdict === "insufficient" && coversConfirmedBasis(requirement, receipt))
    return true;
  if (requirement.coveredUpdate === null) return false;

  const confirmed = decodeArchiveAuthority(
    requirement.artifactId,
    requirement.coveredUpdate,
  );
  const destination = decodeArchiveAuthority(
    requirement.artifactId,
    seedUpdate,
  );
  if (confirmed === null || destination === null) return false;
  if (snapshotContainsSnapshot(destination.snapshot, confirmed.snapshot))
    return true;
  return (
    verdict !== "insufficient" &&
    !sharesHistory(destination.snapshot, confirmed.snapshot) &&
    (sameArchiveContent(destination, confirmed) ||
      containsIndependentBasis(confirmed, destination))
  );
}
