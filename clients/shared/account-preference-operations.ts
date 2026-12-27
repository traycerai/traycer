import { z } from "zod";
import type { PreferenceOperation } from "./preference-field-edits";
import { chatRunSettingsSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  worktreeEntryScriptsSchema,
  worktreeFolderIntentSchema,
  worktreeIntentSchema,
} from "@traycer/protocol/host/worktree-schemas";

const hostId = z.string();
const updatedAt = z.number();
/** A serialized `WorktreeStagingKey`. */
const slot = z.string();
const removedBranches = z
  .array(
    z.strictObject({
      branch: z.string(),
      repoIdentifier: z
        .strictObject({ owner: z.string(), repo: z.string() })
        .nullable(),
    }),
  )
  .readonly();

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
    // A first edit may arrive before an earlier pick is visible in this window.
    onlyIfMissing: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("run-release-draft-profile"),
    draftKey: z.string().min(1),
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
    kind: z.literal("harness-explicit-profile"),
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
    branches: removedBranches,
  }),
  // Worktree staging: the pending pick for each persistable staging slot.
  z.strictObject({
    kind: z.literal("staging-merge"),
    slot,
    entries: z.array(worktreeFolderIntentSchema).readonly(),
    onlyMissing: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("staging-set"),
    slot,
    intent: worktreeIntentSchema.nullable(),
  }),
  // Applies only while the slot still holds `expected` under
  // `expectedConsumeId`; otherwise refused.
  z.strictObject({
    kind: z.literal("staging-guarded-set"),
    slot,
    expected: worktreeIntentSchema.nullable(),
    expectedConsumeId: z.string().nullable(),
    intent: worktreeIntentSchema.nullable(),
    consumeId: z.string().nullable(),
  }),
  // A window following the app-wide host lets go of the landing slot it
  // showed on the host it left: applied as `staging-guarded-set` to null,
  // unless main finds another window still showing that draft on that host.
  z.strictObject({
    kind: z.literal("staging-release-observed"),
    slot,
    expected: worktreeIntentSchema.nullable(),
    expectedConsumeId: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal("staging-remove-entry"),
    slot,
    workspacePath: z.string(),
  }),
  z.strictObject({
    kind: z.literal("staging-branch"),
    slot,
    workspacePath: z.string(),
    name: z.string(),
    retryIdentity: z.string(),
  }),
  z.strictObject({
    kind: z.literal("staging-scripts"),
    slot,
    workspacePath: z.string(),
    scripts: worktreeEntryScriptsSchema.nullable(),
  }),
  z.strictObject({
    kind: z.literal("staging-restamp-primary"),
    slot,
    primaryPath: z.string(),
  }),
  // Every host's copy of one slot identity (the host segment blanked).
  z.strictObject({
    kind: z.literal("staging-clear-hosts"),
    identity: z.string(),
  }),
  z.strictObject({
    kind: z.literal("staging-move-hosts"),
    from: z.string(),
    to: slot,
  }),
  z.strictObject({
    kind: z.literal("staging-purge"),
    hostId,
    paths: z.array(z.string()).readonly(),
    branches: removedBranches,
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
  if (operation.kind.startsWith("staging-")) return "worktree-intent-staging";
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
