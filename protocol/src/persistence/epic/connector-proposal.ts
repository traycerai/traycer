import { triggerProposalInputSchema } from "@traycer/protocol/environment/connector-bindings";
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
  }),
);
export type TriggerProposalStamp = z.infer<typeof triggerProposalStampSchema>;
