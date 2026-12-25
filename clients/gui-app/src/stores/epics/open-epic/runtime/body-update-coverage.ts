import * as Y from "yjs";

export interface ClockRange {
  readonly clock: number;
  readonly len: number;
}

/** The deletions of a snapshot or an update, by writer. */
export interface DeletedRanges {
  readonly clients: ReadonlyMap<number, readonly ClockRange[]>;
}

/** What two ascending lists of ranges have in common. */
export function intersectRanges(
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

export function containsDeleteRanges(
  covered: DeletedRanges,
  compared: DeletedRanges,
): boolean {
  for (const [client, deletions] of compared.clients) {
    const held = covered.clients.get(client) ?? [];
    let next = 0;
    for (const deletion of deletions) {
      let range = held.at(next);
      while (range !== undefined && range.clock + range.len <= deletion.clock) {
        next += 1;
        range = held.at(next);
      }
      if (
        range === undefined ||
        range.clock > deletion.clock ||
        range.clock + range.len < deletion.clock + deletion.len
      ) {
        return false;
      }
    }
  }
  return true;
}

export function snapshotContainsSnapshot(
  covered: Y.Snapshot,
  compared: Y.Snapshot,
): boolean {
  for (const [client, clock] of compared.sv) {
    if ((covered.sv.get(client) ?? 0) < clock) return false;
  }
  return containsDeleteRanges(covered.ds, compared.ds);
}

/**
 * Whether `covered` holds `basis`, and so shares the history behind it. An
 * empty basis is contained in every document and proves nothing shared.
 */
export function snapshotHoldsHistory(
  covered: Y.Snapshot,
  basis: Y.Snapshot,
): boolean {
  return basis.sv.size > 0 && snapshotContainsSnapshot(covered, basis);
}

/** Whether `covered` holds any struct of a writer `compared` holds. */
export function sharesHistory(
  covered: ReadonlyMap<number, number>,
  compared: ReadonlyMap<number, number>,
): boolean {
  for (const [client, clock] of compared)
    if (clock > 0 && (covered.get(client) ?? 0) > 0) return true;
  return false;
}

/**
 * Whether a write typed on `before`, ending at `after`, can go to
 * `destination` as it was typed. A write typed on the empty document is
 * contained in every document; `destination` shares its history only if it
 * holds some of the write itself. One that holds none of it, but holds the
 * same words, holds them under other items, and a native write adds them
 * twice.
 */
export function snapshotExtendsNatively(
  destination: Y.Snapshot,
  before: Y.Snapshot,
  after: Y.Snapshot,
): boolean {
  return before.sv.size > 0
    ? snapshotContainsSnapshot(destination, before)
    : sharesHistory(destination.sv, after.sv);
}

export function snapshotContainsBodyUpdate(
  covered: Y.Snapshot,
  update: Uint8Array,
): boolean {
  const { structs, ds } = Y.decodeUpdate(update);
  for (const struct of structs) {
    if (
      (covered.sv.get(struct.id.client) ?? 0) <
      struct.id.clock + struct.length
    ) {
      return false;
    }
  }
  return containsDeleteRanges(covered.ds, ds);
}

interface BodyClockRange {
  readonly clock: number;
  end: number;
}

export interface BodyBatchProof {
  readonly structs: ReadonlyMap<number, readonly BodyClockRange[]>;
  readonly deletes: Y.Snapshot["ds"];
}

/** A state vector alone would also cover gaps and deletion-only writes. */
export function readBodyBatchProof(update: Uint8Array): BodyBatchProof {
  const { structs, ds } = Y.decodeUpdate(update);
  const ranges = new Map<number, BodyClockRange[]>();
  for (const struct of structs) {
    if (struct instanceof Y.Skip) continue;
    const { client, clock } = struct.id;
    const clientRanges = ranges.get(client) ?? [];
    const last = clientRanges.at(-1);
    const end = clock + struct.length;
    if (last?.end === clock) last.end = end;
    else clientRanges.push({ clock, end });
    ranges.set(client, clientRanges);
  }
  return { structs: ranges, deletes: ds };
}

export function bodyBatchContainsProof(
  batch: BodyBatchProof,
  proof: BodyBatchProof,
): boolean {
  for (const [client, ranges] of proof.structs) {
    const offered = batch.structs.get(client);
    if (offered === undefined) return false;
    for (const required of ranges) {
      if (
        !offered.some(
          (range) => range.clock <= required.clock && range.end >= required.end,
        )
      )
        return false;
    }
  }
  return containsDeleteRanges(batch.deletes, proof.deletes);
}

/** Whether two proofs name a struct or a deletion in common. */
export function bodyProofsOverlap(
  left: BodyBatchProof,
  right: BodyBatchProof,
): boolean {
  for (const [client, ranges] of left.structs) {
    const named = right.structs.get(client) ?? [];
    if (
      named.some((part) =>
        ranges.some(
          (range) => range.clock < part.end && part.clock < range.end,
        ),
      )
    )
      return true;
  }
  for (const [client, deletions] of left.deletes.clients) {
    const named = right.deletes.clients.get(client) ?? [];
    if (
      named.some((part) =>
        deletions.some(
          (range) =>
            range.clock < part.clock + part.len &&
            part.clock < range.clock + range.len,
        ),
      )
    )
      return true;
  }
  return false;
}

export function snapshotContainsBodyProof(
  snapshot: Y.Snapshot,
  proof: BodyBatchProof,
): boolean {
  for (const [client, ranges] of proof.structs) {
    const last = ranges.at(-1);
    if (last !== undefined && (snapshot.sv.get(client) ?? 0) < last.end)
      return false;
  }
  return containsDeleteRanges(snapshot.ds, proof.deletes);
}
