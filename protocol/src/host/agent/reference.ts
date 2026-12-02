import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { cloudChatIdentitySchema } from "@traycer/protocol/host/epic/cloud-chat";

/**
 * `agent.resolveReference`: which agent a piece of text names for the caller,
 * answered by the computer the asking surface is on with the selection its
 * agent tools make for the same text in the same task.
 *
 * Selection stops at the first step that selects or refuses: a whole public id
 * (letter case ignored), a whole storage id (exact), then one prefix pass over
 * both together (a storage prefix is matched case-sensitively). Two different
 * agents on one step select neither. Only when all three miss does a canonical
 * UUID (8-4-4-4-12 hex, either case) go to the cloud's global locate, and the
 * host authorises the destination it names before answering; no other text
 * reaches the network. `taskId` anchors the lookup: it does not name the
 * agent's task.
 */
export const resolveAgentReferenceRequestSchema = lazySchema(() =>
  z.object({
    taskId: z.string().min(1),
    /** The text as written, within the public id column's length. */
    text: z.string().min(1).max(36),
  }),
);
export type ResolveAgentReferenceRequest = z.infer<
  typeof resolveAgentReferenceRequestSchema
>;

/**
 * The agent an `agent` answer names, with its full address.
 *
 * - `identity` is the cloud-chat triple, so a published-copy read takes it as
 *   it is. `ownerUserId` is the owner key exactly as the row holds it, an
 *   environment's key included. It is an account identifier: a client keeps it
 *   in memory and never puts it in a URL, a log, a notice or anything it
 *   persists.
 * - `publicId` is the agent's public id as stored, when the host knows it or
 *   the global locate returned it. Null when the text selected a storage id
 *   and no public id is known: the host does not look one up.
 */
export const referencedAgentSchema = lazySchema(() =>
  z.object({
    identity: cloudChatIdentitySchema,
    ownerHostId: z.string().min(1),
    publicId: z.string().min(1).nullable(),
    title: z.string().nullable(),
  }),
);
export type ReferencedAgent = z.infer<typeof referencedAgentSchema>;

/**
 * `none` covers every answer that selects no agent the caller may open: a
 * miss, two different agents on one step, a terminal agent, and a refusal at
 * the selected address. A candidate the caller could never see is ignored
 * rather than counted against a match. Being unable to check (the evidence or
 * the cloud unavailable, a global locate that could not answer) is the RPC
 * error `AGENT_REFERENCE_UNCHECKED`, never `none`; a refused credential is
 * `UNAUTHORIZED`.
 */
export const resolveAgentReferenceResponseSchema = lazySchema(() =>
  z.object({
    result: z.discriminatedUnion("match", [
      z.object({
        match: z.literal("agent"),
        agent: referencedAgentSchema,
      }),
      z.object({ match: z.literal("none") }),
    ]),
  }),
);
export type ResolveAgentReferenceResponse = z.infer<
  typeof resolveAgentReferenceResponseSchema
>;

// An optional method: a peer without it answers `E_HOST_UNSUPPORTED` and the
// text is drawn as it was written.
export const agentResolveReferenceV10 = defineRpcContract({
  method: "agent.resolveReference",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: resolveAgentReferenceRequestSchema,
  responseSchema: resolveAgentReferenceResponseSchema,
});
