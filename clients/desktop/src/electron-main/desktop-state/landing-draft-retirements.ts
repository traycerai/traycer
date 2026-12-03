import type { LandingDraftDeleteTarget } from "@traycer-clients/shared/landing-send-operations";
import { isRecord } from "../browser-view/guards";

export type LandingDraftRetiredState = "retired" | "live" | "unknown";

interface LandingDraftRetirement {
  readonly sequence: number;
  readonly hostDeleteConfirmedAt: number | null;
  readonly taken?: TakenDraftHostFence;
}

export interface TakenDraftHostFence {
  readonly target: LandingDraftDeleteTarget;
  readonly mayDelete: boolean;
  readonly observedRevision: number;
}

export interface LandingDraftRetirements {
  readonly sequence: number;
  readonly hardCapActive: boolean;
  readonly entries: ReadonlyMap<string, LandingDraftRetirement>;
}

const SOFT_CAP = 10_000;
const HARD_CAP = 20_000;
const MIN_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

export const EMPTY_LANDING_DRAFT_RETIREMENTS: LandingDraftRetirements = {
  sequence: 0,
  hardCapActive: false,
  entries: new Map(),
};

export function retireLandingDraftId(
  ledger: LandingDraftRetirements,
  draftId: string,
  taken: TakenDraftHostFence | undefined,
): LandingDraftRetirements {
  if (ledger.entries.has(draftId)) return ledger;
  const sequence = ledger.sequence + 1;
  const entries = new Map(ledger.entries);
  entries.set(draftId, {
    sequence,
    hostDeleteConfirmedAt: null,
    ...(taken === undefined ? {} : { taken }),
  });
  return { ...ledger, sequence, entries };
}

export function confirmLandingDraftHostDelete(
  ledger: LandingDraftRetirements,
  draftId: string,
  now: number,
): LandingDraftRetirements {
  const entry = ledger.entries.get(draftId);
  if (entry === undefined || entry.hostDeleteConfirmedAt !== null)
    return ledger;
  const entries = new Map(ledger.entries);
  entries.set(draftId, { ...entry, hostDeleteConfirmedAt: now });
  return { ...ledger, entries };
}

export function updateTakenDraftHostFence(
  ledger: LandingDraftRetirements,
  draftId: string,
  taken: TakenDraftHostFence,
): LandingDraftRetirements {
  const entry = ledger.entries.get(draftId);
  if (entry === undefined) return retireLandingDraftId(ledger, draftId, taken);
  const entries = new Map(ledger.entries);
  entries.set(draftId, { ...entry, taken, hostDeleteConfirmedAt: null });
  return { ...ledger, entries };
}

export function trimLandingDraftRetirements(
  ledger: LandingDraftRetirements,
  now: number,
): LandingDraftRetirements {
  if (ledger.entries.size <= SOFT_CAP) return ledger;
  const ordinary = [...ledger.entries].filter(
    ([, entry]) => entry.taken === undefined,
  );
  if (ordinary.length <= SOFT_CAP) return ledger;
  const cutoff = now - MIN_AGE_MS;
  const eligible = ordinary.flatMap(([id, entry]) => {
    const confirmedAt = entry.hostDeleteConfirmedAt;
    return confirmedAt === null || confirmedAt >= cutoff
      ? []
      : [{ id, confirmedAt, sequence: entry.sequence }];
  });
  eligible.sort(
    (a, b) => a.confirmedAt - b.confirmedAt || a.sequence - b.sequence,
  );
  const softDrops = eligible.slice(0, ordinary.length - SOFT_CAP);
  if (softDrops.length === 0 && ordinary.length <= HARD_CAP) return ledger;
  const entries = new Map(ledger.entries);
  for (const { id } of softDrops) entries.delete(id);

  const excess = ordinary.length - softDrops.length - HARD_CAP;
  if (excess > 0) {
    const oldest = ordinary
      .filter(([id]) => entries.has(id))
      .sort(([, left], [, right]) => left.sequence - right.sequence);
    for (const [id] of oldest.slice(0, excess)) entries.delete(id);
  }
  const hardCapActive =
    excess > 0 ||
    (ledger.hardCapActive && ordinary.length - softDrops.length === HARD_CAP);
  return { ...ledger, entries, hardCapActive };
}

export function migrateLandingDraftRetirements(
  deliveredIds: readonly string[],
  confirmedIds: ReadonlySet<string>,
  now: number,
): LandingDraftRetirements {
  let sequence = 0;
  const entries = new Map<string, LandingDraftRetirement>();
  for (const id of deliveredIds) {
    if (entries.has(id)) continue;
    sequence += 1;
    entries.set(id, {
      sequence,
      hostDeleteConfirmedAt: confirmedIds.has(id) ? now : null,
    });
  }
  for (const id of confirmedIds) {
    if (entries.has(id)) continue;
    sequence += 1;
    entries.set(id, { sequence, hostDeleteConfirmedAt: now });
  }
  return { sequence, entries, hardCapActive: false };
}

export function readLandingDraftRetirements(
  value: unknown,
  now: number,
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
    const entry = readEntry(raw, now);
    if (entry === null || entry.sequence > sequence || seen.has(entry.sequence))
      return null;
    seen.add(entry.sequence);
    entries.set(id, entry);
  }
  return { sequence, entries, hardCapActive: value.hardCapActive === true };
}

function readEntry(value: unknown, now: number): LandingDraftRetirement | null {
  if (
    !isRecord(value) ||
    typeof value.sequence !== "number" ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence <= 0
  )
    return null;
  const confirmedAt = value.hostDeleteConfirmedAt;
  if (
    confirmedAt === null ||
    (typeof confirmedAt === "number" && Number.isFinite(confirmedAt))
  )
    return {
      sequence: value.sequence,
      hostDeleteConfirmedAt: confirmedAt,
      ...readTakenFence(value.taken),
    };
  if (
    confirmedAt === undefined &&
    typeof value.hostDeleteConfirmed === "boolean"
  )
    return {
      sequence: value.sequence,
      hostDeleteConfirmedAt: value.hostDeleteConfirmed ? now : null,
    };
  return null;
}

function readTakenFence(value: unknown): {
  readonly taken?: TakenDraftHostFence;
} {
  if (!isRecord(value) || !isRecord(value.target)) return {};
  const { hostId, accountId, retract } = value.target;
  if (
    typeof hostId !== "string" ||
    typeof accountId !== "string" ||
    typeof value.mayDelete !== "boolean" ||
    typeof value.observedRevision !== "number"
  )
    return {};
  return {
    taken: {
      target: {
        hostId,
        accountId,
        ...(retract === true ? { retract: true } : {}),
      },
      mayDelete: value.mayDelete,
      observedRevision: value.observedRevision,
    },
  };
}
