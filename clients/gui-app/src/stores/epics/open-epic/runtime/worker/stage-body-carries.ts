import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import {
  snapshotContainsSnapshot,
  snapshotContainsBodyUpdate,
} from "../body-update-coverage";
import type { ArtifactBodyReplaySource } from "../artifact-room-tier";
import {
  coveredNamedBodyWrite,
  type AuthoredBodyCarry,
} from "./renderer-body-cut";
import {
  equalReplayBytes,
  readMarkdownBodyProof,
  stageArtifactBodyReplay,
} from "./stage-artifact-body-replay";

interface BodyCarryPlacement {
  readonly source: ArtifactBodyReplaySource;
  readonly authored?: AuthoredBodyCarry | undefined;
  readonly isCurrent?: () => boolean;
}

export interface StagedBodyCarryBatch<Placement> {
  readonly seedSnapshot: Uint8Array;
  readonly update: Uint8Array | null;
  readonly placedCarries: readonly Placement[];
  readonly unplacedCarries: Placement[];
}

interface Translation {
  readonly source: ArtifactBodyReplaySource;
  readonly basis: Y.Snapshot;
  readonly bytes: Uint8Array;
}

/** Competing detached candidates can be staged before either reaches the
 * authority. Keep their distinct translations with the original renderer cut
 * until its owner releases it. A staged write is never proof of delivery. */
const translatedWrites = new WeakMap<AuthoredBodyCarry["cut"], Translation[]>();

export function stageBodyCarries<Placement extends BodyCarryPlacement>(
  artifactId: string,
  doc: Y.Doc,
  carries: readonly Placement[],
): StagedBodyCarryBatch<Placement> {
  const initial = Y.snapshot(doc);
  const seedSnapshot = Y.encodeSnapshot(initial);
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
    return {
      seedSnapshot,
      update: null,
      placedCarries: [],
      unplacedCarries: [...carries],
    };
  if (rendererChainMatchesSeed(artifactId, doc, carries)) {
    // Every cut in this submission shares the exact seed receipt. Mixing
    // skipped cuts with a later write could credit them from unrelated bytes.
    return {
      seedSnapshot,
      update: null,
      placedCarries: carries,
      unplacedCarries: [],
    };
  }

  const updates: Uint8Array[] = [];
  const coveredBytes: Uint8Array[] = [];
  const placedCarries: Placement[] = [];
  const unplacedCarries: Placement[] = [];
  for (const carry of carries) {
    if (carry.isCurrent?.() === false) continue;
    const placed = stageCut(artifactId, doc, carry, initial);
    if (placed.kind === "unplaced") {
      unplacedCarries.push(carry);
      continue;
    }
    placedCarries.push(carry);
    if (placed.kind === "covered") coveredBytes.push(placed.bytes);
    else if (placed.update !== null) updates.push(placed.update);
  }
  return {
    seedSnapshot,
    update:
      updates.length === 0
        ? null
        : Y.mergeUpdates([...coveredBytes, ...updates]),
    placedCarries,
    unplacedCarries,
  };
}

function stageCut(
  artifactId: string,
  doc: Y.Doc,
  carry: BodyCarryPlacement,
  initial: Y.Snapshot,
) {
  const cut = carry.authored?.cut;
  if (cut === undefined)
    return stageArtifactBodyReplay(artifactId, doc, carry.source, []);
  const named = coveredNamedBodyWrite(cut, doc.guid, initial);
  if (named !== undefined) return { kind: "covered" as const, bytes: named };
  const alternatives = translatedWrites.get(cut) ?? [];
  const matching = alternatives.filter(
    (prior) =>
      equalReplayBytes(prior.source.baseUpdate, carry.source.baseUpdate) &&
      equalReplayBytes(prior.source.localUpdate, carry.source.localUpdate),
  );
  const covered = matching.find((prior) =>
    snapshotContainsBodyUpdate(initial, prior.bytes),
  );
  if (
    covered !== undefined &&
    readMarkdownBodyProof(doc, artifactBodyFragmentName(artifactId)) !== null
  )
    return { kind: "covered" as const, bytes: covered.bytes };
  const basis = Y.snapshot(doc);
  const reusable = matching.find((prior) =>
    Y.equalSnapshots(prior.basis, basis),
  );
  if (reusable !== undefined) {
    Y.applyUpdate(doc, reusable.bytes);
    return { kind: "placed" as const, update: reusable.bytes };
  }
  const placed = stageArtifactBodyReplay(artifactId, doc, carry.source, []);
  if (placed.kind === "placed" && placed.update !== null) {
    alternatives.push({ source: carry.source, basis, bytes: placed.update });
    translatedWrites.set(cut, alternatives);
  }
  return placed;
}

function successiveRendererCarries(
  previous: BodyCarryPlacement,
  next: BodyCarryPlacement,
): boolean {
  const first = previous.authored;
  const second = next.authored;
  if (first === undefined || second === undefined) return false;
  return (
    first.origin === second.origin &&
    first.pin === second.pin &&
    first.position + 1 === second.position &&
    first.cut.artifactId === second.cut.artifactId &&
    first.cut.binding === second.cut.binding &&
    first.cut.attachment === second.cut.attachment &&
    first.cut.sequence < second.cut.sequence &&
    previous.source.sourceDocGuid === next.source.sourceDocGuid
  );
}

function decodeMarkdownBodyProof(update: Uint8Array, bodyName: string) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    return readMarkdownBodyProof(doc, bodyName);
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

function rendererChainMatchesSeed(
  artifactId: string,
  seed: Y.Doc,
  group: readonly BodyCarryPlacement[],
): boolean {
  if (group.length < 2) return false;
  const last = group[group.length - 1];
  for (let index = 1; index < group.length; index += 1) {
    if (!successiveRendererCarries(group[index - 1], group[index]))
      return false;
  }
  const bodyName = artifactBodyFragmentName(artifactId);
  const candidate = readMarkdownBodyProof(seed, bodyName);
  if (candidate === null) return false;
  const terminal = decodeMarkdownBodyProof(last.source.localUpdate, bodyName);
  if (
    terminal === null ||
    !snapshotContainsSnapshot(candidate.snapshot, terminal.snapshot)
  )
    return false;

  let prior: Y.Snapshot | null = null;
  for (const carry of group) {
    if (carry.isCurrent?.() === false) return false;
    const base = decodeMarkdownBodyProof(carry.source.baseUpdate, bodyName);
    const local =
      carry === last
        ? terminal
        : decodeMarkdownBodyProof(carry.source.localUpdate, bodyName);
    if (
      base === null ||
      local === null ||
      !snapshotContainsSnapshot(local.snapshot, base.snapshot) ||
      (prior !== null && !Y.equalSnapshots(prior, base.snapshot))
    ) {
      return false;
    }
    prior = local.snapshot;
  }
  return true;
}
