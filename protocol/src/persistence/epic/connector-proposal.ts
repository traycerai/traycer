import { z } from "zod";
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
