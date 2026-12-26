import { equalBytes } from "@/lib/equal-bytes";
import { translatedTextRun } from "./translated-text-run";
import type {
  BodyCarryInterval,
  BodyCarryIntervals,
} from "./body-carry-source-reader";
import * as Y from "yjs";
import {
  SequentialRendererCut,
  type RendererBodyCutRef,
} from "./renderer-body-cut";
import type {
  BodyBlockTarget,
  BodyBlockTargets,
  ServedBlock,
} from "@/lib/editor/place-uncovered-body-changes";
import type { ServedBody } from "./served-body";
import type {
  ArrivedEdits,
  SessionRecords,
  UnansweredDeletes,
} from "../session-records";
import {
  OwnBodyEdits,
  type OwnEditId,
  type OwnEditPlacement,
  type PlacedSessions,
} from "./own-body-edits";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  bodyBatchContainsProof,
  intersectRanges,
  readBodyBatchProof,
  snapshotContainsBodyProof,
  snapshotContainsSnapshot,
  snapshotHoldsHistory,
  snapshotExtendsNatively,
  type BodyBatchProof,
} from "../body-update-coverage";

type Translation =
  | { readonly kind: "unplaced" }
  | { readonly kind: "placed"; readonly update: Uint8Array | null };

/** `wrote`: the placement accounted bytes the authority lacks. `covered`: it
 * accounted only bytes the authority holds. The bytes are in the pass output. */
type Placement =
  | { readonly kind: "unplaced" }
  | {
      readonly kind: "placed";
      readonly wrote: boolean;
      readonly covered: boolean;
    };

function diffProof(after: Y.Snapshot, base: Y.Snapshot): BodyBatchProof {
  const structs = new Map<number, { clock: number; end: number }[]>();
  for (const [client, clock] of after.sv) {
    const from = base.sv.get(client) ?? 0;
    if (clock > from) structs.set(client, [{ clock: from, end: clock }]);
  }
  return { structs, deletes: after.ds };
}

/**
 * A native write against one authority: a complete endpoint's difference from
 * it, every struct past its clocks and the endpoint's whole delete set, read
 * from the two snapshots and encoded only if sent; or, for the first edit on
 * the authority itself, the edit's own update.
 */
class AuthorityDiff {
  private encoded: Uint8Array | undefined;
  private proved: BodyBatchProof | undefined;

  constructor(
    readonly endpoint: Uint8Array,
    readonly base: Y.Snapshot,
    readonly after: Y.Snapshot,
    private readonly raw: Uint8Array | undefined,
  ) {
    if (raw === undefined) return;
    this.encoded = raw;
    this.proved = readBodyBatchProof(raw);
  }

  get bytes(): Uint8Array {
    return (this.encoded ??= Y.diffUpdate(
      this.endpoint,
      Y.encodeStateVector(this.base.sv),
    ));
  }

  get proof(): BodyBatchProof {
    return (this.proved ??= diffProof(this.after, this.base));
  }

  /** The same bytes on `doc` without re-sending structs it already holds. */
  applyTo(doc: Y.Doc): void {
    if (this.raw !== undefined) {
      Y.applyUpdate(doc, this.raw);
      return;
    }
    const clocks = new Map(this.base.sv);
    for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVector(doc)))
      if (clock > (clocks.get(client) ?? 0)) clocks.set(client, clock);
    Y.applyUpdate(
      doc,
      Y.diffUpdate(this.endpoint, Y.encodeStateVector(clocks)),
    );
  }

  /** A later difference of a history containing this one holds all of it. */
  coveredBy(later: AuthorityDiff): boolean {
    return (
      later.raw === undefined &&
      later.base === this.base &&
      snapshotContainsSnapshot(later.after, this.after)
    );
  }
}

type Chunk = Uint8Array | AuthorityDiff;

interface AccountedChunks {
  readonly updates: readonly Chunk[];
  readonly evidence: readonly Chunk[];
}

function chunkBytes(chunk: Chunk): Uint8Array {
  return chunk instanceof AuthorityDiff ? chunk.bytes : chunk;
}

/** One consumer's bytes from a pass, each delivered once and merged once. */
export class PassOutput {
  readonly receipts = new PlacementReceipts();
  private readonly delivered = new Set<Chunk>();
  private readonly cursors = new WeakMap<readonly Chunk[], number>();
  private readonly chunks: Chunk[] = [];
  private readonly latest = new Map<Y.Snapshot, AuthorityDiff>();
  private readonly covered = new Set<AuthorityDiff>();

  /**
   * A placement's update is every settled write's bytes and its own; it is
   * evidence only when there are none of those. Each chunk is delivered once.
   */
  receive(settled: AccountedChunks, own: AccountedChunks) {
    const wrote = settled.updates.length > 0 || own.updates.length > 0;
    const covered =
      !wrote && (settled.evidence.length > 0 || own.evidence.length > 0);
    if (wrote) this.deliver(settled.updates, own.updates);
    else if (covered) this.deliver(settled.evidence, own.evidence);
    return { wrote, covered };
  }

  /** `settled` only grows, so its delivered head is skipped by position. */
  private deliver(settled: readonly Chunk[], own: readonly Chunk[]): void {
    let cursor = this.cursors.get(settled) ?? 0;
    for (; cursor < settled.length; cursor++) this.add(settled[cursor]);
    this.cursors.set(settled, cursor);
    for (const chunk of own) this.add(chunk);
  }

  get size(): number {
    return this.chunks.length;
  }

  /**
   * The bytes one by one, with `extra` after them. An authority difference
   * contained in a later one adds nothing to it.
   */
  parts(extra: readonly Uint8Array[]): Uint8Array[] {
    const kept = this.chunks.flatMap((chunk) =>
      chunk instanceof AuthorityDiff && this.covered.has(chunk)
        ? []
        : [chunkBytes(chunk)],
    );
    kept.push(...extra);
    return kept;
  }

  merged(extra: readonly Uint8Array[]): Uint8Array {
    const kept = this.parts(extra);
    return kept.length === 1 ? kept[0] : Y.mergeUpdates(kept);
  }

  /**
   * The last of `parts` that holds any of the first `received` chunks, or -1
   * for none. A difference left out of the parts is held by another one,
   * wherever that stands, so every chunk is counted then.
   */
  lastPart(received: number): number {
    const left = (chunk: Chunk) =>
      chunk instanceof AuthorityDiff && this.covered.has(chunk);
    const head = this.chunks.slice(0, received);
    return head.some(left)
      ? this.chunks.filter((chunk) => !left(chunk)).length - 1
      : head.length - 1;
  }

  private add(chunk: Chunk): void {
    if (this.delivered.has(chunk)) return;
    this.delivered.add(chunk);
    this.chunks.push(chunk);
    if (!(chunk instanceof AuthorityDiff)) return;
    const latest = this.latest.get(chunk.base);
    if (latest !== undefined && chunk.coveredBy(latest)) {
      this.covered.add(chunk);
      return;
    }
    if (latest !== undefined && !latest.coveredBy(chunk)) return;
    if (latest !== undefined) this.covered.add(latest);
    this.latest.set(chunk.base, chunk);
  }
}

/** One document an edit was placed in. */
export interface EditPlacement {
  readonly docGuid: string;
  /**
   * The bytes it was placed as, or that it went there as it was typed.
   * `announced`: it was about to go there, and nothing says whether it did.
   */
  readonly as: "announced" | "typed" | Uint8Array;
}

/**
 * Where one held edit was placed, as the device keeps it across a restart. A
 * place says nothing by itself: only the server's record of it shows that the
 * edit arrived.
 */
export interface PlacedEditNotes {
  /** The places an earlier run of the app noted. */
  readonly earlier: readonly EditPlacement[];
  /** The journal must still own this exact edit when the worker gets the write. */
  readonly check?: (placement: EditPlacement) => PlacementReceipt;
  /** Starts to note a place. */
  readonly add: (placement: EditPlacement) => void;
  /**
   * The device does not have the newest note yet: after a restart the edit
   * would seem never to have been placed there.
   */
  readonly areLost: () => boolean;
}

interface PlacementReceipt {
  readonly written: Promise<void>;
  readonly current: () => boolean;
}

/** A pass can depend on more than one journal transaction. */
export class PlacementReceipts {
  private readonly entries: PlacementReceipt[] = [];

  include(other: PlacementReceipts): void {
    this.entries.push(...other.entries);
  }
  add(receipt: PlacementReceipt | undefined): void {
    if (receipt !== undefined) this.entries.push(receipt);
  }

  pending(): Promise<void[]> | null {
    return this.entries.length === 0
      ? null
      : Promise.all(this.entries.map((entry) => entry.written));
  }

  current(): boolean {
    return this.entries.every((entry) => entry.current());
  }
}

interface FollowedEdit {
  readonly cut: RendererBodyCutRef;
  readonly notes: PlacedEditNotes;
}

interface BodyWrite {
  readonly native: boolean;
  readonly kind: "write";
  readonly sequence: number;
  readonly sourceGuid: string;
  /** The document this write was made in. */
  readonly placedIn: string;
  /** It holds all of one edit, not a part of it. */
  readonly whole: boolean;
  readonly before: Y.Snapshot;
  readonly after: Y.Snapshot;
  readonly start: Uint8Array;
  readonly endpoint: Uint8Array;
  readonly destination: Y.Snapshot;
  readonly bytes: Uint8Array;
  readonly proof: BodyBatchProof;
  readonly diff?: AuthorityDiff;
}

function bodyWrite(
  fields: Omit<BodyWrite, "bytes" | "proof" | "diff">,
  written: Chunk,
): BodyWrite {
  if (!(written instanceof AuthorityDiff))
    return { ...fields, bytes: written, proof: readBodyBatchProof(written) };
  return {
    ...fields,
    diff: written,
    proof: written.proof,
    get bytes() {
      return written.bytes;
    },
  };
}

type PredecessorOutcome = "settled" | "open" | "unreusable" | "failed";

interface AccountedChunk {
  readonly chunk: Chunk;
  readonly covered: boolean;
}

interface BodyPeerMatch {
  readonly sequence: number;
  readonly kind: "peer-match";
  readonly sourceGuid: string;
  readonly placedIn: string;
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
    const known = blocks.get(source);
    if (known?.kind === "write" && target.kind !== "write") return;
    blocks.set(
      source,
      known?.id === target.id ? { ...known, ...target } : target,
    );
  };
  for (const [source, entries] of owner?.correspondence ?? [])
    for (const { target, proof } of entries)
      if (applies(proof)) remember(source, target);
  for (const { proof, blocks: translated } of pending)
    if (translated?.size && applies(proof))
      for (const [source, target] of translated) remember(source, target);
  return blocks;
}

/** What a translation reads of the body its staging pass places onto. */
function servedBlocks(
  body: ServedBody | undefined,
): Pick<BodyReplayBlocks, "served" | "client"> {
  return {
    served: body && ((seed) => body.serves(seed)),
    client: body?.client,
  };
}

interface PlacementTarget {
  readonly staging: BodyCarryStaging;
  readonly output: PassOutput;
  readonly attempt?: BodyCarryAttempt | undefined;
  readonly served?: ServedBody | undefined;
  /** Undefined where the server said which edits of the source arrived. */
  readonly unanswered?: UnansweredDeletes | undefined;
  readonly readSource: ReadSnapshot;
  readonly raw: Uint8Array | undefined;
  readonly authority: Y.Snapshot | null;
  readonly binding: string | undefined;
}

export interface BodyReplayBlocks {
  readonly keepAuthoredRanges?: boolean;
  readonly protectRetype?: boolean;
  readonly previous: BodyBlockTargets;
  readonly translated: Map<string, BodyBlockTarget>;
  readonly served: ServedBlock | undefined;
  readonly client: number | undefined;
  /** Undefined where the server said which of the writer's edits arrived. */
  readonly unanswered: UnansweredDeletes | undefined;
}

type Translate = (
  source: ArtifactBodyReplaySource,
  doc: Y.Doc,
  blocks: BodyReplayBlocks,
) => Translation;

interface BindingWork {
  readonly binding: string | undefined;
  readonly own: OwnBodyEdits;
  /** The kept edits, by their sequence. */
  readonly followed: Map<number, FollowedEdit>;
  readonly writes: BodyWrite[];
  readonly correspondence: Map<string, BlockCorrespondence[]>;
  readonly covered: Map<string, number>;
}

function ownPlacement(
  { binding }: BindingWork,
  proof: PlacementProof,
): readonly [OwnEditId, OwnEditPlacement] {
  const { placedIn, sequence, sourceGuid } = proof;
  const id = { binding, docGuid: sourceGuid, sequence };
  if (proof.kind === "peer-match")
    return [id, { kind: "recognised", placedIn }];
  return proof.native
    ? [id, { kind: "native", placedIn }]
    : [id, { kind: "translated", placedIn, update: proof.bytes }];
}

/** A translation may need a note even in the original document. */
function notePlacement(
  { followed }: BindingWork,
  write: BodyWrite,
  receipts: PlacementReceipts,
): void {
  const { sequence, sourceGuid, placedIn, native, whole } = write;
  if (
    !whole ||
    !namesContent(write.proof) ||
    (placedIn === sourceGuid && native)
  )
    return;
  const edit = followed.get(sequence);
  if (edit?.cut.readHeld?.()?.docGuid !== sourceGuid) return;
  const placement: EditPlacement = {
    docGuid: placedIn,
    as: native ? "typed" : write.bytes,
  };
  edit.notes.add(placement);
  receipts.add(edit.notes.check?.(placement));
}

function retainPlacement(
  binding: BindingWork,
  { proof, blocks }: PlannedPlacement,
  receipts: PlacementReceipts | undefined,
): void {
  if (proof.kind === "write") {
    if (receipts) notePlacement(binding, proof, receipts);
    binding.writes.push(proof);
  }
  binding.own.place(...ownPlacement(binding, proof));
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

  /** Record the actual translations before admitting the carry. */
  note(): PlacementReceipts {
    const receipts = new PlacementReceipts();
    for (const [binding, placements] of this.pending)
      for (const { proof } of placements)
        if (proof.kind === "write") notePlacement(binding, proof, receipts);
    return receipts;
  }

  /** What this attempt placed and has not offered. */
  reserved(): (readonly [OwnEditId, OwnEditPlacement])[] {
    return [...this.pending].flatMap(([binding, placements]) =>
      placements.map(({ proof }) => ownPlacement(binding, proof)),
    );
  }

  offered(): void {
    for (const [binding, placements] of this.pending)
      for (const placement of placements)
        retainPlacement(binding, placement, undefined);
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

/** A native cut that continues the previous one, or the authority itself. */
function continuedInterval(
  interval: BodyCarryInterval | undefined,
  previous: Y.Snapshot | null,
  { authority, resident }: { authority: Y.Snapshot; resident: Y.Snapshot },
): { before: Y.Snapshot; after: Y.Snapshot } | null {
  const before = interval?.before ?? null;
  const after = interval?.after ?? null;
  if (
    before === null ||
    after === null ||
    !snapshotContainsSnapshot(after, before) ||
    (previous === null
      ? !snapshotExtendsNatively(authority, before, after)
      : !Y.equalSnapshots(previous, before)) ||
    !addsNewStruct(before, after, resident)
  )
    return null;
  return { before, after };
}

/**
 * Where a native run on `destination` starts: at the authority when the
 * binding holds no write yet, or, for a continued run, after the native write
 * on this authority that the attempt reserved last. Null when it can start at
 * neither.
 */
function nativeRunStart(
  owner: BindingWork | undefined,
  attempt: BodyCarryAttempt,
  destination: Y.Doc,
  { authority, continues }: { authority: Y.Snapshot; continues: boolean },
): { previous: BodyWrite | null; resident: Y.Snapshot } | null {
  const reserved = attempt.placements(owner);
  const last = reserved.at(-1)?.proof;
  const previous =
    continues &&
    last?.kind === "write" &&
    last.native &&
    last.destination === authority &&
    last.diff !== undefined
      ? last
      : null;
  if (owner?.writes.length || (continues ? !previous : reserved.length))
    return null;
  const resident = Y.snapshot(destination);
  if (
    !snapshotContainsSnapshot(resident, authority) ||
    (previous !== null && !snapshotContainsSnapshot(resident, previous.after))
  )
    return null;
  return { previous, resident };
}

/**
 * The translated write that set the run's destination paragraph, and the
 * write the run continues from. Held words the seed already holds leave
 * content matches before the first write, so only writes count; a continued
 * run extends from its last write.
 */
function translatedRunAnchor(
  owner: BindingWork,
  attempt: BodyCarryAttempt,
  next: SequentialRendererCut,
  continues: boolean,
): { first: { blocks: BodyBlockTargets }; previous: BodyWrite } | null {
  const writes = attempt
    .placements(owner)
    .filter(({ proof }) => proof.kind === "write");
  const first = writes.at(0);
  const previous = writes.at(-1)?.proof;
  if (
    owner.writes.length ||
    [...owner.correspondence.values()].some((entries) =>
      entries.some(({ proof }) => proof.kind === "write"),
    ) ||
    (!continues && writes.length !== 1) ||
    first?.proof.kind !== "write" ||
    first.proof.native ||
    !first.blocks?.size ||
    previous?.kind !== "write" ||
    previous.native ||
    previous.sequence >= next.includedLocalSequence ||
    previous.sourceGuid !== next.sourceDocGuid
  )
    return null;
  return { first: { blocks: first.blocks }, previous };
}

interface SequenceDestination {
  readonly authority: Y.Snapshot;
  readonly attempt: BodyCarryAttempt;
  readonly binding: string | undefined;
  /** The run extends the run of its kind the attempt already holds. */
  readonly continues: boolean;
  /** The pass's one Yjs client, which a translated run writes under. */
  readonly client: number;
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
  // The run takes the leading cuts that each continue the last one.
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
      break;
    intervals.push({ before: interval.before, after: interval.after });
    endpoint = interval.after;
  }
  return intervals.length === 0 ? null : intervals;
}

/** One edit's predecessor walk: whose writes, against what, from which basis. */
interface PredecessorWalk {
  readonly owner: BindingWork | undefined;
  readonly attempt: BodyCarryAttempt | undefined;
  readonly authority: Y.Snapshot | null;
  readonly source: ArtifactBodyReplaySource;
  readonly before: Y.Snapshot;
}

/**
 * The predecessor outcomes of one binding that no later edit of the pass can
 * change. A settled write was reusable, and the edit's basis contains its
 * endpoint. A later edit whose basis contains this one's sees the same, and
 * its predecessor loop continues after the settled writes. Settled writes are
 * never substituted by `placeInterval` nor offered as earlier context, so only
 * the writes after them are walked for those.
 */
class SettledPredecessors {
  owned = 0;
  reserved = 0;
  ownedAtReserved = 0;
  readonly prior: BodyWrite[] = [];
  readonly updates: Chunk[] = [];
  readonly evidence: Chunk[] = [];
  nativeBasis: Y.Snapshot | null;
  private basis: Y.Snapshot | null = null;
  private sequence = -Infinity;
  readonly reservedWrites: BodyWrite[] = [];
  readonly reservedSet = new Set<BodyWrite>();
  private reservedFrom: readonly PlannedPlacement[] | null = null;
  private reservedSeen = 0;
  private readonly prefixes = new Map<BodyWrite, AuthorityDiff>();
  private readonly links = new Map<number, boolean>();
  private readonly jumps = new Map<number, number>();

  constructor(
    readonly owner: BindingWork | undefined,
    readonly attempt: BodyCarryAttempt | undefined,
    readonly authority: Y.Snapshot | null,
    readonly sourceGuid: string,
  ) {
    this.nativeBasis = authority;
  }

  /** Whether an edit with this basis can continue after the settled writes. */
  continues({
    owner,
    attempt,
    authority,
    source,
    before,
  }: PredecessorWalk): boolean {
    if (
      owner !== this.owner ||
      attempt !== this.attempt ||
      authority !== this.authority ||
      source.sourceDocGuid !== this.sourceGuid ||
      source.includedLocalSequence < this.sequence ||
      (this.basis !== null && !snapshotContainsSnapshot(before, this.basis))
    )
      return false;
    const writes = owner?.writes.length ?? 0;
    if (writes < this.owned) return false;
    if (this.reserved > 0 && writes !== this.ownedAtReserved) return false;
    return this.readReserved(attempt?.placements(owner) ?? []);
  }

  /** Attempt placements only grow until the attempt is offered. */
  private readReserved(placements: readonly PlannedPlacement[]): boolean {
    if (this.reservedFrom !== placements && this.reservedSeen > 0) return false;
    if (placements.length < this.reservedSeen) return false;
    if (placements.length > 0) this.reservedFrom = placements;
    for (; this.reservedSeen < placements.length; this.reservedSeen++) {
      const { proof } = placements[this.reservedSeen];
      if (proof.kind !== "write" || this.reservedSet.has(proof)) continue;
      this.reservedSet.add(proof);
      this.reservedWrites.push(proof);
    }
    return true;
  }

  /** The authority lacks the authority this native write was diffed against. */
  prefixFor(write: BodyWrite, authority: Y.Snapshot): AuthorityDiff {
    let prefix = this.prefixes.get(write);
    if (prefix === undefined) {
      prefix = new AuthorityDiff(
        write.endpoint,
        authority,
        write.after,
        undefined,
      );
      this.prefixes.set(write, prefix);
    }
    return prefix;
  }

  draft(): SettledDraft {
    return new SettledDraft(this);
  }

  /** Called only after the edit was placed: an unplaced edit settles nothing. */
  commit(draft: SettledDraft, basis: Y.Snapshot, sequence: number): void {
    this.owned = draft.owned;
    this.reserved = draft.reserved;
    this.ownedAtReserved = draft.ownedAtReserved;
    this.prior.push(...draft.prior);
    this.updates.push(...draft.updates);
    this.evidence.push(...draft.evidence);
    this.nativeBasis = draft.nativeBasis;
    this.basis = basis;
    this.sequence = sequence;
  }

  /**
   * The last retained write of a run starting at `start`. In a run each write
   * is native, of one history, and its basis contains the previous write's
   * basis. A run member that a basis cannot reuse leaves the basis unchanged,
   * so none of the later members can be reused either.
   */
  runEnd(writes: readonly BodyWrite[], start: number): number {
    const visited: number[] = [];
    let end = start;
    for (;;) {
      const jump = this.jumps.get(end);
      if (jump !== undefined && jump !== end) {
        visited.push(end);
        end = jump;
      } else if (end + 1 < writes.length && this.linked(writes, end)) {
        visited.push(end);
        end += 1;
      } else break;
    }
    for (const index of visited) this.jumps.set(index, end);
    this.jumps.set(end, end);
    return end;
  }

  private linked(writes: readonly BodyWrite[], index: number): boolean {
    const known = this.links.get(index);
    if (known !== undefined) return known;
    const [left, right] = [writes[index], writes[index + 1]];
    const linked =
      left.native &&
      right.native &&
      left.sourceGuid === right.sourceGuid &&
      snapshotContainsSnapshot(right.before, left.before);
    this.links.set(index, linked);
    return linked;
  }
}

/** What one edit's walk adds to the settled writes, kept until it is placed. */
class SettledDraft {
  extending = true;
  owned: number;
  reserved: number;
  ownedAtReserved: number;
  readonly prior: BodyWrite[] = [];
  readonly updates: Chunk[] = [];
  readonly evidence: Chunk[] = [];
  nativeBasis: Y.Snapshot | null;

  constructor(settled: SettledPredecessors) {
    this.owned = settled.owned;
    this.reserved = settled.reserved;
    this.ownedAtReserved = settled.ownedAtReserved;
    this.nativeBasis = settled.nativeBasis;
  }

  take(accounted: AccountedChunk | null, nativeBasis: Y.Snapshot | null) {
    if (accounted !== null)
      (accounted.covered ? this.evidence : this.updates).push(accounted.chunk);
    this.nativeBasis = nativeBasis;
  }

  reachReserved(reserved: number, owned: number): void {
    this.reserved = reserved;
    this.ownedAtReserved = owned;
  }
}

/** Scratch and source history belong to one synchronous pass over one destination. */
export class BodyCarryStaging {
  private scratch: Y.Doc | null = null;
  private readonly settled = new Map<string | undefined, SettledPredecessors>();

  /** `freshAuthorPerPlacement` keeps each placement's own changes under a new client. */
  constructor(
    readonly destination: Y.Doc,
    readonly intervals: BodyCarryIntervals,
    readonly candidateGuid: string,
    readonly freshAuthorPerPlacement: boolean,
  ) {}

  candidate(): Y.Doc {
    if (this.scratch === null) {
      this.scratch = new Y.Doc({ guid: this.candidateGuid });
      Y.applyUpdate(this.scratch, Y.encodeStateAsUpdate(this.destination));
    } else if (this.freshAuthorPerPlacement) {
      this.scratch.clientID = crypto.getRandomValues(new Uint32Array(1))[0];
    }
    return this.scratch;
  }

  discardCandidate(): void {
    this.scratch?.destroy();
    this.scratch = null;
  }

  settledFor(binding: string | undefined, walk: PredecessorWalk) {
    const known = this.settled.get(binding);
    if (known?.continues(walk)) return known;
    const fresh = new SettledPredecessors(
      walk.owner,
      walk.attempt,
      walk.authority,
      walk.source.sourceDocGuid,
    );
    fresh.continues(walk);
    this.settled.set(binding, fresh);
    return fresh;
  }
}

/** The bytes of one edit: as it was captured, or what `source` adds. */
export function authoredUpdate(
  { baseUpdate, localUpdate }: ArtifactBodyReplaySource,
  raw: Uint8Array | undefined,
): Uint8Array {
  return (
    raw ?? Y.diffUpdate(localUpdate, Y.encodeStateVectorFromUpdate(baseUpdate))
  );
}

function incomplete(doc: Y.Doc): boolean {
  return doc.store.pendingStructs !== null || doc.store.pendingDs !== null;
}

// Another attempt can announce a move before it sends anything. That
// announcement does not change the exact bytes of the previous attempt.
function firstTranslation(
  places: readonly EditPlacement[],
): Uint8Array | "uncertain" | null {
  const writes = places.filter((place) => place.as !== "announced");
  const first = writes[0]?.as;
  if (first === "typed" && writes.every((place) => place.as === "typed"))
    return null;
  if (
    first instanceof Uint8Array &&
    writes.every(({ as }) => as instanceof Uint8Array && equalBytes(as, first))
  )
    return first;
  return "uncertain";
}

// Test the dependencies against the complete candidate, including the
// recorded writes of earlier cuts. Pending Yjs updates cannot be rolled back.
function usableTranslation(
  doc: Y.Doc,
  original: Uint8Array | "uncertain" | null,
): Uint8Array | null {
  if (!(original instanceof Uint8Array)) return null;
  const probe = new Y.Doc();
  try {
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(probe, original);
    return incomplete(probe) ? null : original;
  } finally {
    probe.destroy();
  }
}

function unsafeToTranslate(
  original: Uint8Array | "uncertain" | null,
  raw: Uint8Array | undefined,
): boolean {
  return (
    original !== null &&
    raw !== undefined &&
    Y.decodeUpdate(raw).ds.clients.size > 0
  );
}

/** A write that added nothing is in every record, whatever that one holds. */
function namesContent({ structs, deletes }: BodyBatchProof): boolean {
  return structs.size > 0 || deletes.clients.size > 0;
}

/** An edit to place once more, from before its refused placing. */
export interface RefusedEdit {
  readonly binding: string | undefined;
  readonly source: ArtifactBodyReplaySource;
  readonly raw: Uint8Array | undefined;
}

/** Whether an edit is shown to have arrived at one of `places`. */
function arrivedAt(
  places: readonly EditPlacement[],
  typed: Uint8Array,
  arrived: ArrivedEdits,
): boolean {
  return places.some((place) => {
    if (!arrived.knows(place.docGuid)) return false;
    const update = placedBytes(place, typed);
    const proof = readBodyBatchProof(update);
    return (
      namesContent(proof) && arrived.has(place.docGuid, proof, () => update)
    );
  });
}

function asOwnPlacement(place: EditPlacement): OwnEditPlacement {
  if (place.as === "typed")
    return { kind: "native", placedIn: place.docGuid, earlier: true };
  if (place.as === "announced")
    return { kind: "announced", placedIn: place.docGuid, earlier: true };
  return {
    kind: "translated",
    placedIn: place.docGuid,
    update: place.as,
    earlier: true,
  };
}

function arrivedInWrites(
  work: BindingWork | undefined,
  source: ArtifactBodyReplaySource,
  arrived: ArrivedEdits,
): boolean {
  const { baseUpdate, localUpdate, sourceDocGuid } = source;
  const placed = (work?.writes ?? []).filter(
    (write) =>
      write.sequence === source.includedLocalSequence &&
      write.sourceGuid === sourceDocGuid &&
      namesContent(write.proof) &&
      arrived.has(write.placedIn, write.proof, () => write.bytes),
  );
  if (placed.length === 0) return false;
  const before = completeSnapshot(baseUpdate);
  const after = completeSnapshot(localUpdate);
  return (
    before !== null &&
    after !== null &&
    placed.some(
      (write) =>
        Y.equalSnapshots(write.before, before) &&
        Y.equalSnapshots(write.after, after),
    )
  );
}

function placedBytes({ as }: EditPlacement, typed: Uint8Array): Uint8Array {
  return as instanceof Uint8Array ? as : typed;
}

/** Whether the server would show it if an edit had arrived at `places`. */
function showsArrivals(
  places: readonly EditPlacement[],
  arrived: ArrivedEdits,
): boolean {
  return places.every(
    ({ docGuid, as }) => as !== "announced" && arrived.showsAll(docGuid),
  );
}

/** Owned by the body's registry custody record while its sources can be reoffered. */
export class OwedBodyWork {
  pendingApplication: Promise<void> | null = null;
  private readonly bindings = new Map<string | undefined, BindingWork>();
  /** Writes the server refused. Only a document that holds one can reuse it. */
  private readonly refused = new WeakSet<BodyWrite>();
  private readonly refusedDocuments = new Set<string>();
  private own = new OwnBodyEdits();

  /** Work on this window's edits of an artifact, which outlive the work. */
  static on(own: OwnBodyEdits): OwedBodyWork {
    const work = new OwedBodyWork();
    work.own = own;
    return work;
  }

  mayBridge(docGuid: string, required: Y.Snapshot["ds"]): boolean {
    return this.own.mayBridge(docGuid, required);
  }

  /** Records an edit as the writer typed it, for {@link readPlaced}. */
  noteTyped(
    binding: string | undefined,
    source: ArtifactBodyReplaySource,
    update: Uint8Array,
  ): void {
    const { sourceDocGuid, includedLocalSequence, restored } = source;
    this.own.typed(
      { binding, docGuid: sourceDocGuid, sequence: includedLocalSequence },
      update,
      restored,
    );
  }

  /**
   * Notes position-retired edits whose typed letters were also deleted by
   * position-retired edits of the same document, for {@link readPlaced}.
   */
  noteGone(docGuid: string, updates: readonly Uint8Array[]): void {
    this.own.noteGone(docGuid, updates);
  }

  /**
   * The edits whose placing in `docGuid` the server refused and that were not
   * placed there again, in the order they were placed.
   */
  refusedEdits(docGuid: string): RefusedEdit[] {
    return [...this.bindings].flatMap(([binding, { writes }]) => {
      const placed = new Map<string, BodyWrite[]>();
      for (const write of writes) {
        if (write.placedIn !== docGuid) continue;
        const key = JSON.stringify([write.sourceGuid, write.sequence]);
        placed.set(key, [...(placed.get(key) ?? []), write]);
      }
      return [...placed.values()].flatMap((edit) => {
        if (!edit.every((write) => this.refused.has(write))) return [];
        const { sourceGuid, sequence, start } = edit[0];
        const { endpoint } = edit[edit.length - 1];
        const own = this.own.read({ binding, docGuid: sourceGuid, sequence });
        const source: ArtifactBodyReplaySource = {
          sourceDocGuid: sourceGuid,
          includedLocalSequence: sequence,
          baseUpdate: start,
          localUpdate: endpoint,
          restored: own?.restored,
        };
        return [{ binding, source, raw: own?.typed ?? undefined }];
      });
    });
  }

  /** What this window can state of its earlier documents, placed on `doc`. */
  readPlaced(
    doc: Y.Doc,
    docGuid: string,
    {
      records,
      attempt,
      holds,
    }: {
      records: SessionRecords;
      attempt: BodyCarryAttempt | undefined;
      /** The target's copy to state for, where that is not all of `doc`. */
      holds?: Y.Snapshot;
    },
  ): PlacedSessions {
    return this.own.readPlaced(
      { docGuid, holds: holds ?? Y.snapshot(doc), records },
      attempt?.reserved() ?? [],
    );
  }

  /** The server refused a placing in `docGuid`, whose copy now is `holds`. */
  refusePlaced(docGuid: string, holds: Y.Snapshot | null): void {
    this.own.refuse(docGuid);
    this.refusedDocuments.add(docGuid);
    for (const { writes } of this.bindings.values())
      for (const write of writes)
        if (
          write.placedIn === docGuid &&
          (holds === null || !snapshotContainsBodyProof(holds, write.proof))
        )
          this.refused.add(write);
  }

  private retainBinding(binding: string | undefined) {
    const retained = this.bindings.get(binding);
    if (retained !== undefined) return retained;
    const created: BindingWork = {
      binding,
      own: this.own,
      followed: new Map(),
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

  /** A run of restored edits must keep each edit’s recorded identity. */
  wasPlaced(binding: string | undefined, sequence: number): boolean {
    const edit = this.bindings.get(binding)?.followed.get(sequence);
    return edit !== undefined && edit.notes.earlier.length > 0;
  }

  /** From now on the device keeps where `cut` is placed. */
  follow(cut: RendererBodyCutRef, notes: PlacedEditNotes): void {
    this.retainBinding(cut.binding).followed.set(cut.sequence, { cut, notes });
    const held = cut.readHeld?.();
    if (held && notes.earlier.length > 0) {
      this.own.noteEarlier(
        { binding: cut.binding, docGuid: held.docGuid, sequence: cut.sequence },
        held.update,
        held.basis.restored,
        notes.earlier.map(asOwnPlacement),
      );
    }
  }

  /** What an earlier run of the app noted of the edits still owed. */
  private *notedEarlier() {
    for (const { followed } of this.bindings.values())
      for (const { cut, notes } of followed.values()) {
        if (notes.earlier.length === 0) continue;
        const held = cut.readHeld?.();
        if (held) yield { held, places: notes.earlier };
      }
  }

  /**
   * The documents this window's edits were typed or placed in, the oldest
   * first.
   */
  placedDocuments(): Set<string> {
    const documents = new Set<string>();
    for (const { places } of this.notedEarlier())
      for (const { docGuid } of places) documents.add(docGuid);
    for (const docGuid of this.own.documents()) documents.add(docGuid);
    for (const { writes } of this.bindings.values())
      for (const { placedIn } of writes) documents.add(placedIn);
    return documents;
  }

  /**
   * Tells `arrived` what this work deleted where it was placed before, and
   * then which edits of an earlier run arrived there, or may have. An edit
   * the next run could place once more is placed without its deletions.
   */
  holdPlaced(arrived: ArrivedEdits): void {
    for (const { writes } of this.bindings.values())
      for (const { placedIn, proof } of writes)
        arrived.holdPlacing(placedIn, () => proof);
    const noted = [...this.notedEarlier()];
    for (const { held, places } of noted)
      for (const place of places)
        arrived.holdPlacing(place.docGuid, () =>
          readBodyBatchProof(placedBytes(place, held.update)),
        );
    this.own.holdPlacedHolds(arrived);
    for (const { held, places } of noted)
      if (
        arrivedAt(
          [{ docGuid: held.docGuid, as: "typed" }, ...places],
          held.update,
          arrived,
        )
      )
        arrived.settle(held.docGuid, readBodyBatchProof(held.update));
      else if (!showsArrivals(places, arrived)) arrived.doubt(held.docGuid);
    this.own.settleEarlier(arrived);
    for (const { followed } of this.bindings.values())
      for (const { cut, notes } of followed.values()) {
        const held = notes.areLost() ? cut.readHeld?.() : null;
        if (held) arrived.doubt(held.docGuid);
      }
  }

  /**
   * Whether an edit has arrived: as it was typed, or all of it as it was
   * placed in a later document.
   */
  hasArrived(
    binding: string | undefined,
    source: ArtifactBodyReplaySource,
    bytes: {
      readonly raw: Uint8Array | undefined;
      readonly typed: Uint8Array | undefined;
    },
    arrived: ArrivedEdits,
  ): boolean {
    const { raw, typed } = bytes;
    const { sourceDocGuid } = source;
    if (arrived.knows(sourceDocGuid)) {
      const authored = authoredUpdate(source, raw);
      if (
        arrived.has(sourceDocGuid, readBodyBatchProof(authored), () => authored)
      )
        return true;
    }
    const work = this.bindings.get(binding);
    const followed = work?.followed.get(source.includedLocalSequence);
    const held = followed?.cut.readHeld?.();
    if (
      followed !== undefined &&
      held?.docGuid === sourceDocGuid &&
      raw !== undefined &&
      equalBytes(held.update, raw) &&
      arrivedAt(followed.notes.earlier, held.update, arrived)
    )
      return true;
    if (arrivedInWrites(work, source, arrived)) return true;
    const typedAs = typed ?? raw;
    return (
      typedAs !== undefined &&
      this.own.arrivedAsPlaced(
        {
          binding,
          docGuid: sourceDocGuid,
          sequence: source.includedLocalSequence,
        },
        typedAs,
        arrived,
      )
    );
  }

  /**
   * Adjacent native edits form one wire delta but retain their individual
   * replay proofs. A continued run's delta also covers the run it continues.
   */
  placeNativeSequence(
    sources: readonly SequentialRendererCut[],
    staging: BodyCarryStaging,
    { authority, attempt, binding, continues }: SequenceDestination,
    output: PassOutput,
  ): boolean {
    const owner = this.bindings.get(binding);
    const start =
      sources.length === 0
        ? null
        : nativeRunStart(owner, attempt, staging.destination, {
            authority,
            continues,
          });
    if (start === null) return false;
    const { previous, resident } = start;
    const writes: BodyWrite[] = [];
    for (const source of sources) {
      const interval = continuedInterval(
        staging.intervals.get(source),
        writes.at(-1)?.after ?? previous?.after ?? null,
        { authority, resident },
      );
      if (interval === null) return false;
      const { before, after } = interval;
      writes.push(
        bodyWrite(
          {
            kind: "write",
            sequence: source.includedLocalSequence,
            sourceGuid: source.sourceDocGuid,
            placedIn: staging.candidateGuid,
            whole: true,
            before,
            after,
            start: source.baseUpdate,
            endpoint: source.localUpdate,
            native: true,
            destination: authority,
          },
          new AuthorityDiff(
            source.localUpdate,
            authority,
            after,
            Y.equalSnapshots(authority, before) ? source.rawUpdate : undefined,
          ),
        ),
      );
    }
    const last = writes[writes.length - 1].diff;
    if (last === undefined) return false;
    // The last endpoint contains every intervening cut, including its delete set.
    // Apply it once. Each cut keeps the same authority-relative bytes if reoffered.
    last.applyTo(staging.destination);
    staging.discardCandidate();
    const owned = this.retainBinding(binding);
    for (const proof of writes)
      attempt.reserve(owned, { proof, blocks: undefined });
    output.receive(
      { updates: [], evidence: [] },
      { updates: [last], evidence: [] },
    );
    return true;
  }

  placeTranslatedSequence(
    artifactId: string,
    sources: readonly SequentialRendererCut[],
    staging: BodyCarryStaging,
    { authority, attempt, binding, continues, client }: SequenceDestination,
  ): Uint8Array[] | null {
    const owner = this.bindings.get(binding);
    const anchor =
      owner === undefined
        ? null
        : translatedRunAnchor(owner, attempt, sources[0], continues);
    if (owner === undefined || anchor === null) return null;
    const { first, previous } = anchor;
    const intervals = translatedIntervals(
      sources,
      staging,
      previous,
      authority,
    );
    if (!intervals) return null;
    const run = translatedTextRun(
      artifactId,
      staging.destination,
      first.blocks,
      sources,
    );
    if (!run) return null;
    const count = Math.min(intervals.length, run.suffixes.length);
    const updates: Uint8Array[] = [];
    const record = (bytes: Uint8Array) => {
      updates.push(bytes);
    };
    staging.discardCandidate();
    const own = staging.destination.clientID;
    staging.destination.clientID = client;
    staging.destination.on("update", record);
    try {
      for (const [index, source] of sources.slice(0, count).entries()) {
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
            placedIn: staging.candidateGuid,
            whole: true,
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
      staging.destination.clientID = own;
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
    const scratch = target.staging.candidate();
    const updates: Uint8Array[] = [];
    const record = (bytes: Uint8Array) => {
      updates.push(bytes);
    };
    const reserved: PlannedPlacement[] = [];
    try {
      scratch.on("update", record);
      const placed = this.placeOnCandidate(scratch, source, translate, {
        target,
        reserved,
      });
      if (placed.kind === "unplaced") {
        target.staging.discardCandidate();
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
          ) {
            retainPlacement(binding, placement, target.output.receipts);
          } else target.attempt.reserve(binding, placement);
        }
      }
      return placed;
    } finally {
      scratch.off("update", record);
    }
  }

  // A translation assigns new item IDs. Matching by text a second time
  // could remove an identical retype. Even an independent paragraph with
  // no dependency on a sibling keeps its identity in the original document.
  private originalWrite(
    owner: BindingWork | undefined,
    source: ArtifactBodyReplaySource,
    raw: Uint8Array | undefined,
    targetGuid: string,
  ): Uint8Array | "uncertain" | null {
    const earlier = owner?.followed.get(source.includedLocalSequence);
    const held = earlier?.cut.readHeld?.();
    if (
      !earlier ||
      !held ||
      !raw ||
      held.docGuid !== source.sourceDocGuid ||
      !equalBytes(held.update, raw)
    )
      return null;
    const places = earlier.notes.earlier.filter(
      (place) => place.docGuid === targetGuid,
    );
    if (!places.length) return null;
    if (
      this.refusedDocuments.has(targetGuid) ||
      held.basis.restored ||
      earlier.notes.areLost()
    )
      return "uncertain";
    return firstTranslation(places);
  }

  private placeOnCandidate(
    doc: Y.Doc,
    source: ArtifactBodyReplaySource,
    translate: Translate,
    plan: { target: PlacementTarget; reserved: PlannedPlacement[] },
  ): Placement {
    const { raw, authority, binding, staging, output, attempt } = plan.target;
    const seed = Y.snapshot(doc);
    const { before, after } = staging.intervals.get(source) ?? {
      before: readSnapshot(source.baseUpdate, plan.target.readSource),
      after: readSnapshot(source.localUpdate, plan.target.readSource),
    };
    if (
      before === null ||
      after === null ||
      !snapshotContainsSnapshot(after, before)
    )
      return { kind: "unplaced" };

    const updates: Chunk[] = [];
    const evidence: Chunk[] = [];
    const owner = this.bindings.get(binding);
    const pending = attempt?.placements(owner) ?? [];
    const settled = staging.settledFor(binding, {
      owner,
      attempt,
      authority,
      source,
      before,
    });
    const pendingWrites = settled.reservedSet;
    // Reusable writes after the settled ones, in predecessor order.
    const prior: BodyWrite[] = [];
    let nativeBasis = settled.nativeBasis;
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
    let accounted: AccountedChunk | null = null;
    const account = (chunk: Chunk, proof: BodyBatchProof) => {
      const covered =
        authority !== null && snapshotContainsBodyProof(authority, proof);
      (covered ? evidence : updates).push(chunk);
      accounted = { chunk, covered };
    };
    const reuse = (write: BodyWrite): boolean => {
      // A native offer may have omitted a prefix already present on its
      // former authority. This seed can contain the held basis but lack that
      // prefix. Send the original authored IDs that this authority lacks.
      let share: Chunk = write.diff ?? write.bytes;
      let proof = write.proof;
      if (
        write.native &&
        authority !== null &&
        !snapshotContainsSnapshot(authority, write.destination)
      ) {
        const prefix = settled.prefixFor(write, authority);
        share = prefix;
        proof = prefix.proof;
      }
      if (!snapshotContainsBodyProof(Y.snapshot(doc), proof)) {
        if (share instanceof AuthorityDiff) share.applyTo(doc);
        else Y.applyUpdate(doc, share);
        // This detached candidate is discarded if the write lacks a dependency.
        if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
          return false;
      }
      if (write.native) includeNativeInterval(write.before, write.after);
      account(share, proof);
      return true;
    };
    const canSendRaw = (
      start: Uint8Array,
      end: Uint8Array,
      head: Y.Snapshot,
      from: Y.Snapshot,
    ) =>
      start === source.baseUpdate &&
      end === source.localUpdate &&
      Y.equalSnapshots(head, from);
    const repeatFor = (from: Y.Snapshot, to: Y.Snapshot) =>
      from === before && to === after ? usableTranslation(doc, original) : null;
    const original = this.originalWrite(
      owner,
      source,
      raw,
      staging.candidateGuid,
    );
    const writeInterval = (
      start: Uint8Array,
      from: Y.Snapshot,
      end: Uint8Array,
      to: Y.Snapshot,
    ): boolean => {
      const repeat = repeatFor(from, to);
      const native =
        !repeat &&
        authority !== null &&
        nativeBasis !== null &&
        snapshotExtendsNatively(nativeBasis, from, to);
      let written: Chunk | null;
      let blocks: BodyBlockTargets | undefined;
      if (repeat) {
        Y.applyUpdate(doc, repeat);
        written = repeat;
      } else if (native) {
        if (raw !== undefined && canSendRaw(start, end, authority, from)) {
          written = new AuthorityDiff(end, authority, to, raw);
          Y.applyUpdate(doc, raw);
        } else {
          const diff = new AuthorityDiff(end, authority, to, undefined);
          written = diff;
          diff.applyTo(doc);
        }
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
            ...servedBlocks(plan.target.served),
            unanswered: plan.target.unanswered,
            protectRetype: unsafeToTranslate(original, raw),
          },
        );
        if (result.kind === "unplaced") return false;
        written = result.update;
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
              placedIn: staging.candidateGuid,
              after: to,
              seed: candidate,
            },
            blocks: matches,
          });
      }
      if (incomplete(doc)) return false;
      if (native) includeNativeInterval(from, to);
      if (written !== null) {
        const proof = bodyWrite(
          {
            kind: "write",
            sequence: source.includedLocalSequence,
            sourceGuid: source.sourceDocGuid,
            placedIn: staging.candidateGuid,
            whole: from === before && to === after,
            before: from,
            after: to,
            start,
            endpoint: end,
            native,
            destination: authority ?? seed,
          },
          written,
        );
        plan.reserved.push({ proof, blocks });
        account(written, proof.proof);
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
      // Without the server's copy only this candidate can show the write.
      if (available === null)
        return !write.native && snapshotContainsBodyProof(seed, write.proof);
      if (
        this.refused.has(write) &&
        !snapshotContainsBodyProof(available, write.proof)
      )
        return false;
      if (write.native)
        return snapshotExtendsNatively(available, write.before, write.after);
      return (
        snapshotContainsBodyProof(available, write.proof) ||
        snapshotHoldsHistory(available, write.destination)
      );
    };
    // "settled": no later edit of this chain can change what it did here.
    // "unreusable": a retained native write of this history the basis lacks.
    const applyPredecessor = (write: BodyWrite): PredecessorOutcome => {
      accounted = null;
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
      ) {
        includeNativeInterval(write.before, write.after);
        return "settled";
      }
      if (!canReuse(write))
        return write.sourceGuid === source.sourceDocGuid &&
          write.native &&
          !pendingWrites.has(write)
          ? "unreusable"
          : "open";
      prior.push(write);
      if (
        !Y.equalSnapshots(
          cutWithinInterval(before, write.before, write.after),
          write.after,
        )
      )
        return "open";
      if (!reuse(write)) return "failed";
      return snapshotContainsSnapshot(before, write.after) ? "settled" : "open";
    };
    const reuseCoveredEdit = (): boolean => {
      if (raw === undefined) return false;
      const authoredProof = readBodyBatchProof(raw);
      // A prior cut may have already removed these exact items on this
      // destination. A translation that preserved the items cannot cover them.
      const covers = (write: BodyWrite) =>
        write.sequence < source.includedLocalSequence &&
        bodyBatchContainsProof(write.proof, authoredProof) &&
        snapshotContainsBodyProof(Y.snapshot(doc), write.proof);
      if (
        settled.prior.some(covers) ||
        grown.prior.some(covers) ||
        prior.some(covers)
      ) {
        account(raw, authoredProof);
        return true;
      }
      return false;
    };

    // The walk resumes after the writes settled for an earlier edit and
    // settles more of them while each one it reaches settles.
    const grown = settled.draft();
    const visit = (write: BodyWrite): PredecessorOutcome => {
      const outcome = applyPredecessor(write);
      if (outcome === "settled" && grown.extending) {
        if (prior.at(-1) === write) grown.prior.push(prior.pop() ?? write);
        grown.take(accounted, nativeBasis);
      } else grown.extending = false;
      return outcome;
    };
    const walk = (): boolean => {
      const writes = owner?.writes ?? [];
      for (let index = settled.owned; index < writes.length; index++) {
        const outcome = visit(writes[index]);
        if (outcome === "failed") return false;
        if (outcome === "unreusable") index = settled.runEnd(writes, index);
        else if (grown.extending) grown.owned = index + 1;
      }
      const reserved = settled.reservedWrites;
      for (let index = settled.reserved; index < reserved.length; index++) {
        if (visit(reserved[index]) === "failed") return false;
        if (grown.extending) grown.reachReserved(index + 1, writes.length);
      }
      return true;
    };
    if (
      !walk() ||
      (!reuseCoveredEdit() &&
        !placeInterval(source.baseUpdate, before, source.localUpdate, after))
    )
      return { kind: "unplaced" };
    const placed = output.receive(settled, { updates, evidence });
    settled.commit(grown, before, source.includedLocalSequence);
    return { kind: "placed", ...placed };
  }
}
