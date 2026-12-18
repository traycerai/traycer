import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  epicCreateAbandonedReasonSchema,
  epicCreateIntentBackendKindSchema,
  epicCreateIntentDraftRecoverySchema,
  epicCreateIntentPermissionStateSchema,
  epicCreateIntentRetryReasonSchema,
  epicCreateIntentRetrySchema,
  epicCreateIntentStepSchema,
  epicCreateIntentSummarySchema,
  epicCreateOpeningRefusedCodeSchema,
  epicCreatePreparationFailedCodeSchema,
  epicCreateStoppedReasonSchema,
  epicCreateTaskRefusedCodeSchema,
  isEpicCreateIntentChatCommitted,
  isEpicCreateIntentPreChatPending,
  type EpicCreateAbandonedReason,
  type EpicCreateIntentBackendKind,
  type EpicCreateIntentDraftRecovery,
  type EpicCreateIntentPermissionState,
  type EpicCreateIntentPreChatPendingStep,
  type EpicCreateIntentRetry,
  type EpicCreateIntentRetryReason,
  type EpicCreateIntentStep,
  type EpicCreateIntentSummary,
  type EpicCreateOpeningRefusedCode,
  type EpicCreatePreparationFailedCode,
  type EpicCreateStoppedReason,
  type EpicCreateTaskRefusedCode,
} from "./unary-schemas";

export {
  epicCreateAbandonedReasonSchema,
  epicCreateIntentBackendKindSchema,
  epicCreateIntentDraftRecoverySchema,
  epicCreateIntentPermissionStateSchema,
  epicCreateIntentRetryReasonSchema,
  epicCreateIntentRetrySchema,
  epicCreateIntentStepSchema,
  epicCreateIntentSummarySchema,
  epicCreateOpeningRefusedCodeSchema,
  epicCreatePreparationFailedCodeSchema,
  epicCreateStoppedReasonSchema,
  epicCreateTaskRefusedCodeSchema,
  isEpicCreateIntentChatCommitted,
  isEpicCreateIntentPreChatPending,
  type EpicCreateAbandonedReason,
  type EpicCreateIntentBackendKind,
  type EpicCreateIntentDraftRecovery,
  type EpicCreateIntentPermissionState,
  type EpicCreateIntentPreChatPendingStep,
  type EpicCreateIntentRetry,
  type EpicCreateIntentRetryReason,
  type EpicCreateIntentStep,
  type EpicCreateIntentSummary,
  type EpicCreateOpeningRefusedCode,
  type EpicCreatePreparationFailedCode,
  type EpicCreateStoppedReason,
  type EpicCreateTaskRefusedCode,
};

export const EPIC_CREATE_INTENT_STREAM_METHOD = "epic.create.subscribe";

export const epicCreateIntentOpenRequestSchema = lazySchema(() =>
  z.strictObject({
    intentId: z.string().min(1),
  }),
);
export type EpicCreateIntentOpenRequest = z.infer<
  typeof epicCreateIntentOpenRequestSchema
>;

export const epicCreateIntentServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      hasBinaryPayload: z.literal(false),
      intent: epicCreateIntentSummarySchema,
    }),
    z.object({
      kind: z.literal("transition"),
      hasBinaryPayload: z.literal(false),
      intent: epicCreateIntentSummarySchema,
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type EpicCreateIntentServerFrame = z.infer<
  typeof epicCreateIntentServerFrameSchema
>;

export const epicCreateIntentClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("retry"),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type EpicCreateIntentClientFrame = z.infer<
  typeof epicCreateIntentClientFrameSchema
>;

export const epicCreateIntentSubscribeV10 = defineStreamRpcContract({
  method: EPIC_CREATE_INTENT_STREAM_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: epicCreateIntentOpenRequestSchema,
  serverFrameSchema: epicCreateIntentServerFrameSchema,
  clientFrameSchema: epicCreateIntentClientFrameSchema,
});
