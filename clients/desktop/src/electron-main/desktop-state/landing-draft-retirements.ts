import { MAX_EARLIER_KEPT_EDITS } from "../../ipc-contracts/window-types";
import { z } from "zod";
import { isRecord } from "../browser-view/guards";

export type LandingDraftRetiredState = "retired" | "live" | "unknown";

// Replay an ordinary retirement even when the window file still has the
// preceding version. Only the exact witnessed edit may be discarded.
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const siblingPlans = z.record(
  digest,
  z.strictObject({
    successorId: z.uuid(),
    witnessed: digest.optional(),
  }),
);
// The seed also covers a window whose first projection followed the
// initial ledger attempt. Earlier ledgers only recorded known windows.
const siblingCopiesSchema = z.strictObject({
  plans: siblingPlans,
  keptSource: z
    .strictObject({
      draftId: z.string(),
      digest,
      earlier: z.array(digest).max(MAX_EARLIER_KEPT_EDITS).optional(),
    })
    .optional(),
  removal: z.strictObject({ writer: digest, seed: z.uuid() }).optional(),
});
export type SiblingCopies = z.infer<typeof siblingCopiesSchema>;
const savedSiblingCopies = siblingCopiesSchema.or(
  siblingPlans.transform((plans) => ({ plans })),
);

interface LandingDraftRetirement {
  readonly siblingCopies?: SiblingCopies;
  readonly sequence: number;
  readonly hostDeleteConfirmedAt: number | null;
  readonly taken?: TakenDraftHostFence;
  readonly stagedScopeHash?: string;
}

export interface TakenDraftHostFence {
  readonly scopeHash: string;
  readonly retract?: true;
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
  proof: TakenDraftHostFence | { readonly stagedScopeHash: string } | undefined,
  siblingCopies: SiblingCopies | undefined,
): LandingDraftRetirements {
  if (ledger.entries.has(draftId)) return ledger;
  const sequence = ledger.sequence + 1;
  const entries = new Map(ledger.entries);
  entries.set(draftId, {
    sequence,
    hostDeleteConfirmedAt: null,
    ...(siblingCopies === undefined ? {} : { siblingCopies }),
    ...(proof === undefined
      ? {}
      : "stagedScopeHash" in proof
        ? { stagedScopeHash: proof.stagedScopeHash }
        : { taken: proof }),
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
  if (entry === undefined)
    return retireLandingDraftId(ledger, draftId, taken, undefined);
  const entries = new Map(ledger.entries);
  entries.set(draftId, { ...entry, taken, hostDeleteConfirmedAt: null });
  return { ...ledger, entries };
}

export function trimLandingDraftRetirements(
  ledger: LandingDraftRetirements,
  now: number,
): LandingDraftRetirements {
  if (ledger.entries.size <= SOFT_CAP) return ledger;
  const rows = [...ledger.entries];
  const cutoff = now - MIN_AGE_MS;
  const eligible = rows.flatMap(([id, entry]) => {
    const confirmedAt = entry.hostDeleteConfirmedAt;
    return confirmedAt === null || confirmedAt >= cutoff
      ? []
      : [{ id, confirmedAt, sequence: entry.sequence }];
  });
  eligible.sort(
    (a, b) => a.confirmedAt - b.confirmedAt || a.sequence - b.sequence,
  );
  const softDrops = eligible.slice(0, rows.length - SOFT_CAP);
  if (softDrops.length === 0 && rows.length <= HARD_CAP) return ledger;
  const entries = new Map(ledger.entries);
  for (const { id } of softDrops) entries.delete(id);

  const excess = rows.length - softDrops.length - HARD_CAP;
  if (excess > 0) {
    const oldest = rows
      .filter(([id]) => entries.has(id))
      .sort(([, left], [, right]) => left.sequence - right.sequence);
    for (const [id] of oldest.slice(0, excess)) entries.delete(id);
  }
  const hardCapActive =
    excess > 0 ||
    (ledger.hardCapActive && rows.length - softDrops.length === HARD_CAP);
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
  const copies =
    value.siblingCopies === undefined
      ? undefined
      : savedSiblingCopies.safeParse(value.siblingCopies);
  if (copies && !copies.success) return null;
  const confirmedAt = value.hostDeleteConfirmedAt;
  if (
    confirmedAt === null ||
    (typeof confirmedAt === "number" && Number.isFinite(confirmedAt))
  )
    return {
      sequence: value.sequence,
      hostDeleteConfirmedAt: confirmedAt,
      ...(copies ? { siblingCopies: copies.data } : {}),
      ...readTakenFence(value.taken),
      // An unknown or damaged extension still fences the retired ID, but
      // cannot establish that a particular staged send retired it.
      ...(value.taken === undefined &&
      typeof value.stagedScopeHash === "string" &&
      /^[a-f0-9]{64}$/.test(value.stagedScopeHash)
        ? { stagedScopeHash: value.stagedScopeHash }
        : {}),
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
  if (
    !isRecord(value) ||
    typeof value.scopeHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.scopeHash) ||
    typeof value.observedRevision !== "number" ||
    !Number.isSafeInteger(value.observedRevision) ||
    value.observedRevision < 0
  )
    return {};
  return {
    taken: {
      scopeHash: value.scopeHash,
      observedRevision: value.observedRevision,
      ...(value.retract === true ? { retract: true } : {}),
    },
  };
}
