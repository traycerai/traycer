import { z } from "zod";
import {
  chatDraftAddressFromKey,
  scopedComposerDraftKey,
  splitComposerDraftStorageKey,
} from "./chat-draft-address";
import { persistedComposerDraftId } from "./legacy-composer-draft-id";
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

const fenceSchema = z.strictObject({
  hostId: z.string(),
  retract: z.boolean(),
  accountId: z.string().min(1).optional(),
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
  z.strictObject({ kind: z.literal("composer-drafts-scope") }),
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
    operation.kind === "composer-drafts-scope"
      ? scopeComposerDraftRows(before)
      : withFencesMoved(before, operation.moves);
  if (state === before) return null;
  return { ...record, state };
}

function storedComposerRow(
  value: PreferenceFieldValue | undefined,
): PreferenceFieldRecord | null {
  let row: unknown = value;
  if (typeof row === "string") {
    try {
      row = JSON.parse(row);
    } catch {
      return null;
    }
  }
  return isFieldRecord(row) ? row : null;
}

function storedComposerOwner(value: PreferenceFieldValue): string | null {
  const owner = storedComposerRow(value)?.accountId;
  return typeof owner === "string" && owner.length > 0 ? owner : null;
}

/** The exact legacy row offered to the window before a scoped draft exists. */
export function unownedLegacyComposerRow(
  record: PreferenceFieldRecord | null,
  scopedKey: string,
): string | undefined {
  const state = record?.state;
  if (!isFieldRecord(state) || !isFieldRecord(state.drafts)) return undefined;
  const { accountId, key } = splitComposerDraftStorageKey(scopedKey);
  if (accountId === null || Object.hasOwn(state.drafts, scopedKey))
    return undefined;
  const raw = state.drafts[key];
  const row = storedComposerRow(raw);
  if (row === null || (row.accountId !== undefined && row.accountId !== null))
    return undefined;
  return typeof raw === "string" ? raw : JSON.stringify(row);
}

/** Move the observed row and its sidecars, or verify this account already claimed it. */
export function claimLegacyComposerRow(
  record: PreferenceFieldRecord | null,
  scopedKey: string,
  expected: string,
): PreferenceFieldRecord | null {
  const state = record?.state;
  if (record === null || !isFieldRecord(state) || !isFieldRecord(state.drafts))
    return null;
  const { accountId, key } = splitComposerDraftStorageKey(scopedKey);
  const address = chatDraftAddressFromKey(key);
  if (
    accountId === null ||
    address === null ||
    scopedComposerDraftKey(accountId, key) !== scopedKey
  )
    return null;
  const legacy = storedComposerRow(expected);
  if (
    legacy === null ||
    (legacy.accountId !== undefined && legacy.accountId !== null)
  )
    return null;
  const scoped = storedComposerRow(state.drafts[scopedKey]);
  if (scoped !== null) {
    const id = persistedComposerDraftId(legacy, address.chatId);
    return id !== null &&
      !Object.hasOwn(state.drafts, key) &&
      persistedComposerDraftId(scoped, address.chatId) === id
      ? record
      : null;
  }
  if (unownedLegacyComposerRow(record, scopedKey) !== expected) return null;
  return {
    ...record,
    state: moveComposerDraftRows(
      state,
      state.drafts,
      new Map([[key, scopedKey]]),
    ),
  };
}

/** Move or discard a legacy row whose exact bytes were proven by a restore receipt. */
export function settleReceiptedLegacyComposerRow(
  record: PreferenceFieldRecord,
  scopedKey: string,
  expected: string,
  replacement: string | null,
  leaseMove: "move" | "drop" | "leave",
): PreferenceFieldRecord | null {
  const state = record.state;
  if (!isFieldRecord(state) || !isFieldRecord(state.drafts)) return null;
  const { key } = splitComposerDraftStorageKey(scopedKey);
  if (state.drafts[key] !== expected) return null;
  const moves = new Map([[key, replacement === null ? null : scopedKey]]);
  const moved = moveComposerDraftRows(state, state.drafts, moves);
  const drafts = { ...state.drafts };
  delete drafts[key];
  if (replacement !== null) drafts[scopedKey] = replacement;
  const leases = state.draftSlotsByAddress;
  return {
    ...record,
    state: {
      ...moved,
      drafts,
      ...(isFieldRecord(leases)
        ? {
            draftSlotsByAddress:
              leaseMove === "leave"
                ? leases
                : moveComposerEntries(
                    leases,
                    new Map([[key, leaseMove === "move" ? scopedKey : null]]),
                  ),
          }
        : {}),
    },
  };
}

export function composerDraftScopeMoves(
  drafts: PreferenceFieldRecord,
): ReadonlyMap<string, string> {
  const moves = new Map<string, string>();
  // The old canonical entry took precedence over an older parked copy.
  const keys = Object.keys(drafts);
  for (const from of [
    ...keys.filter((key) => !key.startsWith("acct\u0000")),
    ...keys.filter((key) => key.startsWith("acct\u0000")),
  ]) {
    const row = drafts[from];
    const parsed = splitComposerDraftStorageKey(from);
    if (chatDraftAddressFromKey(parsed.key) === null) continue;
    const owner = parsed.accountId ?? storedComposerOwner(row);
    if (owner === null) continue;
    const to = scopedComposerDraftKey(owner, parsed.key);
    if (to === from) continue;
    moves.set(from, to);
  }
  return moves;
}

function scopeComposerDraftRows(
  state: PreferenceFieldRecord,
): PreferenceFieldRecord {
  if (!isFieldRecord(state.drafts)) return state;
  const moves = composerDraftScopeMoves(state.drafts);
  return moves.size === 0
    ? state
    : moveComposerDraftRows(state, state.drafts, moves);
}

function moveComposerDraftRows(
  state: PreferenceFieldRecord,
  drafts: PreferenceFieldRecord,
  moves: ReadonlyMap<string, string | null>,
): PreferenceFieldRecord {
  const next: Record<string, PreferenceFieldValue> = {
    ...state,
    drafts: moveComposerEntries(drafts, moves),
  };
  if (isFieldRecord(state.draftSlotsByAddress)) {
    next.draftSlotsByAddress = moveComposerEntries(
      state.draftSlotsByAddress,
      moves,
    );
  }
  if (isFieldRecord(state.canvasByWindow)) {
    next.canvasByWindow = Object.fromEntries(
      Object.entries(state.canvasByWindow).map(([id, annotations]) => [
        id,
        isFieldRecord(annotations)
          ? moveComposerEntries(annotations, moves)
          : annotations,
      ]),
    );
  }
  return next;
}

export function moveComposerEntries<Entry>(
  entries: Readonly<Record<string, Entry>>,
  moves: ReadonlyMap<string, string | null>,
): Record<string, Entry> {
  const next = { ...entries };
  for (const [from, to] of moves) {
    if (!Object.hasOwn(entries, from)) continue;
    if (to !== null && !Object.hasOwn(next, to)) next[to] = entries[from];
    delete next[from];
  }
  return next;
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
