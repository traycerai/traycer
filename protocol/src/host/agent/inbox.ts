/**
 * `agent.inbox.read` - the durable inbox read of the retired terminal agents.
 *
 * A released-floor method, so it stays on the wire. Terminal agents were
 * retired in 2.0: no host creates one, so a 2.0 host finds no record to read.
 */
import {
  defineDowngradePath,
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** Single inbox item as `agent.inbox.read` returns it. */
export const agentInboxMessageSchema = lazySchema(() =>
  z.object({
    /**
     * Reply contract for this inbox delivery. Reply-expected messages always
     * carry the broker-minted thread id the receiver must echo back.
     */
    reply: z.discriminatedUnion("expectsReply", [
      z.object({
        expectsReply: z.literal(true),
        responseId: z.string(),
      }),
      z.object({
        expectsReply: z.literal(false),
      }),
    ]),
    fromAgentId: z.string(),
    /**
     * Sender's display title (chat title or TUI agent title). Null when the
     * sender record didn't expose one — receivers should fall back to
     * `fromAgentId` in that case.
     */
    senderTitle: z.string().nullable(),
    /**
     * Sender's harness id (claude/codex/cursor/opencode). Null for senders
     * without a harness binding.
     */
    senderHarnessId: z.string().nullable(),
    epicId: z.string(),
    prompt: z.string(),
    /** Epoch millis the broker received the envelope. */
    enqueuedAt: z.number().int(),
  }),
);
export type AgentInboxMessage = z.infer<typeof agentInboxMessageSchema>;

// ─── `agent.inbox.read@1.0` - unary recent-inbox read ─────────────────────

export const agentInboxReadRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    /** The calling agent reading its own inbox (defaults to $TRAYCER_AGENT_ID). */
    agentId: z.string(),
  }),
);
export type AgentInboxReadRequest = z.infer<typeof agentInboxReadRequestSchema>;

export const agentInboxReadResponseSchema = lazySchema(() =>
  z.object({
    /** Recently-delivered messages, oldest first (bounded by the broker ring). */
    messages: z.array(agentInboxMessageSchema),
  }),
);
export type AgentInboxReadResponse = z.infer<
  typeof agentInboxReadResponseSchema
>;

export const agentInboxReadV10 = defineRpcContract({
  method: "agent.inbox.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: agentInboxReadRequestSchema,
  responseSchema: agentInboxReadResponseSchema,
});

// ─── `agent.inbox.read@2.0` - bounded durable-inbox page ─────────────────
//
// A durable inbox can contain many full 16 MiB prompts. Keep @1.0 frozen for
// existing clients, but make the canonical read a single-row cursor page so a
// read never allocates an entire backlog in the host RPC process.
export const agentInboxReadCursorSchema = lazySchema(() =>
  z.object({
    createdAt: z.number().int(),
    eventId: z.string(),
  }),
);
export type AgentInboxReadCursor = z.infer<typeof agentInboxReadCursorSchema>;

export const agentInboxReadRequestSchemaV20 = lazySchema(() =>
  agentInboxReadRequestSchema.extend({
    /** Resume after this oldest-first durable inbox row, or start at the head. */
    after: agentInboxReadCursorSchema.nullable(),
  }),
);
export type AgentInboxReadRequestV20 = z.infer<
  typeof agentInboxReadRequestSchemaV20
>;

export const agentInboxReadResponseSchemaV20 = lazySchema(() =>
  agentInboxReadResponseSchema.extend({
    /** Cursor for the following page, or null when this page reached the end. */
    nextCursor: agentInboxReadCursorSchema.nullable(),
  }),
);
export type AgentInboxReadResponseV20 = z.infer<
  typeof agentInboxReadResponseSchemaV20
>;

export const agentInboxReadV20 = defineRpcContract({
  method: "agent.inbox.read",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: agentInboxReadRequestSchemaV20,
  responseSchema: agentInboxReadResponseSchemaV20,
});

export const agentInboxReadUpgradeV10ToV20 = defineUpgradePath<
  typeof agentInboxReadV10,
  typeof agentInboxReadV20
>({
  from: agentInboxReadV10.schemaVersion,
  to: agentInboxReadV20.schemaVersion,
  upgradeRequest: (request) => ({ ...request, after: null }),
  upgradeResponse: (response) => ({ ...response, nextCursor: null }),
});

export const agentInboxReadDowngradeV20ToV10 = defineDowngradePath<
  typeof agentInboxReadV20,
  typeof agentInboxReadV10
>({
  from: agentInboxReadV20.schemaVersion,
  to: agentInboxReadV10.schemaVersion,
  downgradeRequest: (request) => {
    if (request.after !== null) {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "Paginated inbox reads require a newer Traycer host. Upgrade the host before using --after.",
        },
      };
    }
    return {
      ok: true,
      value: { epicId: request.epicId, agentId: request.agentId },
    };
  },
  downgradeResponse: (response) => {
    if (response.nextCursor !== null) {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "This inbox has more messages than an older Traycer client can read safely. Upgrade the client to continue.",
        },
      };
    }
    return {
      ok: true,
      value: { messages: response.messages },
    };
  },
});
