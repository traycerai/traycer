import { translatedTextRun } from "./translated-text-run";
import type { BodyCarryInterval } from "./body-carry-source-reader";
import * as Y from "yjs";
import {
  SequentialRendererCut,
  type CapturedRendererBodyCut,
} from "./renderer-body-cut";
import type {
  BodyBlockTarget,
  BodyBlockTargets,
} from "@/lib/editor/place-uncovered-body-changes";
import type { ArtifactBodyReplaySource } from "../artifact-room-tier";
import {
  bodyBatchContainsProof,
  readBodyBatchProof,
  snapshotContainsBodyProof,
  snapshotContainsSnapshot,
  type BodyBatchProof,
} from "../body-update-coverage";

type Placement =
  | { readonly kind: "unplaced" }
  | {
      readonly kind: "placed";
      readonly update: Uint8Array | null;
      readonly evidence?: Uint8Array;
    };

interface BodyWrite {
  readonly native: boolean;
  readonly kind: "write";
  readonly sequence: number;
  readonly sourceGuid: string;
  readonly before: Y.Snapshot;
  readonly after: Y.Snapshot;
  readonly start: Uint8Array;
  readonly endpoint: Uint8Array;
  readonly destination: Y.Snapshot;
  readonly bytes: Uint8Array;
  readonly proof: BodyBatchProof;
}

interface BodyPeerMatch {
  readonly sequence: number;
  readonly kind: "peer-match";
  readonly sourceGuid: string;
  readonly after: Y.Snapshot;
  readonly seed: Y.Snapshot;
}

type PlacementProof = BodyWrite | BodyPeerMatch;

interface BlockCorrespondence {
  readonly target: BodyBlockTarget;
  readonly proof: PlacementProof;
}

interface PlannedPlacement {
  readonly proof: PlacementProof;
  readonly blocks: BodyBlockTargets | undefined;
}

function containsPlacement(seed: Y.Snapshot, placement: PlacementProof) {
  return placement.kind === "write"
    ? snapshotContainsBodyProof(seed, placement.proof)
    : snapshotContainsSnapshot(seed, placement.seed);
}

type ReadSnapshot = (doc: Y.Doc) => Y.Snapshot | null;

function readSnapshot(
  bytes: Uint8Array,
  read: ReadSnapshot,
): Y.Snapshot | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bytes);
    return doc.store.pendingStructs === null && doc.store.pendingDs === null
      ? read(doc)
      : null;
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

export function completeSnapshot(bytes: Uint8Array): Y.Snapshot | null {
  return readSnapshot(bytes, Y.snapshot);
}

export function completeUpdatesEqual(
  left: Uint8Array,
  right: Uint8Array,
): boolean {
  const a = completeSnapshot(left);
  const b = completeSnapshot(right);
  return a !== null && b !== null && Y.equalSnapshots(a, b);
}

/** Restrict a captured cut to changes inside the requested source interval.
 * Concurrent renderer and authority edits can give the same authored frame
 * different surrounding histories. Its structs and deletions still coincide.
 */
function cutWithinInterval(
  cut: Y.Snapshot,
  start: Y.Snapshot,
  end: Y.Snapshot,
): Y.Snapshot {
  if (snapshotContainsSnapshot(start, cut)) return start;
  if (snapshotContainsSnapshot(cut, end)) return end;
  if (
    snapshotContainsSnapshot(end, cut) &&
    snapshotContainsSnapshot(cut, start)
  )
    return cut;
  const clocks = new Map(start.sv);
  for (const [client, clock] of cut.sv) {
    const shared = Math.min(clock, end.sv.get(client) ?? 0);
    if (shared > (clocks.get(client) ?? 0)) clocks.set(client, shared);
  }
  const sharedDeletes = Y.createDeleteSet();
  for (const [client, ranges] of end.ds.clients) {
    const other = cut.ds.clients.get(client);
    if (other === undefined) continue;
    const shared = intersectRanges(ranges, other);
    if (shared.length > 0) sharedDeletes.clients.set(client, shared);
  }
  return Y.createSnapshot(Y.mergeDeleteSets([start.ds, sharedDeletes]), clocks);
}

interface ClockRange {
  readonly clock: number;
  readonly len: number;
}

function intersectRanges(
  left: readonly ClockRange[],
  right: readonly ClockRange[],
): ClockRange[] {
  const result: ClockRange[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left[i];
    const b = right[j];
    const start = Math.max(a.clock, b.clock);
    const aEnd = a.clock + a.len;
    const bEnd = b.clock + b.len;
    const end = Math.min(aEnd, bEnd);
    if (end > start) result.push({ clock: start, len: end - start });
    if (aEnd <= bEnd) i++;
    if (bEnd <= aEnd) j++;
  }
  return result;
}

function sourceAtCut(
  cut: Y.Snapshot,
  write: BodyWrite,
  start: Uint8Array,
  end: Uint8Array,
): Uint8Array | null {
  if (Y.equalSnapshots(cut, write.before)) return write.start;
  if (Y.equalSnapshots(cut, write.after)) return write.endpoint;
  const history = new Y.Doc({ gc: false });
  const projected = new Y.Doc();
  try {
    for (const bytes of [start, write.start, end, write.endpoint])
      Y.applyUpdate(history, bytes);
    Y.createDocFromSnapshot(history, cut, projected);
    // A previously garbage-collected item cannot establish this intermediate cut.
    return Y.equalSnapshots(Y.snapshot(projected), cut)
      ? Y.encodeStateAsUpdate(projected)
      : null;
  } catch {
    return null;
  } finally {
    history.destroy();
    projected.destroy();
  }
}

/** An earlier renderer-only cut may already be present on this candidate
 * while the worker's next capture still has the pre-cut surroundings. Give
 * both sides of that translation the known source operation. The recorded
 * interval and its acknowledgement still refer to the original capture. */
function earlierContext(
  source: ArtifactBodyReplaySource,
  { before, after }: { before: Y.Snapshot; after: Y.Snapshot },
  candidate: Y.Snapshot,
  prior: readonly BodyWrite[],
): BodyWrite[] {
  return prior.filter(
    (write) =>
      write.sequence < source.includedLocalSequence &&
      snapshotContainsSnapshot(before, write.before) &&
      !snapshotContainsSnapshot(before, write.after) &&
      Y.equalSnapshots(cutWithinInterval(write.after, before, after), before) &&
      snapshotContainsBodyProof(candidate, write.proof),
  );
}

function withPlacedContext(
  source: ArtifactBodyReplaySource,
  prior: readonly BodyWrite[],
): ArtifactBodyReplaySource {
  const context = prior.map((write) => write.endpoint);
  if (!context.length) return source;
  return {
    ...source,
    baseUpdate: Y.mergeUpdates([source.baseUpdate, ...context]),
    localUpdate: Y.mergeUpdates([source.localUpdate, ...context]),
  };
}

function placedBlocks(input: {
  readonly owner: BindingWork | undefined;
  readonly pending: readonly PlannedPlacement[];
  readonly sourceGuid: string;
  readonly before: Y.Snapshot;
  readonly seed: Y.Snapshot;
  readonly context: readonly BodyWrite[];
}): BodyBlockTargets {
  const { owner, pending, sourceGuid, before, seed, context } = input;
  const blocks = new Map<string, BodyBlockTarget>();
  const applies = (proof: PlacementProof) =>
    proof.sourceGuid === sourceGuid &&
    (snapshotContainsSnapshot(before, proof.after) ||
      (proof.kind === "write" && context.includes(proof))) &&
    containsPlacement(seed, proof);
  const remember = (source: string, target: BodyBlockTarget) => {
    if (target.kind === "write" || blocks.get(source)?.kind !== "write")
      blocks.set(source, target);
  };
  for (const [source, entries] of owner?.correspondence ?? [])
    for (const { target, proof } of entries)
      if (applies(proof)) remember(source, target);
  for (const { proof, blocks: translated } of pending)
    if (translated?.size && applies(proof))
      for (const [source, target] of translated) remember(source, target);
  return blocks;
}

interface PlacementTarget {
  readonly staging?: BodyCarryStaging;
  readonly attempt?: BodyCarryAttempt | undefined;
  readonly readSource: ReadSnapshot;
  readonly raw: Uint8Array | undefined;
  readonly authority: Y.Snapshot | null;
  readonly destinationGuid: string;
  readonly binding: string | undefined;
}

export interface BodyReplayBlocks {
  readonly previous: BodyBlockTargets;
  readonly translated: Map<string, BodyBlockTarget>;
}

type Translate = (
  source: ArtifactBodyReplaySource,
  doc: Y.Doc,
  blocks: BodyReplayBlocks,
) => Placement;

interface BindingWork {
  readonly writes: BodyWrite[];
  readonly correspondence: Map<string, BlockCorrespondence[]>;
  readonly covered: Map<string, number>;
}

function retainPlacement(
  binding: BindingWork,
  { proof, blocks }: PlannedPlacement,
): void {
  if (proof.kind === "write") binding.writes.push(proof);
  for (const [source, target] of blocks ?? []) {
    const previous = binding.correspondence.get(source);
    const entry = { target, proof };
    if (previous === undefined) binding.correspondence.set(source, [entry]);
    else previous.push(entry);
  }
}

/** Later cuts in one detached candidate can reuse its earlier translations.
 * Offering the batch makes its unproved writes available to other attempts.
 */
export class BodyCarryAttempt {
  private readonly pending = new Map<BindingWork, PlannedPlacement[]>();

  placements(binding: BindingWork | undefined): readonly PlannedPlacement[] {
    if (binding === undefined) return [];
    return this.pending.get(binding) ?? [];
  }

  reserve(binding: BindingWork, placement: PlannedPlacement): void {
    const earlier = this.pending.get(binding);
    if (earlier === undefined) this.pending.set(binding, [placement]);
    else earlier.push(placement);
  }

  offered(): void {
    for (const [binding, placements] of this.pending)
      for (const placement of placements) retainPlacement(binding, placement);
    this.pending.clear();
  }
}

// A fresh struct beyond both the destination and the cut's base distinguishes
// this edit from an already-placed update with the same deletion set.
function addsNewStruct(
  before: Y.Snapshot,
  after: Y.Snapshot,
  resident: Y.Snapshot,
): boolean {
  for (const [client, clock] of after.sv) {
    if (
      clock > Math.max(before.sv.get(client) ?? 0, resident.sv.get(client) ?? 0)
    )
      return true;
  }
  return false;
}

interface SequenceDestination {
  readonly authority: Y.Snapshot;
  readonly attempt: BodyCarryAttempt;
  readonly binding: string | undefined;
}

function translatedIntervals(
  sources: readonly SequentialRendererCut[],
  staging: BodyCarryStaging,
  previous: BodyWrite,
  authority: Y.Snapshot,
) {
  const resident = Y.snapshot(staging.destination);
  if (
    snapshotContainsSnapshot(authority, previous.after) ||
    !snapshotContainsBodyProof(resident, previous.proof)
  )
    return null;
  const intervals: { before: Y.Snapshot; after: Y.Snapshot }[] = [];
  let endpoint = previous.after;
  for (const source of sources) {
    const interval = staging.intervals.get(source);
    if (
      !interval?.before ||
      !interval.after ||
      !Y.equalSnapshots(endpoint, interval.before) ||
      !addsNewStruct(interval.before, interval.after, resident)
    )
      return null;
    intervals.push({ before: interval.before, after: interval.after });
    endpoint = interval.after;
  }
  return intervals;
}

/** Scratch and source history belong to one synchronous pass over one destination. */
export class BodyCarryStaging {
  private scratch: Y.Doc | null = null;
  constructor(
    readonly destination: Y.Doc,
    readonly intervals: ReadonlyMap<
      ArtifactBodyReplaySource,
      BodyCarryInterval
    >,
  ) {}

  candidate(): Y.Doc {
    if (this.scratch === null) {
      this.scratch = new Y.Doc({ guid: this.destination.guid });
      Y.applyUpdate(this.scratch, Y.encodeStateAsUpdate(this.destination));
    }
    return this.scratch;
  }

  discardCandidate(): void {
    this.scratch?.destroy();
    this.scratch = null;
  }
}

/** Owned by the body's registry custody record while its sources can be reoffered. */
export class OwedBodyWork {
  pendingApplication: Promise<void> | null = null;
  private readonly bindings = new Map<string | undefined, BindingWork>();

  private retainBinding(binding: string | undefined) {
    const retained = this.bindings.get(binding);
    if (retained !== undefined) return retained;
    const created: BindingWork = {
      writes: [],
      correspondence: new Map(),
      covered: new Map(),
    };
    this.bindings.set(binding, created);
    return created;
  }

  discard(binding: string): void {
    this.bindings.delete(binding);
  }

  hasBinding(binding: string): boolean {
    return this.bindings.has(binding);
  }

  isOutstanding(binding: string, key: string, sequence: number): boolean {
    return (this.bindings.get(binding)?.covered.get(key) ?? -1) < sequence;
  }

  settle(binding: string, key: string, sequence: number): void {
    if (this.isOutstanding(binding, key, sequence))
      this.retainBinding(binding).covered.set(key, sequence);
  }

  /** Archive credit establishes the authored basis behind an earlier content match. */
  creditArchive(
    binding: string | undefined,
    source: ArtifactBodyReplaySource | CapturedRendererBodyCut,
    authority: Y.Snapshot,
  ): void {
    const entries = this.bindings.get(binding)?.correspondence;
    if (!entries?.size) return;
    let interval:
      | { before: Y.Snapshot | null; after: Y.Snapshot | null }
      | undefined;
    const credited = ({ proof }: BlockCorrespondence) => {
      if (
        proof.kind !== "peer-match" ||
        proof.sourceGuid !== source.sourceDocGuid ||
        ("rawUpdate" in source &&
          proof.sequence !== source.includedLocalSequence) ||
        !snapshotContainsSnapshot(authority, proof.seed)
      )
        return false;
      // An aggregate can cover several earlier matches. The source interval,
      // not its final sequence, distinguishes those from independent matches.
      interval ??= {
        before: completeSnapshot(source.baseUpdate),
        after: completeSnapshot(source.localUpdate),
      };
      const { before, after } = interval;
      return (
        before !== null &&
        after !== null &&
        snapshotContainsSnapshot(proof.after, before) &&
        !Y.equalSnapshots(proof.after, before) &&
        snapshotContainsSnapshot(after, proof.after)
      );
    };
    for (const [block, matches] of entries) {
      const remaining = matches.filter((entry) => !credited(entry));
      if (remaining.length === 0) entries.delete(block);
      else if (remaining.length !== matches.length)
        entries.set(block, remaining);
    }
  }

  /** Adjacent native edits form one wire delta but retain their individual replay proofs. */
  placeNativeSequence(
    sources: readonly SequentialRendererCut[],
    staging: BodyCarryStaging,
    { authority, attempt, binding }: SequenceDestination,
  ): Uint8Array | null {
    const owner = this.bindings.get(binding);
    if (
      sources.length === 0 ||
      owner?.writes.length ||
      attempt.placements(owner).length
    )
      return null;
    const resident = Y.snapshot(staging.destination);
    if (!snapshotContainsSnapshot(resident, authority)) return null;
    const writes: BodyWrite[] = [];
    const vector = Y.encodeStateVector(authority.sv);
    for (const source of sources) {
      const interval = staging.intervals.get(source);
      if (interval === undefined) return null;
      const { before, after } = interval;
      if (
        before === null ||
        after === null ||
        !snapshotContainsSnapshot(after, before) ||
        (writes.length === 0
          ? !snapshotContainsSnapshot(authority, before)
          : !Y.equalSnapshots(writes[writes.length - 1].after, before))
      )
        return null;
      if (!addsNewStruct(before, after, resident)) return null;
      let bytes: Uint8Array | undefined;
      let proof: BodyBatchProof | undefined;
      writes.push({
        kind: "write",
        sequence: source.includedLocalSequence,
        sourceGuid: source.sourceDocGuid,
        before,
        after,
        start: source.baseUpdate,
        endpoint: source.localUpdate,
        native: true,
        destination: authority,
        get bytes() {
          return (bytes ??= Y.equalSnapshots(authority, before)
            ? source.rawUpdate
            : Y.diffUpdate(source.localUpdate, vector));
        },
        get proof() {
          return (proof ??= readBodyBatchProof(this.bytes));
        },
      });
    }
    const update = writes[writes.length - 1].bytes;
    // The last endpoint contains every intervening cut, including its delete set.
    // Apply it once. Each cut keeps the same authority-relative bytes if reoffered.
    Y.applyUpdate(staging.destination, update);
    staging.discardCandidate();
    const owned = this.retainBinding(binding);
    for (const proof of writes)
      attempt.reserve(owned, { proof, blocks: undefined });
    return update;
  }

  placeTranslatedSequence(
    artifactId: string,
    sources: readonly SequentialRendererCut[],
    staging: BodyCarryStaging,
    { authority, attempt, binding }: SequenceDestination,
  ): Uint8Array[] | null {
    const owner = this.bindings.get(binding);
    const prior = attempt.placements(owner);
    const previous = prior[0];
    if (
      !owner ||
      owner.writes.length ||
      owner.correspondence.size ||
      prior.length !== 1 ||
      !previous.blocks?.size ||
      previous.proof.kind !== "write" ||
      previous.proof.native ||
      previous.proof.sequence >= sources[0].includedLocalSequence ||
      previous.proof.sourceGuid !== sources[0].sourceDocGuid
    )
      return null;
    const intervals = translatedIntervals(
      sources,
      staging,
      previous.proof,
      authority,
    );
    if (!intervals) return null;
    const run = translatedTextRun(
      artifactId,
      staging.destination,
      previous.blocks,
      sources,
    );
    if (!run) return null;
    const updates: Uint8Array[] = [];
    const record = (bytes: Uint8Array) => {
      updates.push(bytes);
    };
    staging.discardCandidate();
    staging.destination.on("update", record);
    try {
      for (const [index, source] of sources.entries()) {
        run.text.insert(run.text.length, run.suffixes[index]);
        const bytes = updates[index];
        let coverage: BodyBatchProof | undefined;
        attempt.reserve(owner, {
          proof: {
            kind: "write",
            native: false,
            bytes,
            get proof() {
              return (coverage ??= readBodyBatchProof(bytes));
            },
            sequence: source.includedLocalSequence,
            sourceGuid: source.sourceDocGuid,
            start: source.baseUpdate,
            endpoint: source.localUpdate,
            destination: authority,
            ...intervals[index],
          },
          blocks: run.blocks,
        });
      }
    } finally {
      staging.destination.off("update", record);
    }
    return updates;
  }

  place(
    doc: Y.Doc,
    source: ArtifactBodyReplaySource,
    translate: Translate,
    target: PlacementTarget,
  ): Placement {
    if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
      return { kind: "unplaced" };
    const scratch =
      target.staging?.candidate() ??
      new Y.Doc({ guid: target.destinationGuid });
    const updates: Uint8Array[] = [];
    const record = (bytes: Uint8Array) => {
      updates.push(bytes);
    };
    const reserved: PlannedPlacement[] = [];
    try {
      if (target.staging === undefined)
        Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
      scratch.on("update", record);
      const placed = this.placeOnCandidate(scratch, source, translate, {
        target,
        reserved,
      });
      if (placed.kind === "unplaced") {
        target.staging?.discardCandidate();
        return placed;
      }
      if (updates.length > 0) Y.applyUpdate(doc, Y.mergeUpdates(updates));
      if (reserved.length > 0) {
        const binding = this.retainBinding(target.binding);
        for (const placement of reserved) {
          if (
            target.attempt === undefined ||
            (target.authority !== null &&
              containsPlacement(target.authority, placement.proof))
          )
            retainPlacement(binding, placement);
          else target.attempt.reserve(binding, placement);
        }
      }
      return placed;
    } finally {
      scratch.off("update", record);
      if (target.staging === undefined) scratch.destroy();
    }
  }

  private placeOnCandidate(
    doc: Y.Doc,
    source: ArtifactBodyReplaySource,
    translate: Translate,
    plan: { target: PlacementTarget; reserved: PlannedPlacement[] },
  ): Placement {
    const { raw, authority, binding } = plan.target;
    const seed = Y.snapshot(doc);
    const { before, after } = plan.target.staging?.intervals.get(source) ?? {
      before: readSnapshot(source.baseUpdate, plan.target.readSource),
      after: readSnapshot(source.localUpdate, plan.target.readSource),
    };
    if (
      before === null ||
      after === null ||
      !snapshotContainsSnapshot(after, before)
    )
      return { kind: "unplaced" };

    const updates: Uint8Array[] = [];
    const evidence: Uint8Array[] = [];
    const owner = this.bindings.get(binding);
    const pending = plan.target.attempt?.placements(owner) ?? [];
    const pendingWrites = new Set(
      pending.flatMap(({ proof }) => (proof.kind === "write" ? [proof] : [])),
    );
    const prior: BodyWrite[] = [];
    let nativeBasis = authority;
    // Only native writes applied from this binding can extend the lineage
    // used to classify a later cut. Coverage still requires the served seed.
    const includeNativeInterval = (from: Y.Snapshot, to: Y.Snapshot) => {
      if (
        nativeBasis === null ||
        !snapshotContainsSnapshot(nativeBasis, from) ||
        snapshotContainsSnapshot(nativeBasis, to)
      )
        return;
      const clocks = new Map(nativeBasis.sv);
      for (const [client, clock] of to.sv) {
        clocks.set(client, Math.max(clock, clocks.get(client) ?? 0));
      }
      nativeBasis = Y.createSnapshot(
        Y.mergeDeleteSets([nativeBasis.ds, to.ds]),
        clocks,
      );
    };
    const account = (bytes: Uint8Array, proof: BodyBatchProof) => {
      if (authority !== null && snapshotContainsBodyProof(authority, proof))
        evidence.push(bytes);
      else updates.push(bytes);
    };
    const reuse = (write: BodyWrite): boolean => {
      // A native offer may have omitted a prefix already present on its
      // former authority. This seed can contain the held basis but lack that
      // prefix. Send the original authored IDs that this authority lacks.
      const needsPrefix =
        write.native &&
        authority !== null &&
        !snapshotContainsSnapshot(authority, write.destination);
      const bytes = needsPrefix
        ? Y.diffUpdate(write.endpoint, Y.encodeStateVector(authority.sv))
        : write.bytes;
      const proof = needsPrefix ? readBodyBatchProof(bytes) : write.proof;
      if (!snapshotContainsBodyProof(Y.snapshot(doc), proof)) {
        Y.applyUpdate(doc, bytes);
        // This detached candidate is discarded if the write lacks a dependency.
        if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
          return false;
      }
      if (write.native) includeNativeInterval(write.before, write.after);
      account(bytes, proof);
      return true;
    };
    const writeInterval = (
      start: Uint8Array,
      from: Y.Snapshot,
      end: Uint8Array,
      to: Y.Snapshot,
    ): boolean => {
      const native =
        authority !== null &&
        nativeBasis !== null &&
        snapshotContainsSnapshot(nativeBasis, from);
      let bytes: Uint8Array | null;
      let blocks: BodyBlockTargets | undefined;
      if (native) {
        bytes =
          raw !== undefined &&
          start === source.baseUpdate &&
          end === source.localUpdate &&
          Y.equalSnapshots(authority, from)
            ? raw
            : Y.diffUpdate(end, Y.encodeStateVector(authority.sv));
        Y.applyUpdate(doc, bytes);
        if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
          return false;
      } else {
        const candidate = Y.snapshot(doc);
        const context = earlierContext(
          source,
          { before: from, after: to },
          candidate,
          prior,
        );
        const translated = new Map<string, BodyBlockTarget>();
        const result = translate(
          withPlacedContext(
            { ...source, baseUpdate: start, localUpdate: end },
            context,
          ),
          doc,
          {
            previous: placedBlocks({
              owner,
              pending: [...pending, ...plan.reserved],
              sourceGuid: source.sourceDocGuid,
              before: from,
              seed: candidate,
              context,
            }),
            translated,
          },
        );
        if (result.kind === "unplaced") return false;
        bytes = result.update;
        blocks = new Map(
          [...translated].filter(([, block]) => block.kind === "write"),
        );
        const matches = new Map(
          [...translated].filter(([, block]) => block.kind === "peer-match"),
        );
        // Later cuts must contain this exact seed to use its peer match,
        // including any preceding staged writes on which the comparison relied.
        if (matches.size > 0)
          plan.reserved.push({
            proof: {
              kind: "peer-match",
              sequence: source.includedLocalSequence,
              sourceGuid: source.sourceDocGuid,
              after: to,
              seed: candidate,
            },
            blocks: matches,
          });
      }
      if (native) includeNativeInterval(from, to);
      if (bytes !== null) {
        const coverage = readBodyBatchProof(bytes);
        plan.reserved.push({
          proof: {
            kind: "write",
            sequence: source.includedLocalSequence,
            sourceGuid: source.sourceDocGuid,
            before: from,
            after: to,
            start,
            endpoint: end,
            native,
            destination: authority ?? seed,
            bytes,
            proof: coverage,
          },
          blocks,
        });
        account(bytes, coverage);
      }
      return true;
    };
    const placeInterval = (
      start: Uint8Array,
      from: Y.Snapshot,
      end: Uint8Array,
      to: Y.Snapshot,
    ): boolean => {
      if (Y.equalSnapshots(from, to)) return true;
      for (const write of prior) {
        // Distinct displayed edits can delete the same original items.
        // Only a repeat of this authored sequence can substitute its write.
        if (
          raw !== undefined &&
          write.sequence !== source.includedLocalSequence
        )
          continue;
        const left = cutWithinInterval(write.before, from, to);
        const right = cutWithinInterval(write.after, from, to);
        if (Y.equalSnapshots(left, right)) continue;
        if (!Y.equalSnapshots(left, from)) {
          const prefix = sourceAtCut(left, write, start, end);
          if (prefix === null || !placeInterval(start, from, prefix, left))
            return false;
        }
        if (!reuse(write)) return false;
        if (Y.equalSnapshots(right, to)) return true;
        const suffixBase = sourceAtCut(right, write, start, end);
        return suffixBase !== null && placeInterval(suffixBase, right, end, to);
      }
      return writeInterval(start, from, end, to);
    };
    const canReuse = (write: BodyWrite): boolean => {
      if (write.sourceGuid !== source.sourceDocGuid) return false;
      const saved = write.native ? nativeBasis : authority;
      const available = pendingWrites.has(write) ? seed : saved;
      if (available === null) return false;
      if (write.native)
        return snapshotContainsSnapshot(available, write.before);
      return (
        snapshotContainsBodyProof(available, write.proof) ||
        snapshotContainsSnapshot(available, write.destination)
      );
    };
    const applyPredecessor = (write: BodyWrite): boolean => {
      // An attachment can change GUID while retaining the same Yjs history.
      // Only advance across GUIDs with an earlier native write actually
      // present here and in this cut's captured display.
      if (
        write.sourceGuid !== source.sourceDocGuid &&
        write.native &&
        write.sequence < source.includedLocalSequence &&
        snapshotContainsSnapshot(before, write.after) &&
        (pendingWrites.has(write) ||
          (authority !== null &&
            snapshotContainsBodyProof(authority, write.proof))) &&
        snapshotContainsBodyProof(seed, write.proof)
      )
        includeNativeInterval(write.before, write.after);
      if (!canReuse(write)) return true;
      prior.push(write);
      if (
        Y.equalSnapshots(
          cutWithinInterval(before, write.before, write.after),
          write.after,
        ) &&
        !reuse(write)
      )
        return false;
      return true;
    };
    const reuseCoveredEdit = (): boolean => {
      if (raw === undefined) return false;
      const authoredProof = readBodyBatchProof(raw);
      // A prior cut may have already removed these exact items on this
      // destination. A translation that preserved the items cannot cover them.
      if (
        prior.some(
          (write) =>
            write.sequence < source.includedLocalSequence &&
            bodyBatchContainsProof(write.proof, authoredProof) &&
            snapshotContainsBodyProof(Y.snapshot(doc), write.proof),
        )
      ) {
        account(raw, authoredProof);
        return true;
      }
      return false;
    };
    for (const write of [...(owner?.writes ?? []), ...pendingWrites]) {
      if (!applyPredecessor(write)) return { kind: "unplaced" };
    }
    if (
      !reuseCoveredEdit() &&
      !placeInterval(source.baseUpdate, before, source.localUpdate, after)
    )
      return { kind: "unplaced" };
    const combined = (bytes: Uint8Array[]) =>
      bytes.length === 1 ? bytes[0] : Y.mergeUpdates(bytes);
    return {
      kind: "placed",
      update: updates.length === 0 ? null : combined(updates),
      ...(evidence.length === 0 ? {} : { evidence: combined(evidence) }),
    };
  }
}
