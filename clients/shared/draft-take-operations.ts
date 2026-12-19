import { z } from "zod";

const id = z.string().min(1).max(256);

export const draftTakeAddressSchema = z.strictObject({
  kind: z.enum(["chat-composer", "new-chat"]),
  key: z.string().min(1).max(1024),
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
  editorId: id,
  sequence: z.number().int().positive(),
  legacyComposerRow: z.string().optional(),
});

export type AuthoredDraftEdit = z.infer<typeof authoredDraftEditSchema>;

export function authoredDraftEditId(edit: AuthoredDraftEdit): string {
  return `${edit.editorId}:${edit.sequence}`;
}

export const draftTakeSourceSchema = z.strictObject({
  ...sourceFields,
  observedEditId: id.nullable(),
  pendingEdit: authoredDraftEditSchema.optional(),
  legacyComposerRow: z.string().optional(),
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
  legacyComposerRow: z.string().optional(),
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
