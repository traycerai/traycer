import {
  triggerProposalInputSchema,
  triggerProposalRuleSchema,
} from "@traycer/protocol/environment/connector-bindings";
import { z } from "zod";
import { triggerInstallSnapshotSchema } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const connectorProposalStampSchema = lazySchema(() =>
  z.object({
    catalogueId: z.string().min(1).max(128),
    reason: z.string().min(1).max(300),
    dismissed: z.boolean(),
  }),
);

export type ConnectorProposalStamp = z.infer<
  typeof connectorProposalStampSchema
>;

/** The proposal reference is the host-minted block id. Only dismissal is stored here. */
export const triggerProposalStampSchema = lazySchema(() =>
  z.object({
    ...triggerProposalInputSchema.shape,
    installSnapshot: triggerInstallSnapshotSchema,
    dismissed: z.boolean(),
    /** Who gets the events once allowed: `"bot"`, or the id of one of its agents. */
    to: z.string().min(1).max(255).optional().catch(undefined),
    /**
     * Why a person has to answer: they paused or removed this trigger before,
     * or the bot may not set up triggers in this service by itself yet. Not
     * on a waiting card: `deferredTriggerProposalStampSchema` is strict, and
     * an older app could no longer read the block.
     */
    heldBecause: z
      .enum(["paused", "turned_down", "allow"])
      .optional()
      .catch(undefined),
  }),
);
export type TriggerProposalStamp = z.infer<typeof triggerProposalStampSchema>;

export const deferredTriggerProposalStampSchema = lazySchema(() =>
  z.strictObject({
    ...triggerProposalRuleSchema.shape,
    reason: triggerProposalInputSchema.shape.reason,
    state: z.enum(["waiting", "disconnected", "unavailable", "dismissed"]),
  }),
);
export type DeferredTriggerProposalStamp = z.infer<
  typeof deferredTriggerProposalStampSchema
>;

const connectorLineText = lazySchema(() => z.string().min(1).max(1_000));
const connectorLineId = lazySchema(() => z.string().min(1).max(255));
const connectorLineUrl = lazySchema(() =>
  z.url({ protocol: /^https$/ }).max(2_048),
);

/**
 * A quiet line under what the bot wrote: what changed about one of its
 * services. The host stamps it on the call or prompt that caused it. The words
 * of `line` come from the server and are never the agent's.
 */
export const connectorLineSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    /** The bot listens to this trigger now. */
    z.object({
      kind: z.literal("watching"),
      provider: connectorLineId,
      bindingId: connectorLineId,
      line: connectorLineText,
    }),
    /** This service's events go to someone else now, named by `receiver`. */
    z.object({
      kind: z.literal("receiver"),
      provider: connectorLineId,
      receiver: connectorLineText,
    }),
    /** How a change the bot made in the service ended. */
    z.object({
      kind: z.literal("changed"),
      provider: connectorLineId,
      outcome: z.enum(["done", "declined", "failed", "unknown"]),
      line: connectorLineText,
      /** What was changed, in the service. */
      url: connectorLineUrl.nullable(),
      /** The action the bot may now do without asking, when it may. */
      always: connectorLineId.nullable(),
    }),
  ]),
);
export type ConnectorLine = z.infer<typeof connectorLineSchema>;
/** A line this build doesn't know is no line, and never costs its block. */
export const connectorLineStampSchema = lazySchema(() =>
  connectorLineSchema.optional().catch(undefined),
);

/**
 * The change in a service that a permission request asks about. The words come
 * from the server. Allow covers this one change; `always` is the action an app
 * may allow for good, with its button's words.
 */
export const connectorChangeSchema = lazySchema(() =>
  z.object({
    provider: connectorLineId,
    /** Such as "Resolve this issue in Sentry?" */
    question: connectorLineText,
    /** What it is about, such as "CHECKOUT-42 · checkout-web". */
    subject: connectorLineText,
    url: connectorLineUrl.nullable(),
    always: z
      .object({ action: connectorLineId, label: connectorLineText })
      .nullable(),
  }),
);
export type ConnectorChange = z.infer<typeof connectorChangeSchema>;
/** A change this build can't read leaves an ordinary permission request. */
export const connectorChangeStampSchema = lazySchema(() =>
  connectorChangeSchema.optional().catch(undefined),
);

// A waiting card is a standalone host completion. A second payload could
// displace it in one view while leaving it actionable in another.
export function canCarryDeferredTrigger(
  value: Record<string, unknown>,
): boolean {
  return (
    value.triggerProposal === undefined &&
    value.connectorProposal === undefined &&
    value.skillChange === undefined &&
    value.sandboxSetupProposal === undefined &&
    value.agentMessageSend == null &&
    value.agentMessageReceipt == null &&
    value.agentMessageDelivery == null &&
    value.botSendReceipt == null &&
    value.request == null &&
    value.taskTodoItems == null &&
    value.backgroundOutput == null &&
    value.backgroundTask !== true &&
    (value.imageResults === undefined ||
      (Array.isArray(value.imageResults) && value.imageResults.length === 0)) &&
    value.artifact == null &&
    value.mcpApp == null &&
    value.managedCommand == null &&
    value.sandbox == null &&
    value.feedbackDraft == null &&
    value.feedbackDraftOrigin === undefined &&
    value.nextSteps === undefined &&
    value.externalReply === undefined &&
    value.quotedPersonMessage === undefined &&
    value.personReaction === undefined &&
    value.connectorLine === undefined &&
    value.answersEvent === undefined
  );
}
