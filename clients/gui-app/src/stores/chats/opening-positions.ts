import type { TurnPublication } from "./turn-records";

export interface PublishedRow {
  readonly turnId: string;
  readonly rowId: string;
  readonly ordinal: number | null;
  /** Insert before this slot while waiting for a current ordinal. */
  readonly at: number;
  readonly hidden: boolean;
}

export interface OpeningPart {
  readonly from: number;
  readonly end: number;
  readonly revision: number;
  readonly positions: ReadonlyMap<string, number>;
}

export interface OpeningPositions {
  readonly parts: readonly OpeningPart[];
  /** Last visible positions at the cut. Never used to prove placement. */
  readonly fallback: readonly PublishedRow[];
}

// Only the new part needs indexing. A snapshot's suffix and individual
// chunks can describe different cuts of the same index.
export function addOpeningPart(
  parts: readonly OpeningPart[],
  part: { fromOrdinal: number; entries: readonly { rowId: string }[] },
  revision: number,
): readonly OpeningPart[] {
  const { fromOrdinal: from, entries } = part;
  const positions = new Map<string, number>();
  for (const [offset, entry] of entries.entries())
    positions.set(entry.rowId, from + offset);
  const end = from + entries.length;
  const kept = parts.filter(
    (p) => p.revision > revision || p.from < from || p.end > end,
  );
  return [{ from, end, revision, positions }, ...kept].sort(
    (a, b) => b.revision - a.revision,
  );
}

function covering(parts: readonly OpeningPart[], at: number) {
  return parts.find((part) => part.from <= at && at < part.end);
}

function namedPosition(parts: readonly OpeningPart[], id: string) {
  for (const part of parts) {
    const at = part.positions.get(id);
    if (at !== undefined && covering(parts, at) === part) return at;
  }
  return null;
}

// Only this subscription can prove placement. A tag retained from a
// disconnected stream identifies a body, not a position in the new index.
export function isOpeningFallback(
  publication: TurnPublication,
  turnId: string,
): boolean {
  return (
    publication.frozen.has(turnId) ||
    publication.published.get(turnId)?.manifest.order[0]?.tag === ""
  );
}

// Choose a single body per position without discarding any preview body.
// A later part can still name a displaced body at a different position.
export function openingRows(
  { parts, fallback: previous }: OpeningPositions,
  publication: TurnPublication,
): PublishedRow[] {
  const seats = new Map<number, PublishedRow>();
  const eligible = new Map<string, string>();
  for (const [turnId, { manifest }] of publication.published) {
    const preview = isOpeningFallback(publication, turnId);
    for (const { rowId, ordinal, hidden } of manifest.placement.rows) {
      if (ordinal === null) continue;
      const named = namedPosition(parts, rowId);
      if (named !== null) {
        seats.set(named, { turnId, rowId, ordinal: named, at: named, hidden });
      } else if (preview) {
        eligible.set(rowId, turnId);
      } else if (!covering(parts, ordinal)) {
        // A tagged tail or range can arrive before its index chunk.
        seats.set(ordinal, { turnId, rowId, ordinal, at: ordinal, hidden });
      }
    }
  }
  for (const row of previous) {
    if (eligible.get(row.rowId) === row.turnId && !seats.has(row.at))
      seats.set(row.at, { ...row, ordinal: null });
  }
  return [...seats.values()].sort((a, b) => a.at - b.at);
}
