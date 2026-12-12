import { z } from "zod";

export const connectorProposalStampSchema = z.object({
  catalogueId: z.string().min(1).max(128),
  reason: z.string().min(1).max(300),
  dismissed: z.boolean(),
});

export type ConnectorProposalStamp = z.infer<
  typeof connectorProposalStampSchema
>;
