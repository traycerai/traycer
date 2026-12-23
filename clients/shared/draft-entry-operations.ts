import { z } from "zod";
import {
  isFieldRecord,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
} from "./preference-field-edits";

/** Retained for reading drafts written by earlier builds. */
export const BOT_BOX_DRAFTS_ROUTE_KEY =
  "traycer-gui-app:bot-box-drafts-by-account";

/** The routed records unsent drafts are kept in on the desktop. */
export const DRAFT_RECORD_KEYS = [
  "traycer-gui-app:composer-drafts-by-task",
  BOT_BOX_DRAFTS_ROUTE_KEY,
  "traycer-gui-app:new-conversation-drafts",
  "traycer-gui-app:interview-drafts-by-task",
] as const;

export type DraftRecordKey = (typeof DRAFT_RECORD_KEYS)[number];

/** The composer drafts' record, where submitted drafts' delete fences are kept. */
export const COMPOSER_DRAFTS_KEY = DRAFT_RECORD_KEYS[0];

/** The new-conversation modal drafts' record. */
export const NEW_CONVERSATION_DRAFTS_KEY = DRAFT_RECORD_KEYS[2];

/** The interview drafts' record. */
export const INTERVIEW_DRAFTS_KEY = DRAFT_RECORD_KEYS[3];

/** The three task-draft records that participate in per-account owner stamping. */
export const CLAIMABLE_DRAFT_RECORD_KEYS = [
  COMPOSER_DRAFTS_KEY,
  NEW_CONVERSATION_DRAFTS_KEY,
  INTERVIEW_DRAFTS_KEY,
] as const;

export type ClaimableDraftRecordKey =
  (typeof CLAIMABLE_DRAFT_RECORD_KEYS)[number];

/** Prefix a draft entry key with its owner's encoded account id. */
export function stampDraftKey(owner: string, key: string): string {
  return `@${encodeURIComponent(owner)}/${key}`;
}

/** Decode an owner-stamped draft entry key, or `null` when it has no stamp. */
export function parseStampedDraftKey(
  key: string,
): { readonly owner: string; readonly key: string } | null {
  if (!key.startsWith("@")) return null;
  const slash = key.indexOf("/");
  if (slash <= 1 || slash >= key.length - 1) return null;
  try {
    const owner = decodeURIComponent(key.slice(1, slash));
    if (owner.length === 0) return null;
    return { owner, key: key.slice(slash + 1) };
  } catch {
    return null;
  }
}

export function isStampedDraftKey(key: string): boolean {
  return parseStampedDraftKey(key) !== null;
}

/** Remove an owner stamp when present, returning the raw entry key. */
export function stripDraftKeyOwner(key: string): string {
  return parseStampedDraftKey(key)?.key ?? key;
}

/** The account id recorded as having claimed pre-update ownerless drafts, if any. */
export function stateOwnerlessClaim(state: unknown): string | null {
  if (!isFieldRecord(state)) return null;
  return typeof state.ownerlessClaim === "string" &&
    state.ownerlessClaim.length > 0
    ? state.ownerlessClaim
    : null;
}

export function recordOwnerlessClaim(
  record: PreferenceFieldRecord | null,
): string | null {
  return stateOwnerlessClaim(record?.state);
}

function hasUnstampedEntries(map: PreferenceFieldValue | undefined): boolean {
  if (!isFieldRecord(map)) return false;
  for (const key of Object.keys(map)) {
    if (!isStampedDraftKey(key)) return true;
  }
  return false;
}

/** Whether `state` still holds any unstamped (pre-update) entries for `recordKey`. */
export function stateHasUnstampedDrafts(
  state: unknown,
  recordKey: ClaimableDraftRecordKey,
): boolean {
  if (!isFieldRecord(state)) return false;
  switch (recordKey) {
    case COMPOSER_DRAFTS_KEY: {
      if (
        hasUnstampedEntries(state.drafts) ||
        hasUnstampedEntries(state.pendingSubmittedDraftDeletes) ||
        hasUnstampedEntries(state.draftSlotsByAddress)
      ) {
        return true;
      }
      if (!isFieldRecord(state.canvasByWindow)) return false;
      for (const windowEntries of Object.values(state.canvasByWindow)) {
        if (hasUnstampedEntries(windowEntries)) return true;
      }
      return false;
    }
    case NEW_CONVERSATION_DRAFTS_KEY:
      return (
        hasUnstampedEntries(state.draftPatchesByEpicId) ||
        hasUnstampedEntries(state.draftSlotsByAddress)
      );
    case INTERVIEW_DRAFTS_KEY:
      return hasUnstampedEntries(state.drafts);
  }
}

export function recordHasUnstampedDrafts(
  record: PreferenceFieldRecord | null,
  recordKey: ClaimableDraftRecordKey,
): boolean {
  return stateHasUnstampedDrafts(record?.state, recordKey);
}

const fenceSchema = z.strictObject({
  hostId: z.string(),
  retract: z.boolean(),
});

const segment = z.string().min(1);

/** Each record's draft entries, by the path under `state` each one has. */
const entrySchemas = {
  "traycer-gui-app:composer-drafts-by-task": [
    z.strictObject({
      path: z.tuple([z.literal("drafts"), segment]),
      value: z.string(),
    }),
    z.strictObject({
      path: z.tuple([z.literal("pendingSubmittedDraftDeletes"), segment]),
      value: fenceSchema,
    }),
    z.strictObject({
      path: z.tuple([z.literal("canvasByWindow"), segment, segment]),
      value: z.string(),
    }),
  ],
  [BOT_BOX_DRAFTS_ROUTE_KEY]: [
    z.strictObject({
      path: z.tuple([
        z.literal("accounts"),
        segment,
        z.literal("threadBoxes"),
        segment,
        segment,
      ]),
      value: z.string(),
    }),
  ],
  "traycer-gui-app:new-conversation-drafts": [
    z.strictObject({
      path: z.tuple([z.literal("draftPatchesByEpicId"), segment]),
      value: z.string(),
    }),
  ],
  "traycer-gui-app:interview-drafts-by-task": [
    z.strictObject({
      path: z.tuple([z.literal("drafts"), segment]),
      value: z.string(),
    }),
  ],
} as const satisfies Record<DraftRecordKey, readonly z.ZodType[]>;

const entrySchema = z.union(Object.values(entrySchemas).flat());

/** Drafts at their paths under a record's `state`, each of a shape some draft record has. */
export const draftEntriesSchema = z.array(entrySchema).readonly();

/** One draft at its path under a record's `state`. */
export type DraftEntry = z.infer<typeof entrySchema>;

/** Whether `entry` has one of the shapes `key`'s drafts have. */
export function draftEntryFits(
  key: DraftRecordKey,
  entry: DraftEntry,
): boolean {
  const shapes: readonly z.ZodType[] = entrySchemas[key];
  return shapes.some((shape) => shape.safeParse(entry).success);
}

export const draftEntryOperationSchemas = [
  // Submitted drafts' delete fences moved from a retired draft id to the id
  // the host holds the row under. A fence moves only while it is still at
  // its old id: one a completion removed meanwhile stays removed. A fence
  // already at the new id stays as it is.
  z.strictObject({
    kind: z.literal("draft-fences-move"),
    moves: z
      .array(
        z.strictObject({
          from: z.string().min(1),
          to: z.string().min(1),
          fence: fenceSchema,
        }),
      )
      .readonly(),
  }),
  // Pre-update unstamped rows claimed once by the first admitted account on
  // this computer. If another owner already holds `state.ownerlessClaim`,
  // nothing moves; an unstamped key never replaces a stamped row or a leased
  // slot this owner already holds.
  z.strictObject({
    kind: z.literal("drafts-claim-ownerless"),
    record: z.enum(CLAIMABLE_DRAFT_RECORD_KEYS),
    owner: z.string().min(1),
  }),
] as const;

export type DraftEntryOperation = z.infer<
  (typeof draftEntryOperationSchemas)[number]
>;

/** `record` with the operation applied, or `null` where that changes nothing. */
export function applyDraftEntryOperation(
  record: PreferenceFieldRecord | null,
  operation: DraftEntryOperation,
): PreferenceFieldRecord | null {
  const before = isFieldRecord(record?.state) ? record.state : {};
  const state =
    operation.kind === "draft-fences-move"
      ? withFencesMoved(before, operation.moves)
      : withOwnerlessClaimed(before, operation.record, operation.owner);
  if (state === before) return null;
  return { ...record, state };
}

/**
 * `record` with every entry put where its state held nothing, or `null` where
 * that changes nothing. Applying it again changes nothing more.
 */
export function withMissingDraftEntries(
  record: PreferenceFieldRecord,
  entries: readonly DraftEntry[],
): PreferenceFieldRecord | null {
  const before = isFieldRecord(record.state) ? record.state : {};
  const state = entries.reduce(
    (current, entry) => withMissingEntry(current, entry.path, entry.value),
    before,
  );
  if (state === before) return null;
  return { ...record, state };
}

function withFencesMoved(
  state: PreferenceFieldRecord,
  moves: Extract<DraftEntryOperation, { kind: "draft-fences-move" }>["moves"],
): PreferenceFieldRecord {
  const before = isFieldRecord(state.pendingSubmittedDraftDeletes)
    ? state.pendingSubmittedDraftDeletes
    : {};
  const fences: Record<string, PreferenceFieldValue> = { ...before };
  let moved = false;
  for (const { from, to, fence } of moves) {
    if (!Object.hasOwn(fences, from)) continue;
    delete fences[from];
    if (!Object.hasOwn(fences, to)) fences[to] = fence;
    moved = true;
  }
  return moved ? { ...state, pendingSubmittedDraftDeletes: fences } : state;
}

function claimMapEntries(
  value: PreferenceFieldValue | undefined,
  owner: string,
  blockedStampedKeys: ReadonlySet<string> | null,
): { readonly map: PreferenceFieldRecord; readonly changed: boolean } | null {
  if (!isFieldRecord(value)) return null;
  const next = new Map<string, PreferenceFieldValue>();
  const unstamped: Array<readonly [string, PreferenceFieldValue]> = [];
  for (const [key, entry] of Object.entries(value)) {
    if (isStampedDraftKey(key)) {
      next.set(key, entry);
    } else {
      unstamped.push([key, entry]);
    }
  }
  if (unstamped.length === 0) return { map: value, changed: false };
  for (const [key, entry] of unstamped) {
    const stamped = stampDraftKey(owner, key);
    if (!next.has(stamped) && !blockedStampedKeys?.has(stamped)) {
      next.set(stamped, entry);
    }
  }
  return { map: Object.fromEntries(next), changed: true };
}

function withOwnerlessClaimed(
  state: PreferenceFieldRecord,
  recordKey: ClaimableDraftRecordKey,
  owner: string,
): PreferenceFieldRecord {
  const existingClaim = stateOwnerlessClaim(state);
  if (existingClaim !== null && existingClaim !== owner) return state;

  const stampedLeases = new Set<string>();
  if (isFieldRecord(state.draftSlotsByAddress)) {
    for (const key of Object.keys(state.draftSlotsByAddress)) {
      if (isStampedDraftKey(key)) stampedLeases.add(key);
    }
  }

  let changed = existingClaim !== owner;
  const next: Record<string, PreferenceFieldValue> = {
    ...state,
    ownerlessClaim: owner,
  };

  if (recordKey === COMPOSER_DRAFTS_KEY) {
    const drafts = claimMapEntries(state.drafts, owner, stampedLeases);
    if (drafts?.changed) {
      next.drafts = drafts.map;
      changed = true;
    }
    const fences = claimMapEntries(
      state.pendingSubmittedDraftDeletes,
      owner,
      null,
    );
    if (fences?.changed) {
      next.pendingSubmittedDraftDeletes = fences.map;
      changed = true;
    }
    if (isFieldRecord(state.canvasByWindow)) {
      let canvasChanged = false;
      const nextCanvas = new Map<string, PreferenceFieldValue>();
      for (const [windowId, entries] of Object.entries(state.canvasByWindow)) {
        const claimed = claimMapEntries(entries, owner, stampedLeases);
        if (claimed?.changed) {
          nextCanvas.set(windowId, claimed.map);
          canvasChanged = true;
        } else {
          nextCanvas.set(windowId, entries);
        }
      }
      if (canvasChanged) {
        next.canvasByWindow = Object.fromEntries(nextCanvas);
        changed = true;
      }
    }
    const claimedLeases = claimMapEntries(
      state.draftSlotsByAddress,
      owner,
      null,
    );
    if (claimedLeases?.changed) {
      next.draftSlotsByAddress = claimedLeases.map;
      changed = true;
    }
  } else if (recordKey === NEW_CONVERSATION_DRAFTS_KEY) {
    const patches = claimMapEntries(
      state.draftPatchesByEpicId,
      owner,
      stampedLeases,
    );
    if (patches?.changed) {
      next.draftPatchesByEpicId = patches.map;
      changed = true;
    }
    const claimedLeases = claimMapEntries(
      state.draftSlotsByAddress,
      owner,
      null,
    );
    if (claimedLeases?.changed) {
      next.draftSlotsByAddress = claimedLeases.map;
      changed = true;
    }
  } else {
    const drafts = claimMapEntries(state.drafts, owner, null);
    if (drafts?.changed) {
      next.drafts = drafts.map;
      changed = true;
    }
  }

  return changed ? next : state;
}

function withMissingEntry(
  record: PreferenceFieldRecord,
  path: readonly string[],
  value: DraftEntry["value"],
): PreferenceFieldRecord {
  const [segment, ...rest] = path;
  if (segment === undefined) return record;
  const current: PreferenceFieldValue | undefined = Object.hasOwn(
    record,
    segment,
  )
    ? record[segment]
    : undefined;
  if (rest.length === 0) {
    return current === undefined ? { ...record, [segment]: value } : record;
  }
  if (current !== undefined && !isFieldRecord(current)) return record;
  const inner = current ?? {};
  const next = withMissingEntry(inner, rest, value);
  return next === inner ? record : { ...record, [segment]: next };
}
