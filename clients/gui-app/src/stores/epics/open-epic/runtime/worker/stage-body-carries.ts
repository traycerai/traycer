import {
  inspectBodyCarrySources,
  type BodyCarryIntervals,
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
  readonly intervals?: BodyCarryIntervals | undefined;
}

/**
 * Carries staged in steps on one candidate through one pass. A step places
 * carries after every carry already placed; the update covers all steps.
 */
export class BodyCarryBatch<Placement extends BodyCarryPlacement> {
  readonly seedSnapshot: Uint8Array;
  private readonly staging: BodyCarryStaging;
  private readonly output = new PassOutput();
  // A placement that accounted bytes the authority lacks makes the batch a write.
  private readonly accounted = { wrote: false };
  private readonly sequenceBytes: Uint8Array[] = [];
  private readonly placedCarries: Placement[] = [];
  private readonly unplacedCarries: Placement[] = [];

  constructor(
    private readonly artifactId: string,
    private readonly target: CarryCandidate,
    intervals: BodyCarryIntervals,
  ) {
    const doc = target.candidate;
    this.seedSnapshot = Y.encodeSnapshot(Y.snapshot(doc));
    this.staging = new BodyCarryStaging(doc, intervals, doc.guid, false);
  }

  stage(carries: readonly Placement[]): void {
    try {
      for (let index = 0; index < carries.length;)
        index = this.stageRun(carries, index, nativeSequence(carries, index));
    } finally {
      this.staging.discardCandidate();
    }
  }

  result(): StagedBodyCarryBatch<Placement> {
    return {
      seedSnapshot: this.seedSnapshot,
      update:
        this.accounted.wrote || this.sequenceBytes.length > 0
          ? this.output.merged(this.sequenceBytes)
          : null,
      placedCarries: [...this.placedCarries],
      unplacedCarries: [...this.unplacedCarries],
    };
  }

  private stageOne(carry: Placement): void {
    if (carry.isCurrent?.() === false) return;
    const placed = stageCarry(this.artifactId, carry, this.target, {
      staging: this.staging,
      output: this.output,
    });
    if (placed.kind === "unplaced") {
      this.unplacedCarries.push(carry);
      return;
    }
    this.placedCarries.push(carry);
    this.accounted.wrote ||= placed.wrote;
  }

  private stageRun(
    carries: readonly Placement[],
    start: number,
    sequence: SequentialRendererCut[],
  ): number {
    let index = start;
    let run = sequence;
    const end = index + Math.max(run.length, 1);
    const first = carries[index];
    const { authority, attempt } = this.target;
    if (run.length > 1 && authority && attempt) {
      const destination = {
        authority,
        attempt,
        binding: first.sourceBinding,
      };
      const native = first.work.placeNativeSequence(
        run,
        this.staging,
        destination,
        this.output,
      );
      this.accounted.wrote ||= native;
      let placed: Uint8Array[] | null = native ? [] : null;
      if (placed === null) {
        // The first translated edit establishes a block correspondence.
        if (this.placedCarries.length === 0) {
          this.stageOne(carries[index++]);
          run = run.slice(1);
        }
        placed = first.work.placeTranslatedSequence(
          this.artifactId,
          run,
          this.staging,
          destination,
        );
      }
      if (placed !== null) {
        for (const bytes of placed) this.sequenceBytes.push(bytes);
        for (; index < end; index++) this.placedCarries.push(carries[index]);
        return end;
      }
    }
    for (; index < end; index++) this.stageOne(carries[index]);
    return end;
  }
}

export function stageBodyCarries<Placement extends BodyCarryPlacement>(
  artifactId: string,
  target: Y.Doc | CarryCandidate,
  carries: readonly Placement[],
): StagedBodyCarryBatch<Placement> {
  const doc = "candidate" in target ? target.candidate : target;
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
    return {
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(doc)),
      update: null,
      placedCarries: [],
      unplacedCarries: [...carries],
    };
  const candidate: CarryCandidate =
    "candidate" in target
      ? target
      : { candidate: doc, authority: Y.snapshot(doc) };
  const batch = new BodyCarryBatch<Placement>(
    artifactId,
    candidate,
    candidate.intervals ??
      inspectBodyCarrySources(
        artifactId,
        carries.flatMap(({ source }) =>
          source instanceof SequentialRendererCut ? [source] : [],
        ),
      ).intervals,
  );
  batch.stage(carries);
  return batch.result();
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
