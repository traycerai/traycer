import { replaceEqualDeep } from "@tanstack/react-query";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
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

function followsArchive(
  first: AcknowledgedBodyCarry,
  entry: AcknowledgedBodyCarry,
  previous: { proof: ArtifactBodyReplayProof; sequence: number } | null,
  base: ArtifactBodyReplayProof,
): boolean {
  if (
    entry.binding !== first.binding ||
    entry.source.sourceDocGuid !== first.source.sourceDocGuid
  )
    return false;
  return (
    previous === null ||
    (previous.sequence < entry.source.includedLocalSequence &&
      snapshotContainsSnapshot(base.snapshot, previous.proof.snapshot))
  );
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

/**
 * Which archived cuts `seed` holds. Where the seed and an entry's
 * acknowledgement both state a position, the positions alone decide: a seed at
 * an earlier one has not taken the entry in, whatever its receipt or content
 * shows. Otherwise the seed's receipt or the archive's structure proves it.
 */
export function proveAcknowledgedArchive(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  seed: ArchiveProofSeed,
): AcknowledgedArchiveProof | null {
  const destination = decodeArchiveAuthority(artifactId, seed.update);
  if (destination === null || archive.length === 0) return null;
  const receipted = receiptCoveredCuts(artifactId, archive, seed.receipt);
  const positioned = positionCoveredCuts(archive, seed.publishedSeq);
  const structural = proveArchiveStructure(artifactId, archive, destination);
  if (structural === null && receipted.size === 0 && positioned.size === 0)
    return null;
  const cuts = new Map(
    archive.map(({ cutId, publishedSeq }) => [
      cutId,
      publishedSeq !== null && seed.publishedSeq !== undefined
        ? positioned.has(cutId)
        : receipted.has(cutId) || structural?.get(cutId) === true,
    ]),
  );
  return { seedSnapshot: Y.encodeSnapshot(destination.snapshot), cuts };
}

/**
 * The proof of an archive whose own computer serves the seed
 * (`servedByItsConfirmer`): the seed holds every entry. Null while the seed
 * cannot be read.
 */
export function proveArchiveServedAgain(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  seed: ArchiveProofSeed,
): AcknowledgedArchiveProof | null {
  const destination = decodeArchiveAuthority(artifactId, seed.update);
  if (destination === null) return null;
  return {
    seedSnapshot: Y.encodeSnapshot(destination.snapshot),
    cuts: new Map(archive.map(({ cutId }) => [cutId, true])),
  };
}

function proveArchiveStructure(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  destination: ArtifactBodyReplayProof,
): ReadonlyMap<string, boolean> | null {
  const first = archive.at(0);
  if (first === undefined) return null;

  const independent = new Map<string, boolean>();
  let allMatchIndependently = true;
  let matchesChain = true;
  let coveredThrough = -1;
  let latestRequiredBoundary = 0;
  let previous: { proof: ArtifactBodyReplayProof; sequence: number } | null =
    null;
  for (const [index, entry] of archive.entries()) {
    const { source } = entry;
    const base = decodeArchiveAuthority(artifactId, source.baseUpdate);
    const local = decodeArchiveAuthority(artifactId, source.localUpdate);
    if (base === null || local === null) return null;
    const matchesBase = sameArchiveContent(destination, base);
    const matchesLocal = sameArchiveContent(destination, local);
    if (matchesBase || matchesLocal) independent.set(entry.cutId, matchesLocal);
    else allMatchIndependently = false;
    if (!followsArchive(first, entry, previous, base)) matchesChain = false;
    if (previous !== null && !sameArchiveContent(previous.proof, base))
      latestRequiredBoundary = index;
    if (matchesBase) coveredThrough = index;
    if (matchesLocal) coveredThrough = index + 1;
    previous = { proof: local, sequence: source.includedLocalSequence };
  }
  if (matchesChain && coveredThrough >= latestRequiredBoundary) {
    return new Map(
      archive.map(({ cutId }, index) => [cutId, index < coveredThrough]),
    );
  }
  return allMatchIndependently ? independent : null;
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
  if (verdict === "insufficient")
    return coversConfirmedBasis(requirement, receipt);
  if (requirement.coveredUpdate === null) return false;

  // Compare persisted nodes and marks across Yjs identities. Rendering as
  // Markdown would discard information such as anchored comment ranges.
  const covered = new Y.Doc();
  const seed = new Y.Doc();
  try {
    Y.applyUpdate(covered, requirement.coveredUpdate);
    Y.applyUpdate(seed, seedUpdate);
    if (
      covered.store.pendingStructs !== null ||
      covered.store.pendingDs !== null ||
      seed.store.pendingStructs !== null ||
      seed.store.pendingDs !== null
    ) {
      return false;
    }
    // The schema reader can repair unreadable content by deleting it from
    // the scratch replica. A repaired view cannot prove the seed covers it.
    const decoding = { repaired: false };
    const noteRepair = () => {
      decoding.repaired = true;
    };
    covered.on("update", noteRepair);
    seed.on("update", noteRepair);
    const name = artifactBodyFragmentName(requirement.artifactId);
    // Compare with the proof schema: the replay schema's nodes and marks with
    // the attributes the host keeps. A host-written reference then reads as
    // the host wrote it, and an attribute only this app's editor declares,
    // which the host drops from its copy, does not fail the comparison. An
    // element the schema does not declare is still repaired away and refuses
    // the comparison, as readReplayBody refuses it.
    const coveredBody = yXmlFragmentToProseMirrorRootNode(
      covered.getXmlFragment(name),
      artifactProofSchema,
    );
    const seedBody = yXmlFragmentToProseMirrorRootNode(
      seed.getXmlFragment(name),
      artifactProofSchema,
    );
    return !decoding.repaired && coveredBody.eq(seedBody);
  } catch {
    return false;
  } finally {
    covered.destroy();
    seed.destroy();
  }
}
