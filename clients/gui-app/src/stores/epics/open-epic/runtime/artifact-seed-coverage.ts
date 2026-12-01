import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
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
import type { CapturedRendererBodyCut } from "./worker/renderer-body-cut";
import { readMarkdownBodyProof } from "./worker/stage-artifact-body-replay";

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

export function seedMatchesAuthoredCarry(
  artifactId: string,
  source: CapturedRendererBodyCut,
  seed: { readonly update: Uint8Array },
): boolean {
  return [source.baseUpdate, source.localUpdate].some((coveredUpdate) =>
    seedCoversOutgoingBody(
      {
        artifactId,
        sourceDocGuid: source.sourceDocGuid,
        receipt: null,
        coveredUpdate,
      },
      undefined,
      seed.update,
    ),
  );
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
    const { schema } = artifactDocumentBundle;
    const coveredBody = yXmlFragmentToProseMirrorRootNode(
      covered.getXmlFragment(name),
      schema,
    );
    const seedBody = yXmlFragmentToProseMirrorRootNode(
      seed.getXmlFragment(name),
      schema,
    );
    return !decoding.repaired && coveredBody.eq(seedBody);
  } catch {
    return false;
  } finally {
    covered.destroy();
    seed.destroy();
  }
}
