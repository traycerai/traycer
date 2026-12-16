import { z } from "zod";
import { chatDraftAddressFromKey } from "./chat-draft-address";
import { parseMirroredDraftRow } from "./landing-send-operations";
import { persistedComposerDraftId } from "./legacy-composer-draft-id";
import {
  applyPreferenceFieldEdits,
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
  accountId: z.string().min(1).optional(),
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
  // Main checks the source before committing the detach and its host receipt.
  z.strictObject({
    kind: z.literal("composer-detach"),
    accountId: z.string().min(1),
    key: z.string().min(1),
    observed: z.string(),
    destination: z
      .strictObject({
        key: z.string().min(1),
        draftId: z.string().min(1).nullable(),
      })
      .nullable(),
    pendingEditId: z.string().nullable(),
    windowId: z.string().nullable(),
    hostId: z.string().min(1).nullable(),
  }),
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
    operation.kind === "composer-detach"
      ? withoutObservedSource(before, operation)
      : withFencesMoved(before, operation.moves);
  if (state === before) return null;
  return { ...record, state };
}

// While main waits for disk, a projection can already contain fresh
// typing at the same address. Replay the clear only over its own source.
function withoutObservedSource(
  state: PreferenceFieldRecord,
  operation: Extract<DraftEntryOperation, { kind: "composer-detach" }>,
): PreferenceFieldRecord {
  const { key, pendingEditId } = operation;
  const address = chatDraftAddressFromKey(key);
  if (address === null || !isFieldRecord(state.drafts)) return state;
  const current = parseMirroredDraftRow(state.drafts[key]);
  const observed = parseMirroredDraftRow(operation.observed);
  if (current === null || observed === null) return state;
  const admitted =
    pendingEditId !== null && current.draftEditId === pendingEditId;
  if (
    !admitted &&
    (persistedComposerDraftId(current, address.chatId) !== observed.draftId ||
      (current.draftEditId ?? null) !== (observed.draftEditId ?? null))
  )
    return state;
  if ((current.revision ?? 0) !== observed.revision) return state;
  return applyPreferenceFieldEdits(state, [
    { kind: "delete", path: ["drafts", key] },
  ]);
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
    // The stored receipt may have gained an account since this window read it.
    const source = fences[from];
    delete fences[from];
    if (!Object.hasOwn(fences, to)) fences[to] = source ?? fence;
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
