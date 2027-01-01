import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";

/**
 * What a task's spending limit counts: everything the task spends, only its
 * sandboxes, or only its model use.
 */
export const taskSpendLimitCountsSchema = lazySchema(() =>
  z.enum(["all", "sandbox", "model"]),
);
export type TaskSpendLimitCounts = z.infer<typeof taskSpendLimitCountsSchema>;

/** The largest limit a task can be given, in credits. */
export const TASK_SPEND_LIMIT_MAX_CREDITS = 1_000_000;

/**
 * A task's spending limit and what the task has spent, in credits. A null
 * limit is none. `modelUsedCredits` is null when the count could not be read.
 */
const taskSpendLimitSchema = lazySchema(() =>
  z.object({
    limitCredits: z.number().nullable(),
    counts: taskSpendLimitCountsSchema,
    sandboxUsedCredits: z.number(),
    modelUsedCredits: z.number().nullable(),
  }),
);
export type TaskSpendLimit = z.infer<typeof taskSpendLimitSchema>;

const getTaskSpendLimitRequestSchema = lazySchema(() =>
  z.object({ epicId: z.string().min(1) }),
);
export type GetTaskSpendLimitRequest = z.infer<
  typeof getTaskSpendLimitRequestSchema
>;

/** `epic.getSpendLimit@1.0`: a cloud task's limit, to a person who may edit the task. */
export const epicGetSpendLimitV10 = defineRpcContract({
  method: "epic.getSpendLimit",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: getTaskSpendLimitRequestSchema,
  responseSchema: taskSpendLimitSchema,
});

const setTaskSpendLimitRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    /** Null removes the limit. */
    limitCredits: z
      .number()
      .positive()
      .max(TASK_SPEND_LIMIT_MAX_CREDITS)
      .nullable(),
    counts: taskSpendLimitCountsSchema,
  }),
);
export type SetTaskSpendLimitRequest = z.infer<
  typeof setTaskSpendLimitRequestSchema
>;

/**
 * `epic.setSpendLimit@1.0`: sets or removes a cloud task's limit and answers
 * the limit as it is afterwards.
 */
export const epicSetSpendLimitV10 = defineRpcContract({
  method: "epic.setSpendLimit",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setTaskSpendLimitRequestSchema,
  responseSchema: taskSpendLimitSchema,
});
