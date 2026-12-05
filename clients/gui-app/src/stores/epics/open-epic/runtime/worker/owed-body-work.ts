import * as Y from "yjs";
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

/** Compare two complete source cuts, including deletion-only changes. */
function compareCuts(left: Y.Snapshot, right: Y.Snapshot): -1 | 0 | 1 | null {
  if (Y.equalSnapshots(left, right)) return 0;
  if (snapshotContainsSnapshot(right, left)) return -1;
  if (snapshotContainsSnapshot(left, right)) return 1;
  return null;
}

function splitAroundWrite(from: Y.Snapshot, to: Y.Snapshot, write: BodyWrite) {
  if (
    compareCuts(from, write.after) !== -1 ||
    compareCuts(write.before, to) !== -1
  )
    return null;
  const start = compareCuts(from, write.before);
  const end = compareCuts(to, write.after);
  if (start === null || end === null) return null;
  return { prefix: start < 0, suffix: end > 0 };
}

interface PlacementTarget {
  readonly readSource: ReadSnapshot;
  readonly currentAttachment?: true;
  readonly raw: Uint8Array | undefined;
  readonly authority: Y.Snapshot | null;
  readonly destinationGuid: string;
  readonly binding: string | undefined;
}

type Translate = (source: ArtifactBodyReplaySource, doc: Y.Doc) => Placement;

interface BindingWork {
  readonly writes: BodyWrite[];
  readonly covered: Map<string, number>;
}

/** Owned by the body's registry custody record while its sources can be reoffered. */
export class OwedBodyWork {
  private readonly bindings = new Map<string | undefined, BindingWork>();

  private retainBinding(binding: string | undefined) {
    const retained = this.bindings.get(binding);
    if (retained !== undefined) return retained;
    const created: BindingWork = { writes: [], covered: new Map() };
    this.bindings.set(binding, created);
    return created;
  }

  discard(binding: string): void {
    this.bindings.delete(binding);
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
    const reserved: BodyWrite[] = [];
    try {
      Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
      const updates: Uint8Array[] = [];
      scratch.on("update", (update: Uint8Array) => updates.push(update));
      const placed = this.placeOnCandidate(scratch, source, translate, {
        target,
        reserved,
      });
      if (placed.kind === "placed") {
        if (updates.length > 0) Y.applyUpdate(doc, Y.mergeUpdates(updates));
        if (reserved.length > 0)
          this.retainBinding(target.binding).writes.push(...reserved);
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
    plan: { target: PlacementTarget; reserved: BodyWrite[] },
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
    const retained = this.bindings.get(binding)?.writes ?? [];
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
      let bytes: Uint8Array | null;
      if (native) {
        bytes =
          raw !== undefined &&
          start === source.baseUpdate &&
          end === source.localUpdate
            ? raw
            : Y.diffUpdate(end, Y.encodeStateVectorFromUpdate(start));
        Y.applyUpdate(doc, bytes);
        if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null)
          return false;
      } else {
        const result = translate(
          {
            ...source,
            baseUpdate: start,
            localUpdate: end,
          },
          doc,
        );
        if (result.kind === "unplaced") return false;
        bytes = result.update;
      }
      if (bytes !== null) {
        const proof = readBodyBatchProof(bytes);
        plan.reserved.push({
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
        const split = splitAroundWrite(from, to, write);
        if (split === null) continue;
        if (
          split.prefix &&
          !placeInterval(start, from, write.start, write.before)
        )
          return false;
        if (!reuse(write)) return false;
        return (
          !split.suffix || placeInterval(write.endpoint, write.after, end, to)
        );
      }
      return writeInterval(start, from, end, to);
    };
    for (const write of prior) {
      if (snapshotContainsSnapshot(before, write.after) && !reuse(write))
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
