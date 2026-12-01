import { replaceEqualDeep } from "@tanstack/react-query";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { ArtifactBodyCarryManifest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  artifactSeedCoverageSchema,
  type ArtifactSeedCoverage,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import {
  readBodyBatchProof,
  type BodyBatchProof,
  snapshotContainsSnapshot,
} from "./body-update-coverage";
import type { AcknowledgedBodyCarry } from "./worker/named-body-obligations";
import type { CapturedRendererBodyCut } from "./worker/renderer-body-cut";
import { artifactProofSchema } from "./worker/artifact-replay-schema";
import {
  readArtifactBodyReplayProof,
  readMarkdownBodyProof,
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
>[number] & {
  readonly authored?:
    | readonly { readonly source: CapturedRendererBodyCut }[]
    | undefined;
};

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
  /**
   * False when only the seed's receipt proved some cuts covered and nothing
   * proved where the rest would be placed: a held body places the rest as it
   * places an unproved archive, and anything else waits for a proof.
   */
  readonly complete: boolean;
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

export function proveAcknowledgedArchive(
  artifactId: string,
  archive: readonly AcknowledgedBodyCarry[],
  seed: Uint8Array,
  receipt: ArtifactSeedCoverage | undefined,
): AcknowledgedArchiveProof | null {
  const destination = decodeArchiveAuthority(artifactId, seed);
  const first = archive.at(0);
  if (destination === null || first === undefined) return null;
  const receipted = receiptCoveredCuts(artifactId, archive, receipt);
  const structural = proveArchiveStructure(artifactId, archive, destination);
  const seedSnapshot = Y.encodeSnapshot(destination.snapshot);
  if (structural !== null) {
    const cuts = new Map(
      [...structural].map(([cutId, inSeed]) => [
        cutId,
        inSeed || receipted.has(cutId),
      ]),
    );
    return { seedSnapshot, cuts, complete: true };
  }
  if (receipted.size === 0) return null;
  const cuts = new Map(
    archive.map(({ cutId }) => [cutId, receipted.has(cutId)]),
  );
  return {
    seedSnapshot,
    cuts,
    complete: archive.every(({ cutId }) => receipted.has(cutId)),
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

function extendSnapshotClocks(
  clocks: Map<number, number>,
  structs: BodyBatchProof["structs"],
): boolean {
  for (const [client, ranges] of structs) {
    let clock = clocks.get(client) ?? 0;
    for (const range of ranges) {
      if (range.clock > clock) return false;
      clock = Math.max(clock, range.end);
    }
    clocks.set(client, clock);
  }
  return true;
}

function coversConfirmedBasis(
  requirement: ArtifactSeedRequirement,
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
    const clocks = new Map(offered.sv);
    const deletes = [offered.ds];
    for (const { source } of requirement.authored ?? []) {
      const update = readBodyBatchProof(source.rawUpdate);
      if (!extendSnapshotClocks(clocks, update.structs)) return false;
      deletes.push(update.deletes);
    }
    // The additional intervals are an ability to replay an attributed edit,
    // independent of whether this successor has acknowledged its placement.
    return snapshotContainsSnapshot(
      Y.createSnapshot(Y.mergeDeleteSets(deletes), clocks),
      Y.snapshot(confirmed),
    );
  } catch {
    return false;
  } finally {
    confirmed.destroy();
  }
}

function matchesAuthoredPredecessor(
  requirement: ArtifactSeedRequirement,
  confirmed: Y.Doc,
  seed: Y.Doc,
  bodyName: string,
): boolean {
  const edits = requirement.authored;
  const first = edits?.[0];
  if (edits === undefined || first === undefined) return false;
  const replay = new Y.Doc();
  try {
    Y.applyUpdate(replay, first.source.baseUpdate);
    const base = readMarkdownBodyProof(replay, bodyName);
    const current = readMarkdownBodyProof(confirmed, bodyName);
    const destination = readMarkdownBodyProof(seed, bodyName);
    if (base === null || current === null || destination === null) return false;
    if (!base.body.eq(destination.body)) return false;

    // Across document identities, match the body before local edits only
    // after reconstructing the complete source authority with those edits.
    // A missing peer clock, deletion or thread anchor still blocks takeover.
    for (const { source } of edits) Y.applyUpdate(replay, source.rawUpdate);
    const restored = readMarkdownBodyProof(replay, bodyName);
    return (
      restored !== null &&
      Y.equalSnapshots(restored.snapshot, current.snapshot) &&
      restored.body.eq(current.body)
    );
  } finally {
    replay.destroy();
  }
}

export function seedCoversOutgoingBody(
  requirement: ArtifactSeedRequirement,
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
    if (matchesAuthoredPredecessor(requirement, covered, seed, name))
      return true;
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
