import { z } from "zod";
import { jsonContentRecordV100 } from "@traycer/protocol/common/registry";

const poolChatDraftEditSchema = z.object({
  kind: z.literal("pool-chat-edit"),
  identity: z.object({
    accountId: z.string().min(1),
    scopeId: z.string().min(1),
    draftId: z.string().min(1),
    ownerHostId: z.string().min(1),
  }),
  content: jsonContentRecordV100.schema,
  selection: z.object({ from: z.number(), to: z.number() }).nullable(),
  stamp: z.number(),
  deleted: z.boolean(),
});

export type PoolChatDraftEdit = z.infer<typeof poolChatDraftEditSchema>;
export type PoolDraftIdentity = PoolChatDraftEdit["identity"];

export function parsePoolChatDraftEdits(
  raw: unknown,
): readonly PoolChatDraftEdit[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    const parsed = poolChatDraftEditSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

export function samePoolDraftIdentity(
  left: PoolDraftIdentity,
  right: PoolDraftIdentity,
): boolean {
  return (
    left.accountId === right.accountId &&
    left.scopeId === right.scopeId &&
    left.draftId === right.draftId &&
    left.ownerHostId === right.ownerHostId
  );
}
