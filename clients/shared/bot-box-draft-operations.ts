import { z } from "zod";
import {
  isFieldRecord,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
} from "./preference-field-edits";

/**
 * The routed record every account's bot box drafts are kept in on the
 * desktop: `{ version, state: { accounts: { [accountId]: { threadBoxes:
 * { [botId]: { [key]: box } } } } } }`, each box its draft serialized as JSON.
 * A draft is kept whatever its document's shape: the record's own nesting
 * stays shallow, and only the window reads a box's insides. Device-wide, so
 * signing out leaves an account's drafts for when it signs in again. Written
 * only by the operations below, which the main process applies to the record
 * as it stands.
 */
export const BOT_BOX_DRAFTS_ROUTE_KEY =
  "traycer-gui-app:bot-box-drafts-by-account";

/** The route's file in `<userData>/desktop-state/`. */
export const BOT_BOX_DRAFTS_ROUTE_FILE = "bot-box-drafts-by-account";

const replyTargetSchema = z.strictObject({
  messageId: z.string(),
  author: z.string(),
  line: z.string().nullable(),
});

/** A box's draft as the record keeps it: serialized by the window that wrote it. */
const storedBoxSchema = z.string();

const account = z.string().min(1);
const botId = z.string().min(1);
const key = z.string().min(1);

export const botBoxDraftOperationSchemas = [
  // One window's write of the boxes it changed, as one step: every box of
  // each bot in `forgetBots` goes, then each of `boxes` is put (`next`, or
  // taken out for `null`). A box whose `when` is `stored` is put only while
  // it is stored exactly as that draft: one this window wrote before without
  // an image it was still storing, which another window may have written
  // over since. Every other box of the account stays as stored.
  z.strictObject({
    kind: z.literal("bot-box-write"),
    account,
    forgetBots: z.array(botId).readonly(),
    boxes: z
      .array(
        z.strictObject({
          botId,
          key,
          next: storedBoxSchema.nullable(),
          when: z.discriminatedUnion("kind", [
            z.strictObject({ kind: z.literal("always") }),
            z.strictObject({
              kind: z.literal("stored"),
              draft: storedBoxSchema,
            }),
          ]),
        }),
      )
      .readonly(),
  }),
  // The reply chosen for a box that is stored, its text and images left as
  // stored; nothing where no box is, so a reply never makes a box out of
  // nothing.
  z.strictObject({
    kind: z.literal("bot-box-reply"),
    account,
    botId,
    key,
    replyTo: replyTargetSchema.nullable(),
  }),
] as const;

export type BotBoxDraftOperation = z.infer<
  (typeof botBoxDraftOperationSchemas)[number]
>;

type ThreadBoxes = Record<string, Record<string, PreferenceFieldValue>>;

/**
 * `record` with `operation` applied, or `null` where that changes nothing.
 * Applying an operation to its own result changes nothing more, so a resend
 * whose first answer was lost leaves the record as the first send did.
 */
export function applyBotBoxDraftOperation(
  record: PreferenceFieldRecord | null,
  operation: BotBoxDraftOperation,
): PreferenceFieldRecord | null {
  const state = fieldRecord(record?.state);
  const accounts = fieldRecord(state.accounts);
  const stored = fieldRecord(accounts[operation.account]);
  const before = threadBoxesOf(stored.threadBoxes);
  const after =
    operation.kind === "bot-box-write"
      ? written(before, operation)
      : replied(before, operation);
  if (sameJson(before, after)) return null;
  const nextAccounts: Record<string, PreferenceFieldValue> = { ...accounts };
  if (Object.keys(after).length === 0) delete nextAccounts[operation.account];
  else nextAccounts[operation.account] = { ...stored, threadBoxes: after };
  return {
    ...record,
    version: typeof record?.version === "number" ? record.version : 0,
    state: { ...state, accounts: nextAccounts },
  };
}

function written(
  before: ThreadBoxes,
  operation: Extract<BotBoxDraftOperation, { kind: "bot-box-write" }>,
): ThreadBoxes {
  const after: ThreadBoxes = { ...before };
  for (const forgotten of operation.forgetBots) delete after[forgotten];
  for (const box of operation.boxes) {
    const current = after[box.botId]?.[box.key];
    if (box.when.kind === "stored" && current !== box.when.draft) {
      continue;
    }
    const byKey = { ...after[box.botId] };
    if (box.next === null) delete byKey[box.key];
    else byKey[box.key] = box.next;
    if (Object.keys(byKey).length === 0) delete after[box.botId];
    else after[box.botId] = byKey;
  }
  return after;
}

function replied(
  before: ThreadBoxes,
  operation: Extract<BotBoxDraftOperation, { kind: "bot-box-reply" }>,
): ThreadBoxes {
  const current = before[operation.botId]?.[operation.key];
  const box = typeof current === "string" ? parsedBox(current) : null;
  if (box === null) return before;
  return {
    ...before,
    [operation.botId]: {
      ...before[operation.botId],
      [operation.key]: JSON.stringify({ ...box, replyTo: operation.replyTo }),
    },
  };
}

/** A stored box's draft, `null` where it does not read as one. */
function parsedBox(stored: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(stored);
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? { ...parsed }
      : null;
  } catch {
    return null;
  }
}

function threadBoxesOf(value: PreferenceFieldValue | undefined): ThreadBoxes {
  const byBot: ThreadBoxes = {};
  for (const [bot, byKey] of Object.entries(fieldRecord(value))) {
    if (isFieldRecord(byKey)) byBot[bot] = { ...byKey };
  }
  return byBot;
}

function fieldRecord(
  value: PreferenceFieldValue | undefined,
): PreferenceFieldRecord {
  return isFieldRecord(value) ? value : {};
}

/** Equal as JSON, whatever order an object's keys were written in. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameJson(item, b[index]))
    );
  }
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  const aKeys = Object.keys(a);
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every(
      (field) =>
        Object.hasOwn(b, field) &&
        sameJson(Reflect.get(a, field), Reflect.get(b, field)),
    )
  );
}
