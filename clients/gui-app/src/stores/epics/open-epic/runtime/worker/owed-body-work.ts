import * as Y from "yjs";
import { canApplyCompleteBodyUpdate } from "../body-update-preflight";
import type { ArtifactBodyReplaySource } from "../artifact-room-tier";
import {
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
  readonly sequence: number;
  readonly sourceGuid: string;
  readonly before: Y.Snapshot;
  readonly after: Y.Snapshot;
  readonly start: Uint8Array;
  readonly endpoint: Uint8Array;
  readonly destinationGuid: string;
  readonly destination: Y.Snapshot;
  readonly bytes: Uint8Array;
  readonly proof: BodyBatchProof;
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
function withPlacedContext(
  source: ArtifactBodyReplaySource,
  { before, after }: { before: Y.Snapshot; after: Y.Snapshot },
  candidate: Y.Snapshot,
  prior: readonly BodyWrite[],
): ArtifactBodyReplaySource {
  const context = prior
    .filter(
      (write) =>
        write.sequence < source.includedLocalSequence &&
        snapshotContainsSnapshot(before, write.before) &&
        !snapshotContainsSnapshot(before, write.after) &&
        Y.equalSnapshots(
          cutWithinInterval(write.after, before, after),
          before,
        ) &&
        snapshotContainsBodyProof(candidate, write.proof),
    )
    .map((write) => write.endpoint);
  if (!context.length) return source;
  return {
    ...source,
    baseUpdate: Y.mergeUpdates([source.baseUpdate, ...context]),
    localUpdate: Y.mergeUpdates([source.localUpdate, ...context]),
  };
}

interface PlacementTarget {
  readonly attempt?: BodyCarryAttempt | undefined;
  readonly readSource: ReadSnapshot;
  readonly currentAttachment?: true;
  readonly restageMissingDependencies?: boolean | undefined;
  readonly raw: Uint8Array | undefined;
  readonly authority: Y.Snapshot | null;
  readonly destinationGuid: string;
  readonly binding: string | undefined;
}

type Translate = (source: ArtifactBodyReplaySource, doc: Y.Doc) => Placement;

interface BindingWork {
  // Each unresolved post owns one reference. Authority proof is permanent.
  readonly writes: Map<BodyWrite, number>;
  revision: number;
  readonly covered: Map<string, number>;
}

function retainWrite(
  binding: BindingWork,
  write: BodyWrite,
  claims: number,
): void {
  if (!binding.writes.has(write)) binding.revision++;
  binding.writes.set(write, claims);
}

/** Later cuts in one detached candidate can reuse its earlier translations.
 * Offering the batch makes its unproved writes available to other attempts.
 */
export class BodyCarryAttempt {
  private readonly pending = new Map<BindingWork, Set<BodyWrite>>();
  private posts = 0;
  private readonly revisions = new Map<BindingWork, number>();

  get current(): boolean {
    for (const [binding, revision] of this.revisions)
      if (binding.revision !== revision) return false;
    return true;
  }

  observe(binding: BindingWork): void {
    this.revisions.set(binding, binding.revision);
  }

  get mayHavePosted(): boolean {
    return this.posts > 0;
  }

  writes(binding: BindingWork): Iterable<BodyWrite> {
    return this.pending.get(binding) ?? [];
  }

  reserve(binding: BindingWork, write: BodyWrite): void {
    const earlier = this.pending.get(binding);
    if (earlier === undefined) this.pending.set(binding, new Set([write]));
    else earlier.add(write);
  }

  offered(): () => void {
    this.posts++;
    for (const [binding, writes] of this.pending) {
      for (const write of writes) {
        retainWrite(binding, write, (binding.writes.get(write) ?? 0) + 1);
      }
      this.observe(binding);
    }
    // Only the call whose reply proves non-application relinquishes its claim.
    return () => {
      this.posts--;
      for (const [binding, writes] of this.pending) {
        for (const write of writes) {
          const remaining = (binding.writes.get(write) ?? 0) - 1;
          if (remaining > 0) binding.writes.set(write, remaining);
          else if (binding.writes.delete(write)) binding.revision++;
        }
      }
    };
  }
}

/** Owned by the body's registry custody record while its sources can be reoffered. */
export class OwedBodyWork {
  private readonly bindings = new Map<string | undefined, BindingWork>();

  private retainBinding(binding: string | undefined) {
    const retained = this.bindings.get(binding);
    if (retained !== undefined) return retained;
    const created: BindingWork = {
      writes: new Map(),
      revision: 0,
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

  place(
    doc: Y.Doc,
    source: ArtifactBodyReplaySource,
    translate: Translate,
    target: PlacementTarget,
  ): Placement {
    if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
      return { kind: "unplaced" };
    const scratch = new Y.Doc({ guid: target.destinationGuid });
    const reserved = new Set<BodyWrite>();
    try {
      Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
      const updates: Uint8Array[] = [];
      scratch.on("update", (update: Uint8Array) => updates.push(update));
      const placed = this.placeOnCandidate(scratch, source, translate, {
        target,
        reserved,
      });
      if (placed.kind === "unplaced") return placed;
      if (updates.length > 0) Y.applyUpdate(doc, Y.mergeUpdates(updates));
      if (reserved.size > 0) {
        const binding = this.retainBinding(target.binding);
        for (const write of reserved) {
          if (
            target.attempt === undefined ||
            (target.authority !== null &&
              snapshotContainsBodyProof(target.authority, write.proof))
          ) {
            retainWrite(binding, write, Infinity);
          } else target.attempt.reserve(binding, write);
        }
        target.attempt?.observe(binding);
      }
      return placed;
    } finally {
      scratch.destroy();
    }
  }

  private placeOnCandidate(
    doc: Y.Doc,
    source: ArtifactBodyReplaySource,
    translate: Translate,
    plan: { target: PlacementTarget; reserved: Set<BodyWrite> },
  ): Placement {
    const { raw, authority, destinationGuid, binding } = plan.target;
    const seed = Y.snapshot(doc);
    const before = readSnapshot(source.baseUpdate, plan.target.readSource);
    const after = readSnapshot(source.localUpdate, plan.target.readSource);
    if (
      doc.store.pendingStructs !== null ||
      doc.store.pendingDs !== null ||
      before === null ||
      after === null ||
      !snapshotContainsSnapshot(after, before)
    )
      return { kind: "unplaced" };

    const updates: Uint8Array[] = [];
    const evidence: Uint8Array[] = [];
    const owner = this.bindings.get(binding);
    const retained =
      owner === undefined
        ? []
        : [
            ...owner.writes.keys(),
            ...(plan.target.attempt?.writes(owner) ?? []),
          ];
    const prior = retained.filter(
      (write) =>
        write.sourceGuid === source.sourceDocGuid &&
        (write.destinationGuid === destinationGuid ||
          snapshotContainsBodyProof(seed, write.proof) ||
          (write.destination.sv.size > 0 &&
            snapshotContainsSnapshot(seed, write.destination))),
    );
    const account = (bytes: Uint8Array, proof: BodyBatchProof) => {
      if (authority !== null && snapshotContainsBodyProof(authority, proof))
        evidence.push(bytes);
      else updates.push(bytes);
    };
    const reuse = (write: BodyWrite): boolean => {
      if (!snapshotContainsBodyProof(Y.snapshot(doc), write.proof)) {
        Y.applyUpdate(doc, write.bytes);
        // This detached candidate is discarded if the write lacks a dependency.
        if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
          return false;
      }
      plan.reserved.add(write);
      account(write.bytes, write.proof);
      return true;
    };
    const writeInterval = (
      start: Uint8Array,
      from: Y.Snapshot,
      end: Uint8Array,
      to: Y.Snapshot,
    ): boolean => {
      const native =
        plan.target.currentAttachment === true ||
        destinationGuid === source.sourceDocGuid ||
        (from.sv.size > 0 && snapshotContainsSnapshot(Y.snapshot(doc), from));
      let bytes: Uint8Array | null = null;
      if (native) {
        bytes =
          raw !== undefined &&
          start === source.baseUpdate &&
          end === source.localUpdate
            ? raw
            : Y.diffUpdate(end, Y.encodeStateVectorFromUpdate(start));
        if (
          plan.target.restageMissingDependencies &&
          !canApplyCompleteBodyUpdate(doc, bytes)
        )
          bytes = null;
      }
      if (bytes !== null) {
        Y.applyUpdate(doc, bytes);
        if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
          return false;
      } else {
        const result = translate(
          withPlacedContext(
            { ...source, baseUpdate: start, localUpdate: end },
            { before: from, after: to },
            Y.snapshot(doc),
            prior,
          ),
          doc,
        );
        if (result.kind === "unplaced") return false;
        bytes = result.update;
      }
      if (bytes !== null) {
        const proof = readBodyBatchProof(bytes);
        plan.reserved.add({
          sequence: source.includedLocalSequence,
          sourceGuid: source.sourceDocGuid,
          before: from,
          after: to,
          start,
          endpoint: end,
          destinationGuid,
          destination: seed,
          bytes,
          proof,
        });
        account(bytes, proof);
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
    for (const write of prior) {
      if (
        Y.equalSnapshots(
          cutWithinInterval(before, write.before, write.after),
          write.after,
        ) &&
        !reuse(write)
      )
        return { kind: "unplaced" };
    }
    if (!placeInterval(source.baseUpdate, before, source.localUpdate, after))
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
