import { z } from "zod";
import type { PreferenceOperation } from "./preference-field-edits";
import { chatRunSettingsSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  worktreeFolderIntentSchema,
  worktreeIntentSchema,
} from "@traycer/protocol/host/worktree-schemas";

const hostId = z.string();
const updatedAt = z.number();

export const accountPreferenceOperationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("pin-set"),
    surfaceKey: z.string(),
    hostId: hostId.nullable(),
  }),
  z.strictObject({
    kind: z.literal("pin-latch"),
    surfaceKey: z.string(),
    hostId,
  }),
  z.strictObject({
    kind: z.literal("pin-move"),
    fromKey: z.string(),
    toKey: z.string(),
    hostId,
  }),
  z.strictObject({ kind: z.literal("pin-prune"), hostId }),
  z.strictObject({
    kind: z.literal("run-global"),
    hostId,
    settings: chatRunSettingsSchema,
  }),
  z.strictObject({
    kind: z.literal("run-epic"),
    hostId,
    epicId: z.string(),
    settings: chatRunSettingsSchema,
    updatedAt,
  }),
  z.strictObject({
    kind: z.literal("run-draft"),
    draftKey: z.string().min(1),
    settings: chatRunSettingsSchema,
    followsDefault: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("run-clear"),
    hostId: hostId.nullable(),
    epicIds: z.array(z.string()).readonly(),
  }),
  z.strictObject({
    kind: z.literal("harness-profile"),
    hostId,
    harnessId: z.string(),
    profileId: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal("harness-model"),
    hostId,
    settings: chatRunSettingsSchema,
    updatedAt,
  }),
  z.strictObject({
    kind: z.literal("worktree-folder"),
    hostId,
    intent: worktreeFolderIntentSchema,
    updatedAt,
  }),
  z.strictObject({
    kind: z.literal("worktree-epic"),
    hostId,
    epicId: z.string(),
    intent: worktreeIntentSchema,
    updatedAt,
  }),
  z.strictObject({
    kind: z.literal("worktree-clear-epics"),
    epicIds: z.array(z.string()).readonly(),
  }),
  z.strictObject({
    kind: z.literal("worktree-purge"),
    hostId,
    paths: z.array(z.string()).readonly(),
    branches: z
      .array(
        z.strictObject({
          branch: z.string(),
          repoIdentifier: z
            .strictObject({ owner: z.string(), repo: z.string() })
            .nullable(),
        }),
      )
      .readonly(),
  }),
]);

export type AccountPreferenceOperation = z.infer<
  typeof accountPreferenceOperationSchema
>;

export function accountPreferenceOperationRoute(
  operation: AccountPreferenceOperation,
): string {
  if (operation.kind.startsWith("pin-")) return "surface-host-selection";
  if (operation.kind.startsWith("run-")) return "composer-run-settings";
  if (operation.kind.startsWith("harness-")) return "composer-harness-memory";
  return "worktree-intent-memory";
}

const ACCOUNT_OPERATION_KINDS: ReadonlySet<string> = new Set(
  accountPreferenceOperationSchema.options.map(
    (option) => option.shape.kind.value,
  ),
);

export function isAccountPreferenceOperation(
  operation: PreferenceOperation,
): operation is AccountPreferenceOperation {
  return ACCOUNT_OPERATION_KINDS.has(operation.kind);
}
