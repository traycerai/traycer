import {
  inspectBodyCarrySources,
  type BodyCarryInterval,
} from "./body-carry-source-reader";
import {
  BodyCarryStaging,
  PassOutput,
  type BodyCarryAttempt,
  type OwedBodyWork,
} from "./owed-body-work";
import * as Y from "yjs";
import type { ArtifactBodyReplaySource } from "../artifact-room-tier";
import {
  SequentialRendererCut,
  type RendererBodyCutRef,
} from "./renderer-body-cut";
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

interface CarryCandidate {
  readonly candidate: Y.Doc;
  readonly authority: Y.Snapshot | null;
  readonly attempt?: BodyCarryAttempt;
  readonly intervals?:
    | ReadonlyMap<ArtifactBodyReplaySource, BodyCarryInterval>
    | undefined;
}

export function stageBodyCarries<Placement extends BodyCarryPlacement>(
  artifactId: string,
  target: Y.Doc | CarryCandidate,
  carries: readonly Placement[],
): StagedBodyCarryBatch<Placement> {
  const doc = "candidate" in target ? target.candidate : target;
  const initial = Y.snapshot(doc);
  const candidate: CarryCandidate =
    "candidate" in target ? target : { candidate: doc, authority: initial };
  const seedSnapshot = Y.encodeSnapshot(initial);
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
    return {
      seedSnapshot,
      update: null,
      placedCarries: [],
      unplacedCarries: [...carries],
    };
  const sequenceBytes: Uint8Array[] = [];
  const output = new PassOutput();
  // A placement that accounted bytes the authority lacks makes the batch a write.
  const accounted = { wrote: false };
  const placedCarries: Placement[] = [];
  const unplacedCarries: Placement[] = [];
  const staging = new BodyCarryStaging(
    doc,
    candidate.intervals ??
      inspectBodyCarrySources(
        artifactId,
        carries.flatMap(({ source }) =>
          source instanceof SequentialRendererCut ? [source] : [],
        ),
      ).intervals,
    doc.guid,
    false,
  );
  function stageOne(carry: Placement): void {
    if (carry.isCurrent?.() === false) return;
    const placed = stageCarry(artifactId, carry, candidate, {
      staging,
      output,
    });
    if (placed.kind === "unplaced") {
      unplacedCarries.push(carry);
      return;
    }
    placedCarries.push(carry);
    accounted.wrote ||= placed.wrote;
  }
  function stageRun(index: number, run: SequentialRendererCut[]) {
    const end = index + Math.max(run.length, 1);
    const first = carries[index];
    if (run.length > 1 && candidate.authority && candidate.attempt) {
      const destination = {
        authority: candidate.authority,
        attempt: candidate.attempt,
        binding: first.sourceBinding,
      };
      const native = first.work.placeNativeSequence(run, staging, destination);
      let placed = native !== null ? [native] : null;
      if (placed === null) {
        // The first translated edit establishes a block correspondence.
        if (placedCarries.length === 0) {
          stageOne(carries[index++]);
          run = run.slice(1);
        }
        placed = first.work.placeTranslatedSequence(
          artifactId,
          run,
          staging,
          destination,
        );
      }
      if (placed !== null) {
        for (const bytes of placed) sequenceBytes.push(bytes);
        for (; index < end; index++) placedCarries.push(carries[index]);
        return end;
      }
    }
    for (; index < end; index++) stageOne(carries[index]);
    return end;
  }

  try {
    for (let index = 0; index < carries.length;)
      index = stageRun(index, nativeSequence(carries, index));
  } finally {
    staging.discardCandidate();
  }
  return {
    seedSnapshot,
    update:
      accounted.wrote || sequenceBytes.length > 0
        ? output.merged(sequenceBytes)
        : null,
    placedCarries,
    unplacedCarries,
  };
}

function nativeSequence<Placement extends BodyCarryPlacement>(
  carries: readonly Placement[],
  index: number,
): SequentialRendererCut[] {
  const first = carries[index];
  const sources: SequentialRendererCut[] = [];
  for (let i = index; i < carries.length; i++) {
    const carry = carries[i];
    const source = carry.source;
    const last = sources.at(-1);
    if (
      !(source instanceof SequentialRendererCut) ||
      carry.authored === undefined ||
      carry.isCurrent?.() === false ||
      carry.work !== first.work ||
      carry.sourceBinding !== first.sourceBinding ||
      (last !== undefined &&
        (last.sourceDocGuid !== source.sourceDocGuid ||
          last.includedLocalSequence >= source.includedLocalSequence))
    )
      break;
    sources.push(source);
  }
  return sources;
}

function stageCarry(
  artifactId: string,
  carry: BodyCarryPlacement,
  { candidate: doc, authority, attempt }: CarryCandidate,
  { staging, output }: { staging: BodyCarryStaging; output: PassOutput },
) {
  return carry.work.place(
    doc,
    carry.source,
    (source, candidate, blocks) =>
      stageArtifactBodyReplay(artifactId, candidate, source, blocks),
    {
      attempt,
      readSource: (source) =>
        readArtifactBodyReplayProof(source, artifactId)?.snapshot ?? null,
      raw:
        carry.authored !== undefined &&
        carry.source instanceof SequentialRendererCut
          ? carry.source.rawUpdate
          : (carry.authored?.capture()?.rawUpdate ?? carry.source.workerUpdate),
      staging,
      output,
      authority,
      binding: carry.sourceBinding,
    },
  );
}
