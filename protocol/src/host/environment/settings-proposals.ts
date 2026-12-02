// No host commits a setting: a host saves at once and proposes the item to authn
// on its own token, where it is held, and the app that made the edit applies the
// hold. No receipt carries a hold id or a value.
import { z } from "zod";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  environmentItemKindSchema,
  environmentOsSchema,
} from "@traycer/protocol/host/environment-schemas";
import { settingsShownCopySchema } from "@traycer/protocol/host/environment/settings-shown-copy";

export type SettingValue =
  | string
  | number
  | boolean
  | null
  | SettingValue[]
  | { [key: string]: SettingValue };

// `z.json()` spelled out member for member: its cycle runs through a const a
// `lazySchema` stand-in cannot carry.
export const settingValueSchema: z.ZodType<SettingValue, SettingValue> =
  lazySchema(() =>
    z.lazy(() =>
      z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.null(),
        z.array(settingValueSchema),
        z.record(z.string(), settingValueSchema),
      ]),
    ),
  );

export const SETTINGS_PROPOSAL_OPERATIONS = ["put", "delete"] as const;
export const settingsProposalOperationSchema = lazySchema(() =>
  z.enum(SETTINGS_PROPOSAL_OPERATIONS),
);
export type SettingsProposalOperation = z.infer<
  typeof settingsProposalOperationSchema
>;

/** `refused`: the save itself stood and is in force on this computer only; no hold will match. */
export const SETTINGS_PROPOSAL_STATES = [
  "queued",
  "proposed",
  "refused",
] as const;

/** A newer host may name a reason outside this list; it reads as `unrecognised`. */
export const SETTINGS_PROPOSAL_REFUSAL_REASONS = [
  "not_bound",
  "too_large",
  "invalid",
  "not_allowed",
] as const;
export type SettingsProposalRefusalReason =
  (typeof SETTINGS_PROPOSAL_REFUSAL_REASONS)[number];

const knownRefusalReasonSchema = lazySchema(() =>
  z.enum(SETTINGS_PROPOSAL_REFUSAL_REASONS),
);

/** The wire field: any non-empty string, so a newer reason never fails a parse. */
export const settingsProposalRefusalReasonSchema = lazySchema(() =>
  z.string().min(1),
);

/** A refusal reason as this client reads it; `unrecognised` comes from a newer host. */
export function readSettingsProposalRefusalReason(
  reason: string,
): SettingsProposalRefusalReason | "unrecognised" {
  const parsed = knownRefusalReasonSchema.safeParse(reason);
  return parsed.success ? parsed.data : "unrecognised";
}

const receiptFields = {
  /** The same id for every retry, so authn answers a replay with the same hold. */
  proposalId: lazySchema(() => z.uuid()),
  environmentId: lazySchema(() => z.string().min(1)),
  hostId: lazySchema(() => z.string().min(1)),
  /** A hold proposed under an earlier generation is not this owner's. */
  sharingGeneration: lazySchema(() => z.number().int().nonnegative()),
  kind: environmentItemKindSchema,
  key: lazySchema(() => z.string().min(1).max(3072)),
  /** Null for a kind with no per-OS rows, as authn's item routes write it. */
  os: lazySchema(() => environmentOsSchema.nullable()),
  operation: settingsProposalOperationSchema,
} as const;

/** Every field but `state` is fixed when the save is made. */
export const settingsProposalReceiptSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ ...receiptFields, state: z.literal("queued") }),
    z.object({ ...receiptFields, state: z.literal("proposed") }),
    z.object({
      ...receiptFields,
      state: z.literal("refused"),
      reason: settingsProposalRefusalReasonSchema,
    }),
  ]),
);
export type SettingsProposalReceipt = z.infer<
  typeof settingsProposalReceiptSchema
>;

const environmentProposalSchemaV10 = lazySchema(() =>
  z.object({
    proposal: settingsProposalReceiptSchema,
    localOverride: z.boolean(),
    deliveredRevision: z.number().int().nonnegative().nullable(),
  }),
);

/**
 * `deliveredRevision` and `copyRevision` are fixed when the edit was made: the
 * revision of the row the save was made over, and of the computer's copy it
 * was in (`settings-shown-copy.ts`). An app applies a save from an editor that
 * could not read the service against that row only when the copy is the one
 * the editor was shown.
 */
export const environmentProposalSchema = lazySchema(() =>
  environmentProposalSchemaV10.extend({
    copyRevision: settingsShownCopySchema(),
  }),
);
export type EnvironmentProposal = z.infer<typeof environmentProposalSchema>;

export const environmentProposalsRequestSchema = lazySchema(() => z.object({}));
export type EnvironmentProposalsRequest = z.infer<
  typeof environmentProposalsRequestSchema
>;

export const environmentProposalsResponseSchema = lazySchema(() =>
  z.object({ proposals: z.array(environmentProposalSchema) }),
);
export type EnvironmentProposalsResponse = z.infer<
  typeof environmentProposalsResponseSchema
>;

export const environmentProposalsV10 = defineRpcContract({
  method: "environment.proposals",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentProposalsRequestSchema,
  responseSchema: lazySchema(() =>
    z.object({ proposals: z.array(environmentProposalSchemaV10) }),
  ),
});

export const environmentProposalsV11 = defineRpcContract({
  method: "environment.proposals",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: environmentProposalsRequestSchema,
  responseSchema: environmentProposalsResponseSchema,
});

/** An older computer's receipt names no copy, so no save is applied from it by itself. */
export const environmentProposalsUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentProposalsV10,
  typeof environmentProposalsV11
>({
  from: environmentProposalsV10.schemaVersion,
  to: environmentProposalsV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    proposals: response.proposals.map((listed) => ({
      ...listed,
      copyRevision: null,
    })),
  }),
});
