import {
  connectorBindingSchema,
  triggerProposalInputSchema,
  triggerProposalRuleSchema,
} from "@traycer/protocol/environment/connector-bindings";
import { z } from "zod";
import { triggerInstallSnapshotSchema } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorReceiverSchema } from "@traycer/protocol/persistence/epic/outside-conversation";

export const connectorProposalStampSchema = lazySchema(() =>
  z.object({
    catalogueId: z.string().min(1).max(128),
    reason: z.string().min(1).max(300),
    dismissed: z.boolean(),
    /**
     * The service is connected, and the proposal is to connect it again for
     * more than its connection may do: `notes`, to add notes in PagerDuty.
     */
    purpose: z.enum(["notes"]).optional().catch(undefined),
    /**
     * The proposal is to add this bot itself to the service, so the card is the
     * bot's row there. `asked` until the bot is in it; `added` keeps the name
     * as people see it there ("@Reviewer" in Slack) and the link that opens it,
     * for the closed card. Absent: a proposal to connect the service.
     */
    channel: z
      .object({
        state: z.enum(["asked", "added"]),
        name: z.string().nullable(),
        url: z.string().nullable(),
        /**
         * The Discord server the bot asks to join. Absent: none is connected
         * yet, and the person picks one on Discord's page.
         */
        server: z
          .object({
            id: z.string().min(1).max(32),
            name: z.string().min(1).max(100),
          })
          .optional()
          .catch(undefined),
      })
      .optional()
      .catch(undefined),
    /**
     * The proposal is to add the bot to one place in a service it is in
     * already: a group, a server, a team. A person has to do that there.
     * `asked` has the name the bot gave the place; `added`, once the bot is in
     * one, has that place's own.
     */
    place: z
      .object({
        name: z.string().min(1).max(512),
        state: z.enum(["asked", "added"]),
      })
      .optional()
      .catch(undefined),
    /**
     * The proposal is to add this repository to a GitHub account that is
     * connected. `asked` until GitHub reports it as one of the account's.
     */
    repository: z
      .object({
        state: z.enum(["asked", "added"]),
        owner: z.string().min(1),
        name: z.string().min(1),
      })
      .optional()
      .catch(undefined),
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
    /** Who would get its events: `bot`, or a worker or thread. Absent: not said. */
    to: z
      .union([z.literal("bot"), connectorReceiverSchema])
      .optional()
      .catch(undefined),
    /**
     * Why a person has to answer: one stopped this trigger before (`paused`,
     * `turned_down`), or the bot may not set up triggers in this service by
     * itself yet (`allow`).
     */
    heldBecause: z
      .enum(["paused", "turned_down", "allow"])
      .optional()
      .catch(undefined),
    /** The bot's own trigger that this one takes the place of. */
    replaces: z.string().min(1).max(255).optional().catch(undefined),
    /** That trigger's place and events when the bot asked. */
    replaced: z
      .object({
        scopeKey: connectorBindingSchema.shape.scopeKey,
        triggers: connectorBindingSchema.shape.triggers,
      })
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

// A waiting card is a standalone host completion. A second payload could
// displace it in one view while leaving it actionable in another.
export function canCarryDeferredTrigger(
  value: Record<string, unknown>,
): boolean {
  return (
    value.webhook === undefined &&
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
    value.connectorPost === undefined &&
    value.connectorLine === undefined &&
    value.quotedPersonMessage === undefined &&
    value.personReaction === undefined
  );
}
