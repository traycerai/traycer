import {
  inspectBodyCarrySources,
  type BodyCarryIntervals,
} from "./body-carry-source-reader";
import {
  readBodyBatchProof,
  type BodyBatchProof,
} from "../body-update-coverage";
import {
  authoredUpdate,
  BodyCarryStaging,
  PassOutput,
  type BodyCarryAttempt,
  type OwedBodyWork,
} from "./owed-body-work";
import * as Y from "yjs";
import { MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS } from "@traycer/protocol/host/epic/artifact-subscribe";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  SequentialRendererCut,
  type RendererBodyCutRef,
} from "./renderer-body-cut";
import {
  readArtifactBodyReplayProof,
  stageArtifactBodyReplay,
} from "./stage-artifact-body-replay";
import {
  ArrivedEdits,
  NO_SESSION_RECORDS,
  type SessionRecords,
  type UnansweredDeletes,
} from "../session-records";
import { ServedBody } from "./served-body";
import type { PlacedSessions } from "./own-body-edits";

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
  /** `update` as the edits it was joined from, when it was joined from several. */
  readonly parts?: readonly Uint8Array[];
  readonly placedCarries: readonly Placement[];
  readonly unplacedCarries: Placement[];
  /**
   * The last of `parts` that holds any of a placed carry, -1 where it wrote
   * nothing, undefined for a carry this batch did not place. Given with
   * `parts`: once every part up to that one is answered, the server has the
   * whole carry.
   */
  readonly lastPartOf?: (carry: Placement) => number | undefined;
  /** What can be stated of the earlier documents with this batch. */
  readonly readPlaced?: () => PlacedSessions;
  /** The same, of what the parts up to and including `part` place. */
  readonly readPlacedThrough?: (part: number) => PlacedSessions;
}

interface CarryCandidate {
  readonly candidate: Y.Doc;
  readonly authority: Y.Snapshot | null;
  readonly attempt?: BodyCarryAttempt;
  readonly intervals?: BodyCarryIntervals | undefined;
  readonly records?: SessionRecords | undefined;
}

/** The bytes of the one edit a carry holds, or undefined when it holds more. */
function carriedUpdate({
  source,
  authored,
}: BodyCarryPlacement): Uint8Array | undefined {
  return authored !== undefined && source instanceof SequentialRendererCut
    ? source.rawUpdate
    : (authored?.capture()?.rawUpdate ?? source.workerUpdate);
}

function editOf(carry: BodyCarryPlacement): BodyBatchProof {
  return readBodyBatchProof(authoredUpdate(carry.source, carriedUpdate(carry)));
}

/** The edit as the window's editor produced it, or undefined for other bytes. */
function typedUpdate({
  source,
  authored,
}: BodyCarryPlacement): Uint8Array | undefined {
  return authored?.archived !== true &&
    "rawUpdate" in source &&
    source.rawUpdate instanceof Uint8Array
    ? source.rawUpdate
    : undefined;
}

/** A negative answer buys nothing unless the outgoing statement can cover
 * a held deletion. Even a promising batch still needs checkedPlacing. */
export function tryHeldDeletion<T>(
  records: SessionRecords,
  carries: readonly BodyCarryPlacement[],
  replay: () => T,
): T | null {
  const sets: Y.Snapshot["ds"][] = [];
  for (const carry of carries) {
    if (records.get(carry.source.sourceDocGuid)?.length !== 0) continue;
    const update = carry.authored?.readHeld?.()?.update;
    if (!update) return null;
    const { ds } = Y.decodeUpdate(update);
    if (ds.clients.size) sets.push(ds);
  }
  if (sets.length === 0) return null;
  // Only bound a backlog in one session. Other sessions have their own
  // limits, and a single edit is cheap enough to check exactly.
  const required = Y.mergeDeleteSets(sets);
  if (carries.length > 1 && exceedsSnapshotLimit(required)) {
    const {
      work,
      source: { sourceDocGuid },
    } = carries[0];
    const sameSource = carries.every(
      (carry) =>
        carry.work === work &&
        carry.source.sourceDocGuid === sourceDocGuid &&
        typedUpdate(carry) === carry.authored?.readHeld?.()?.update,
    );
    if (sameSource && !work.mayBridge(sourceDocGuid, required)) return null;
  }
  return replay();
}

/** Even the last edit can join gaps. Each remaining range costs at least
 * two bytes (clock and length) before base64 encoding. */
function exceedsSnapshotLimit(required: Y.Snapshot["ds"]): boolean {
  const limit = Math.floor(MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS / 4) * 3;
  let bytes = 0;
  for (const ranges of required.clients.values()) {
    bytes += 2 * ranges.length;
    if (bytes > limit) return true;
  }
  return false;
}

/**
 * How a run of one chain of renderer cuts was placed, as one stage of every
 * carry would place it: still seeking the first write, one translated run, one
 * native run, or one edit at a time. `closed`: a single cut placed by itself,
 * which one stage would have placed with the cuts after it.
 */
type RunPhase = "seeking" | "translated" | "native" | "fallback" | "closed";

/**
 * Carries staged in steps on one candidate through one pass. A step places
 * carries after every carry already placed, and continues the run the last
 * step ended in as one stage of all the carries would.
 */
export class BodyCarryBatch<Placement extends BodyCarryPlacement> {
  readonly seedSnapshot: Uint8Array;
  private readonly complete: boolean;
  private readonly staging: BodyCarryStaging;
  private readonly served: ServedBody;
  private readonly arrived: ArrivedEdits;
  private readonly output = new PassOutput();
  // A placement that accounted bytes the authority lacks makes the batch a write.
  private readonly accounted = { wrote: false };
  private readonly sequenceBytes: Uint8Array[] = [];
  /** The server's document already has these: nothing to write. */
  private readonly arrivedCarries: Placement[] = [];
  private readonly placedCarries: Placement[] = [];
  /** How many chunks and sequence updates the pass held once each was placed. */
  private readonly reached = new Map<
    Placement,
    { readonly chunks: number; readonly sequences: number }
  >();
  private readonly works = new Set<OwedBodyWork>();
  private readonly unplacedCarries: Placement[] = [];
  private tail: { readonly last: Placement; readonly phase: RunPhase } | null =
    null;

  /** `server`: the server's copy the candidate was made from, or null if unknown. */
  constructor(
    private readonly artifactId: string,
    private readonly target: CarryCandidate,
    intervals: BodyCarryIntervals,
    server: Y.Snapshot | null,
  ) {
    const doc = target.candidate;
    const start = Y.snapshot(doc);
    this.seedSnapshot = Y.encodeSnapshot(start);
    this.complete =
      doc.store.pendingStructs === null && doc.store.pendingDs === null;
    this.staging = new BodyCarryStaging(doc, intervals, doc.guid, false);
    this.served = new ServedBody(server && { authority: server, start });
    this.arrived = new ArrivedEdits(
      target.records ?? NO_SESSION_RECORDS,
      server && { docGuid: doc.guid, holds: server },
    );
  }

  /** Whether staging `added` after this batch places them as one stage would. */
  extends(added: readonly Placement[]): boolean {
    const tail = this.tail;
    if (
      added.length > 0 &&
      tail?.phase === "closed" &&
      nativeSequence([tail.last, added[0]], 0).length > 1
    )
      return false;
    return !added.some(({ source }) => this.arrived.deletesMore(source));
  }

  stage(offered: readonly Placement[]): void {
    if (!this.complete) {
      for (const carry of offered) this.unplacedCarries.push(carry);
      return;
    }
    this.holdEdits(offered);
    const carries: Placement[] = [];
    for (const carry of offered)
      (this.hasArrived(carry) ? this.arrivedCarries : carries).push(carry);
    try {
      let index = this.continueRun(carries);
      while (index < carries.length)
        index = this.stageRun(carries, index, nativeSequence(carries, index));
    } finally {
      this.staging.discardCandidate();
    }
  }

  result(): StagedBodyCarryBatch<Placement> {
    const writes = this.accounted.wrote || this.sequenceBytes.length > 0;
    const parts = writes ? this.output.parts(this.sequenceBytes) : [];
    const chunks = parts.length - this.sequenceBytes.length;
    const last = new Map<Placement, number>();
    for (const carry of this.arrivedCarries) last.set(carry, -1);
    for (const [carry, at] of this.reached)
      last.set(
        carry,
        at.sequences > 0
          ? chunks + at.sequences - 1
          : this.output.lastPart(at.chunks),
      );
    return {
      seedSnapshot: this.seedSnapshot,
      update: writes ? this.output.merged(this.sequenceBytes) : null,
      ...(parts.length > 1
        ? { parts, lastPartOf: (carry: Placement) => last.get(carry) }
        : {}),
      placedCarries: [...this.arrivedCarries, ...this.placedCarries],
      unplacedCarries: [...this.unplacedCarries],
      readPlaced: () => this.readPlaced(undefined),
      readPlacedThrough: (part) => {
        const holds = heldWith(
          Y.decodeSnapshot(this.seedSnapshot),
          parts.slice(0, part + 1),
        );
        return holds === null ? [] : this.readPlaced(holds);
      },
    };
  }

  /**
   * What can be stated of the earlier documents for the target as it stands
   * with `holds`, or with everything this batch placed.
   */
  private readPlaced(holds: Y.Snapshot | undefined): PlacedSessions {
    const { candidate, attempt, records } = this.target;
    return [...this.works].flatMap((work) =>
      work.readPlaced(candidate, candidate.guid, {
        records: records ?? NO_SESSION_RECORDS,
        attempt,
        ...(holds === undefined ? {} : { holds }),
      }),
    );
  }

  private notePlaced(carry: Placement): void {
    this.placedCarries.push(carry);
    this.reached.set(carry, {
      chunks: this.output.size,
      sequences: this.sequenceBytes.length,
    });
  }

  private holdEdits(offered: readonly Placement[]): void {
    for (const carry of offered) {
      this.works.add(carry.work);
      const typed = typedUpdate(carry);
      if (typed !== undefined)
        carry.work.noteTyped(carry.sourceBinding, carry.source, typed);
      this.arrived.hold(carry.source, () => editOf(carry));
    }
    for (const work of this.works) work.holdPlaced(this.arrived);
  }

  private hasArrived(carry: Placement): boolean {
    return (
      carry.isCurrent?.() !== false &&
      carry.work.hasArrived(
        carry.sourceBinding,
        carry.source,
        { raw: carriedUpdate(carry), typed: typedUpdate(carry) },
        this.arrived,
      )
    );
  }

  private stageOne(carry: Placement): void {
    if (carry.isCurrent?.() === false) return;
    const placed = stageCarry(this.artifactId, carry, this.target, {
      staging: this.staging,
      output: this.output,
      served: this.served,
      unanswered: this.arrived.unansweredDeletes(carry.source.sourceDocGuid),
    });
    if (placed.kind === "unplaced") {
      this.unplacedCarries.push(carry);
      return;
    }
    this.notePlaced(carry);
    this.accounted.wrote ||= placed.wrote;
  }

  /** The carries that continue the last step's run, placed as part of it. */
  private continueRun(carries: readonly Placement[]): number {
    const tail = this.tail;
    if (tail === null || nativeSequence([tail.last, ...carries], 0).length < 2)
      return 0;
    const run = nativeSequence(carries, 0);
    if (tail.phase === "seeking" || tail.phase === "translated")
      this.tail = this.placeRun(carries, 0, run, {
        seek: tail.phase === "seeking",
        continues: tail.phase === "translated",
      });
    else if (tail.phase === "native" && this.appendNative(carries, run))
      this.tail = { last: carries[run.length - 1], phase: "native" };
    else {
      for (let index = 0; index < run.length; index++)
        this.stageOne(carries[index]);
      this.tail = { last: carries[run.length - 1], phase: tail.phase };
    }
    return run.length;
  }

  /**
   * Place a run's cuts from `start` as one stage places them after its native
   * attempt. While seeking, one at a time until the batch's first write. Then
   * each cut the translated run can append joins it; a cut it cannot append,
   * such as a deletion, is placed by itself and the run continues after it.
   * The decision is made cut by cut, so any split of the run into steps
   * places it the same way. A run whose first append is refused is placed one
   * cut at a time.
   */
  private placeRun(
    carries: readonly Placement[],
    start: number,
    run: readonly SequentialRendererCut[],
    { seek, continues }: { seek: boolean; continues: boolean },
  ) {
    const last = carries[start + run.length - 1];
    let placed = 0;
    if (seek)
      while (placed < run.length && !this.accounted.wrote) {
        this.stageOne(carries[start + placed]);
        placed++;
      }
    // After the run's first write, the run continues from its last write.
    let active = continues || (seek && this.accounted.wrote);
    while (placed < run.length) {
      const appended = this.appendTranslated(
        carries,
        start + placed,
        run.slice(placed),
        active,
      );
      if (appended > 0) {
        placed += appended;
        active = true;
      } else if (active) {
        this.stageOne(carries[start + placed]);
        placed++;
      } else {
        for (; placed < run.length; placed++)
          this.stageOne(carries[start + placed]);
        return { last, phase: "fallback" as const };
      }
    }
    const phase: RunPhase =
      active || this.accounted.wrote ? "translated" : "seeking";
    return { last, phase };
  }

  /** Whether the native run the last step ended in took all of `run`. */
  private appendNative(
    carries: readonly Placement[],
    run: readonly SequentialRendererCut[],
  ): boolean {
    const { authority, attempt } = this.target;
    const first = carries[0];
    if (
      !authority ||
      !attempt ||
      !first.work.placeNativeSequence(
        run,
        this.staging,
        {
          authority,
          attempt,
          binding: first.sourceBinding,
          continues: true,
          client: this.served.client,
        },
        this.output,
      )
    )
      return false;
    this.accounted.wrote = true;
    for (let index = 0; index < run.length; index++)
      this.notePlaced(carries[index]);
    return true;
  }

  /** How many of `run`'s leading cuts the translated run appended. */
  private appendTranslated(
    carries: readonly Placement[],
    at: number,
    run: readonly SequentialRendererCut[],
    continues: boolean,
  ): number {
    const { authority, attempt } = this.target;
    const first = carries[at];
    if (!authority || !attempt) return 0;
    // A run is appended as it was typed, with what was deleted again after it.
    const { sourceDocGuid } = first.source;
    if (this.arrived.unansweredDeletes(sourceDocGuid)?.takenBack.clients.size)
      return 0;
    const bytes = first.work.placeTranslatedSequence(
      this.artifactId,
      run,
      this.staging,
      {
        authority,
        attempt,
        binding: first.sourceBinding,
        continues,
        client: this.served.client,
      },
    );
    if (bytes === null) return 0;
    for (const [index, update] of bytes.entries()) {
      this.sequenceBytes.push(update);
      this.notePlaced(carries[at + index]);
    }
    return bytes.length;
  }

  private stageRun(
    carries: readonly Placement[],
    start: number,
    run: SequentialRendererCut[],
  ): number {
    const end = start + Math.max(run.length, 1);
    const first = carries[start];
    const { authority, attempt } = this.target;
    const seeking = this.placedCarries.length === 0;
    if (run.length > 1 && authority && attempt) {
      const native = first.work.placeNativeSequence(
        run,
        this.staging,
        {
          authority,
          attempt,
          binding: first.sourceBinding,
          continues: false,
          client: this.served.client,
        },
        this.output,
      );
      this.accounted.wrote ||= native;
      if (native) {
        for (let index = start; index < end; index++)
          this.notePlaced(carries[index]);
        this.tail = { last: carries[end - 1], phase: "native" };
        return end;
      }
      // The first translated write establishes a block correspondence.
      // Held words the seed already holds before it write nothing.
      this.tail = this.placeRun(carries, start, run, {
        seek: seeking,
        continues: false,
      });
      return end;
    }
    for (let index = start; index < end; index++) this.stageOne(carries[index]);
    this.tail = this.singleTail(run, carries[end - 1], seeking);
    return end;
  }

  /** A run staged one cut at a time, as a later step may continue it. */
  private singleTail(
    run: readonly SequentialRendererCut[],
    last: Placement,
    seeking: boolean,
  ): { readonly last: Placement; readonly phase: RunPhase } | null {
    if (run.length === 0) return null;
    const { authority, attempt } = this.target;
    if (!authority || !attempt) return { last, phase: "fallback" };
    if (!seeking) return { last, phase: "closed" };
    return { last, phase: this.accounted.wrote ? "translated" : "seeking" };
  }
}

/**
 * `seed` with `parts` in it. Null when a part does not continue what stands
 * before it: what the parts hold by themselves cannot be said then.
 */
function heldWith(
  seed: Y.Snapshot,
  parts: readonly Uint8Array[],
): Y.Snapshot | null {
  const clocks = new Map(seed.sv);
  const deleted = [seed.ds];
  const added: { client: number; clock: number; end: number }[] = [];
  for (const part of parts) {
    const { structs, deletes } = readBodyBatchProof(part);
    deleted.push(deletes);
    for (const [client, ranges] of structs)
      for (const { clock, end } of ranges) added.push({ client, clock, end });
  }
  added.sort((left, right) => left.clock - right.clock);
  for (const { client, clock, end } of added) {
    const held = clocks.get(client) ?? 0;
    if (clock > held) return null;
    if (end > held) clocks.set(client, end);
  }
  return Y.createSnapshot(Y.mergeDeleteSets(deleted), clocks);
}

/** `batch`: place the carries after those it holds, on its candidate. */
export function stageBodyCarries<Placement extends BodyCarryPlacement>(
  artifactId: string,
  target:
    | Y.Doc
    | CarryCandidate
    | { readonly batch: BodyCarryBatch<Placement> },
  carries: readonly Placement[],
): StagedBodyCarryBatch<Placement> {
  if ("batch" in target) {
    target.batch.stage(carries);
    return target.batch.result();
  }
  const doc = "candidate" in target ? target.candidate : target;
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
    return {
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(doc)),
      update: null,
      placedCarries: [],
      unplacedCarries: [...carries],
    };
  // A bare document is a destination only. It never stands in for the
  // server's copy, and it is stated here that it took in none of the carries.
  const candidate: CarryCandidate =
    "candidate" in target
      ? target
      : {
          candidate: doc,
          authority: Y.snapshot(doc),
          records: new Map(
            carries.map(({ source }) => [
              source.sourceDocGuid,
              [Y.emptySnapshot],
            ]),
          ),
        };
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
    "candidate" in target ? target.authority : null,
  );
  batch.stage(carries);
  return batch.result();
}

/**
 * `held`, already placed on `batch`, with `tail` placed after it as one stage
 * of all the carries would place them. `"refused"` when the tail would not
 * continue the batch's last run that way; the batch is then untouched.
 * `"partial"` when any carry is left unplaced: the batch's candidate then
 * holds part of the tail, so it must be neither committed nor extended.
 */
export function extendBodyCarryBatch<Placement extends BodyCarryPlacement>(
  artifactId: string,
  batch: BodyCarryBatch<Placement>,
  held: readonly Placement[],
  tail: readonly Placement[],
): StagedBodyCarryBatch<Placement> | "refused" | "partial" {
  if (!batch.extends(tail)) return "refused";
  const staged = stageBodyCarries(artifactId, { batch }, tail);
  return staged.placedCarries.length === held.length + tail.length
    ? staged
    : "partial";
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
      carry.work.wasPlaced(carry.sourceBinding, source.includedLocalSequence) ||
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
  { candidate: doc, authority, attempt, records }: CarryCandidate,
  {
    staging,
    output,
    served,
    unanswered,
  }: {
    staging: BodyCarryStaging;
    output: PassOutput;
    served: ServedBody;
    unanswered: UnansweredDeletes | undefined;
  },
) {
  return carry.work.place(
    doc,
    carry.source,
    (source, candidate, blocks) =>
      stageArtifactBodyReplay(artifactId, candidate, source, {
        ...blocks,
        keepAuthoredRanges: records?.opening !== undefined,
      }),
    {
      attempt,
      readSource: (source) =>
        readArtifactBodyReplayProof(source, artifactId)?.snapshot ?? null,
      raw: carriedUpdate(carry),
      staging,
      output,
      served,
      unanswered,
      authority,
      binding: carry.sourceBinding,
    },
  );
}
