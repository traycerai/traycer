import type { OwedBodyWork } from "./owed-body-work";
import * as Y from "yjs";
import type { ArtifactBodyReplaySource } from "../artifact-room-tier";
import type { RendererBodyCutRef } from "./renderer-body-cut";
import {
  readArtifactBodyReplayProof,
  stageArtifactBodyReplay,
} from "./stage-artifact-body-replay";

interface BodyCarryPlacement {
  readonly sourceBinding?: string;
  readonly work: OwedBodyWork;
  readonly source: ArtifactBodyReplaySource;
  readonly authored?: RendererBodyCutRef | undefined;
  readonly isCurrent?: () => boolean;
}

export interface StagedBodyCarryBatch<Placement> {
  readonly seedSnapshot: Uint8Array;
  readonly update: Uint8Array | null;
  readonly placedCarries: readonly Placement[];
  readonly unplacedCarries: Placement[];
}

export function stageBodyCarries<Placement extends BodyCarryPlacement>(
  artifactId: string,
  target:
    | Y.Doc
    | { readonly candidate: Y.Doc; readonly authority: Y.Snapshot | null },
  carries: readonly Placement[],
): StagedBodyCarryBatch<Placement> {
  const doc = "candidate" in target ? target.candidate : target;
  const initial = Y.snapshot(doc);
  const authority = "candidate" in target ? target.authority : initial;
  const seedSnapshot = Y.encodeSnapshot(initial);
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
    return {
      seedSnapshot,
      update: null,
      placedCarries: [],
      unplacedCarries: [...carries],
    };
  const updates: Uint8Array[] = [];
  const coveredBytes: Uint8Array[] = [];
  const placedCarries: Placement[] = [];
  const unplacedCarries: Placement[] = [];
  for (const carry of carries) {
    if (carry.isCurrent?.() === false) continue;
    const placed = stageCarry(artifactId, carry, doc, authority);
    if (placed.kind === "unplaced") {
      unplacedCarries.push(carry);
      continue;
    }
    placedCarries.push(carry);
    if (placed.update !== null) updates.push(placed.update);
    else if (placed.evidence !== undefined) coveredBytes.push(placed.evidence);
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

function stageCarry(
  artifactId: string,
  carry: BodyCarryPlacement,
  doc: Y.Doc,
  authority: Y.Snapshot | null,
) {
  return carry.work.place(
    doc,
    carry.source,
    (source, candidate) =>
      stageArtifactBodyReplay(artifactId, candidate, source, []),
    {
      readSource: (source) =>
        readArtifactBodyReplayProof(source, artifactId)?.snapshot ?? null,
      raw: carry.authored?.capture()?.rawUpdate,
      authority,
      destinationGuid: doc.guid,
      binding: carry.sourceBinding,
    },
  );
}
