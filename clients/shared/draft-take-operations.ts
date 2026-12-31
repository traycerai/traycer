import { z } from "zod";
import { parseStampedDraftKey } from "./draft-entry-operations";

const id = z.string().min(1).max(256);

/** A draft key's own length, before any owner stamp. */
const DRAFT_KEY_MAX = 1024;
/**
 * `@<encoded account id>/`: an account id is at most 256 UTF-16 units, and
 * `encodeURIComponent` writes at most 9 characters for one.
 */
const OWNER_STAMP_MAX = 9 * 256 + 2;

export const draftTakeAddressSchema = z.strictObject({
  kind: z.enum(["chat-composer", "new-chat"]),
  // The bound is on the key without its owner stamp, so every key a store
  // stamps from an admitted key reads back after a restart.
  key: z
    .string()
    .min(1)
    .max(DRAFT_KEY_MAX + OWNER_STAMP_MAX)
    .refine(
      (key) => (parseStampedDraftKey(key)?.key ?? key).length <= DRAFT_KEY_MAX,
    ),
});

export type DraftTakeAddress = z.infer<typeof draftTakeAddressSchema>;

const sourceFields = {
  address: draftTakeAddressSchema,
  draftId: id,
  // The preference files keep each row as a string, independently of the
  // editor document's nesting depth.
  row: z.string(),
  clearRevision: z.number().int().nonnegative(),
};

export const authoredDraftEditSchema = z.strictObject({
  ...sourceFields,
  before: z.string().optional(),
  editorId: id,
  sequence: z.number().int().positive(),
});

export type AuthoredDraftEdit = z.infer<typeof authoredDraftEditSchema>;

export function authoredDraftEditId(edit: AuthoredDraftEdit): string {
  return `${edit.editorId}:${edit.sequence}`;
}

export const draftTakeSourceSchema = z.strictObject({
  ...sourceFields,
  observedEditId: id.nullable(),
  pendingEdit: authoredDraftEditSchema.optional(),
});

export type DraftTakeSource = z.infer<typeof draftTakeSourceSchema>;

export const draftTakeSchema = z.strictObject({
  address: draftTakeAddressSchema,
  draftId: id,
  freshId: id,
  clearRevision: z.number().int().nonnegative(),
  clearGeneration: z.number().int().nonnegative(),
  submitted: z.string(),
  kept: z.string().nullable(),
});

export type DraftTake = z.infer<typeof draftTakeSchema>;

export function draftTakeRecordKey(address: DraftTakeAddress): string {
  return address.kind === "chat-composer"
    ? "traycer-gui-app:composer-drafts-by-task"
    : "traycer-gui-app:new-conversation-drafts";
}

export function sameDraftTakeAddress(
  left: DraftTakeAddress,
  right: DraftTakeAddress,
): boolean {
  return left.kind === right.kind && left.key === right.key;
}
