import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { cloudChatIdentitySchema } from "@traycer/protocol/host/epic/cloud-chat";

/**
 * `agent.resolveReference`: which agent a piece of text names for the caller,
 * answered by the computer the asking surface is on, by the same lookup its
 * agent tools use (today's lookup first, then the cloud), so an answer that
 * is not `none` is the agent a tool given the same text reaches.
 *
 * `@1.0` has one mode, `exact-public`: the text is taken whole, never as a
 * prefix. It does not mean public-only, since today's lookup runs first.
 * Letter case is ignored, as the tools ignore it. It is never widened: a later
 * mode is its own negotiated schema.
 */
export const resolveAgentReferenceRequestSchema = lazySchema(() =>
  z.object({
    /** The text as written, within the public id column's length. */
    text: z.string().min(1).max(36),
    mode: z.literal("exact-public"),
  }),
);
export type ResolveAgentReferenceRequest = z.infer<
  typeof resolveAgentReferenceRequestSchema
>;

/**
 * The agent an `exact-public` answer names, with its full address.
 *
 * - `identity` is the cloud-chat triple, so a published-copy read takes it as
 *   it is. `ownerUserId` is the owner key exactly as the row holds it, an
 *   environment's key included. It is an account identifier: a client keeps it
 *   in memory and never puts it in a URL, a log, a notice or anything it
 *   persists. For a terminal agent `chatId` holds the terminal agent's id,
 *   which is never passed to a cloud-chat read.
 * - `publicId` is the id as stored, proved by the cloud's public-mode read.
 *   It is null on every answer that is not cloud-confirmed: an unclaimed row's
 *   echoed storage id and a learned candidate are never carried as a public id.
 * - `cloudConfirmed` is false only for a hit on this host's own lookup that
 *   the cloud could not confirm (unreachable, a miss, or no public id yet). A
 *   client opens such an answer only when its own list holds the same agent at
 *   the same address.
 */
export const referencedAgentSchema = lazySchema(() =>
  z.object({
    identity: cloudChatIdentitySchema,
    ownerHostId: z.string().min(1),
    publicId: z.string().min(1).nullable(),
    tenantKind: z.enum(["chat", "tui-agent"]),
    title: z.string().nullable(),
    cloudConfirmed: z.boolean(),
  }),
);
export type ReferencedAgent = z.infer<typeof referencedAgentSchema>;

/**
 * `none` covers every other answer alike: no claim, no access, an answer for
 * another agent, a prefix, a row that is not an agent the app can open, and a
 * row whose storage id another row the caller can see also holds. Being unable
 * to check (the cloud unreachable for an answer that needs it, a timeout, an
 * unreadable answer) is the RPC error `AGENT_REFERENCE_UNCHECKED`, never
 * `none`; a refused credential is `UNAUTHORIZED`.
 */
export const resolveAgentReferenceResponseSchema = lazySchema(() =>
  z.object({
    result: z.discriminatedUnion("match", [
      z.object({
        match: z.literal("exact-public"),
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
