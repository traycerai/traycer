import { isRecord } from "../browser-view/guards";

export type LandingDraftRetiredState = "retired" | "live" | "unknown";

interface LandingDraftRetirement {
  readonly sequence: number;
  readonly retiredAt: number;
  readonly hostDeleteConfirmed: boolean;
}

export interface LandingDraftRetirements {
  readonly sequence: number;
  readonly entries: ReadonlyMap<string, LandingDraftRetirement>;
}

const MAX_ENTRIES = 10_000;
const MIN_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

export const EMPTY_LANDING_DRAFT_RETIREMENTS: LandingDraftRetirements = {
  sequence: 0,
  entries: new Map(),
};

export function retireLandingDraftId(
  ledger: LandingDraftRetirements,
  draftId: string,
  now: number,
): LandingDraftRetirements {
  if (ledger.entries.has(draftId)) return ledger;
  const sequence = ledger.sequence + 1;
  const entries = new Map(ledger.entries);
  entries.set(draftId, {
    sequence,
    retiredAt: now,
    hostDeleteConfirmed: false,
  });
  return { sequence, entries };
}

export function confirmLandingDraftHostDelete(
  ledger: LandingDraftRetirements,
  draftId: string,
): LandingDraftRetirements {
  const entry = ledger.entries.get(draftId);
  if (entry === undefined || entry.hostDeleteConfirmed) return ledger;
  const entries = new Map(ledger.entries);
  entries.set(draftId, { ...entry, hostDeleteConfirmed: true });
  return { ...ledger, entries };
}

/** Keep protected IDs even when they alone exceed the retention limit. */
export function trimLandingDraftRetirements(
  ledger: LandingDraftRetirements,
  now: number,
  keptDeliveries: ReadonlySet<string>,
): LandingDraftRetirements {
  const excess = ledger.entries.size - MAX_ENTRIES;
  if (excess <= 0) return ledger;
  const cutoff = now - MIN_AGE_MS;
  const eligible = [...ledger.entries]
    .filter(
      ([id, entry]) =>
        entry.hostDeleteConfirmed &&
        entry.retiredAt < cutoff &&
        !keptDeliveries.has(id),
    )
    .sort(([, left], [, right]) => left.sequence - right.sequence)
    .slice(0, excess);
  if (eligible.length === 0) return ledger;
  const entries = new Map(ledger.entries);
  for (const [id] of eligible) entries.delete(id);
  return { ...ledger, entries };
}

export function migrateLandingDraftRetirements(
  deliveries: ReadonlyArray<readonly [draftId: string, retiredAt: number]>,
  confirmedIds: ReadonlySet<string>,
  now: number,
): LandingDraftRetirements {
  let sequence = 0;
  const entries = new Map<string, LandingDraftRetirement>();
  for (const [id, retiredAt] of deliveries) {
    if (entries.has(id)) continue;
    sequence += 1;
    entries.set(id, {
      sequence,
      retiredAt,
      hostDeleteConfirmed: confirmedIds.has(id),
    });
  }
  for (const id of confirmedIds) {
    if (entries.has(id)) continue;
    sequence += 1;
    entries.set(id, { sequence, retiredAt: now, hostDeleteConfirmed: true });
  }
  return { sequence, entries };
}

export function readLandingDraftRetirements(
  value: unknown,
): LandingDraftRetirements | null {
  if (
    !isRecord(value) ||
    typeof value.sequence !== "number" ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence < 0 ||
    !isRecord(value.entries)
  )
    return null;
  const { sequence } = value;
  const entries = new Map<string, LandingDraftRetirement>();
  const seen = new Set<number>();
  for (const [id, raw] of Object.entries(value.entries)) {
    const entry = readEntry(raw);
    if (entry === null || entry.sequence > sequence || seen.has(entry.sequence))
      return null;
    seen.add(entry.sequence);
    entries.set(id, entry);
  }
  return { sequence, entries };
}

function readEntry(value: unknown): LandingDraftRetirement | null {
  if (
    !isRecord(value) ||
    typeof value.sequence !== "number" ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence <= 0 ||
    typeof value.retiredAt !== "number" ||
    !Number.isFinite(value.retiredAt) ||
    typeof value.hostDeleteConfirmed !== "boolean"
  )
    return null;
  return {
    sequence: value.sequence,
    retiredAt: value.retiredAt,
    hostDeleteConfirmed: value.hostDeleteConfirmed,
  };
}
