import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";

/**
 * The first `chat.subscribe` minor that carries a Codex chat's goal: the
 * snapshot's `codexGoal` and the `codexGoalChanged` frame. A line below it is
 * sent neither.
 */
export const CHAT_SUBSCRIBE_CODEX_GOAL_MINOR = 67;

export function chatSubscribeSupportsCodexGoal(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_CODEX_GOAL_MINOR
  );
}

/**
 * Codex's own goal statuses. A status this list does not know (a newer Codex)
 * reads as `unknown`, so one new value never fails the whole frame.
 */
export const codexGoalStatusSchema = lazySchema(() =>
  z
    .enum([
      "active",
      "paused",
      "blocked",
      "usageLimited",
      "budgetLimited",
      "complete",
      "unknown",
    ])
    .catch("unknown"),
);
export type CodexGoalStatus = z.infer<typeof codexGoalStatusSchema>;

/**
 * The latest goal Codex reported for a chat's thread. `tokenBudget` is `null`
 * when the goal has none; `updatedAt` is Codex's own timestamp, in epoch
 * seconds as Codex reports it.
 */
export const codexGoalSchema = lazySchema(() =>
  z.object({
    objective: z.string(),
    status: codexGoalStatusSchema,
    tokenBudget: z.number().nullable(),
    tokensUsed: z.number(),
    timeUsedSeconds: z.number(),
    updatedAt: z.number(),
  }),
);
export type CodexGoal = z.infer<typeof codexGoalSchema>;

/**
 * A person's control over a Codex chat's goal.
 * - `set` with no goal on the thread creates it, active. With a goal, it
 *   changes the objective and keeps the goal's status, so editing a paused,
 *   blocked or limited goal does not resume it. `tokenBudget: null` keeps the
 *   budget the goal has.
 * - `resume` is the only control that makes an existing goal active again,
 *   and it is how a blocked or limited goal is retried.
 */
export const chatCodexGoalActionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("set"),
      objective: z.string().trim().min(1),
      tokenBudget: z.number().int().positive().nullable(),
    }),
    z.object({ kind: z.literal("pause") }),
    z.object({ kind: z.literal("resume") }),
    z.object({ kind: z.literal("clear") }),
  ]),
);
export type ChatCodexGoalAction = z.infer<typeof chatCodexGoalActionSchema>;

export const chatCodexGoalRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: z.string(),
    chatId: z.string(),
    action: chatCodexGoalActionSchema,
  }),
);
export type ChatCodexGoalRequest = z.infer<typeof chatCodexGoalRequestSchema>;

/**
 * `applied`: Codex took the change, and `codexGoal` is the goal it now holds
 * (`null` after a clear). `refused`: nothing changed; `reason` is a bounded
 * code, never provider text.
 */
export const chatCodexGoalResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("applied"),
      codexGoal: codexGoalSchema.nullable(),
    }),
    z.object({
      outcome: z.literal("refused"),
      reason: z.enum([
        "not_codex",
        "no_session",
        "no_goal",
        "session_closing",
        "provider_error",
      ]),
    }),
  ]),
);
export type ChatCodexGoalResponse = z.infer<typeof chatCodexGoalResponseSchema>;

export const chatCodexGoalV10 = defineRpcContract({
  method: "chat.codexGoal",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatCodexGoalRequestSchema,
  responseSchema: chatCodexGoalResponseSchema,
});
