import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
import * as Y from "yjs";
import type { ArtifactBodyReplaySource } from "../artifact-room-tier";
import type { AuthoredBodyCarry } from "./renderer-body-cut";
import {
  readMarkdownBodyProof,
  stageArtifactBodyReplay,
  stageProvedBodyReplay,
} from "./stage-artifact-body-replay";

interface BodyCarryPlacement {
  readonly source: ArtifactBodyReplaySource;
  readonly authored?: AuthoredBodyCarry | undefined;
  readonly isCurrent?: () => boolean;
  /** Set when the copy is proved to hold the text the edit was made on. */
  readonly proved?: ProvedBodyPlacement;
}

export interface StagedBodyCarryBatch<Placement> {
  readonly seedSnapshot: Uint8Array;
  readonly update: Uint8Array | null;
  readonly placedCarries: readonly Placement[];
  readonly unplacedCarries: Placement[];
}

export function stageBodyCarries<Placement extends BodyCarryPlacement>(
  artifactId: string,
  doc: Y.Doc,
  carries: readonly Placement[],
): StagedBodyCarryBatch<Placement> {
  const seedSnapshot = Y.encodeSnapshot(Y.snapshot(doc));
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
  const placedCarries: Placement[] = [];
  const unplacedCarries: Placement[] = [];
  for (const carry of carries) {
    if (carry.isCurrent?.() === false) continue;
    const placed =
      carry.proved === undefined
        ? stageArtifactBodyReplay(artifactId, doc, carry.source, [])
        : stageProvedBodyReplay(artifactId, doc, carry.source, carry.proved);
    if (placed.kind === "unplaced") {
      unplacedCarries.push(carry);
      continue;
    }
    placedCarries.push(carry);
    if (placed.update !== null) updates.push(placed.update);
  }
  return {
    seedSnapshot,
    update: updates.length === 0 ? null : Y.mergeUpdates(updates),
    placedCarries,
    unplacedCarries,
  };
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
  const last = group.at(-1);
  if (group.length < 2 || last === undefined) return false;
  for (let index = 1; index < group.length; index += 1) {
    if (!successiveRendererCarries(group[index - 1], group[index]))
      return false;
  }
  const bodyName = artifactBodyFragmentName(artifactId);
  const candidate = readMarkdownBodyProof(seed, bodyName);
  if (candidate === null) return false;
  const terminal = decodeMarkdownBodyProof(last.source.localUpdate, bodyName);
  if (terminal === null || !candidate.body.eq(terminal.body)) return false;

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
      (prior !== null && !Y.equalSnapshots(prior, base.snapshot))
    ) {
      return false;
    }
    prior = local.snapshot;
  }
  return true;
}
