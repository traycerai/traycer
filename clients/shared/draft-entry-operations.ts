import { z } from "zod";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "./bot-box-draft-operations";
import {
  isFieldRecord,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
} from "./preference-field-edits";

/** The routed records unsent drafts are kept in on the desktop. */
export const DRAFT_RECORD_KEYS = [
  "traycer-gui-app:composer-drafts-by-task",
  BOT_BOX_DRAFTS_ROUTE_KEY,
  "traycer-gui-app:new-conversation-drafts",
  "traycer-gui-app:interview-drafts-by-task",
] as const;

export type DraftRecordKey = (typeof DRAFT_RECORD_KEYS)[number];

/** The composer drafts' record, where submitted drafts' delete fences are kept. */
const COMPOSER_DRAFTS_KEY = DRAFT_RECORD_KEYS[0];

const fenceSchema = z.strictObject({
  hostId: z.string(),
  retract: z.boolean(),
});

/** The deepest draft entry: a bot box, `accounts.<id>.threadBoxes.<bot>.<key>`. */
const MAX_ENTRY_DEPTH = 5;

export const draftEntryOperationSchemas = [
  // Drafts found in Local Storage after the record took over (a build that
  // kept them there wrote them since), each put at its path under `state`
  // only where the record holds nothing: a draft the record holds stays.
  z.strictObject({
    kind: z.literal("draft-entries-adopt"),
    key: z.enum(DRAFT_RECORD_KEYS),
    entries: z
      .array(
        z.strictObject({
          path: z.array(z.string().min(1)).min(1).max(MAX_ENTRY_DEPTH),
          // A serialized draft, or a submitted draft's delete fence.
          value: z.union([z.string(), fenceSchema]),
        }),
      )
      .readonly(),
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

/** One draft at its path under a record's `state`. */
export type DraftEntry = Extract<
  DraftEntryOperation,
  { kind: "draft-entries-adopt" }
>["entries"][number];

/** The routed record the operation changes. */
export function draftEntryOperationKey(
  operation: DraftEntryOperation,
): DraftRecordKey {
  return operation.kind === "draft-entries-adopt"
    ? operation.key
    : COMPOSER_DRAFTS_KEY;
}

/**
 * `record` with every entry the operation names put where its state held
 * nothing, or `null` where that changes nothing. Applying it again changes
 * nothing more.
 */
export function applyDraftEntryOperation(
  record: PreferenceFieldRecord | null,
  operation: DraftEntryOperation,
): PreferenceFieldRecord | null {
  const before = isFieldRecord(record?.state) ? record.state : {};
  const state =
    operation.kind === "draft-entries-adopt"
      ? operation.entries.reduce(
          (current, entry) =>
            withMissingEntry(current, entry.path, entry.value),
          before,
        )
      : withFencesMoved(before, operation.moves);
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
