import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";

/** The longest text a last send carries, in UTF-16 code units. */
export const COURIER_LAST_SEND_TEXT_MAX_LENGTH = 280;

export const courierLastSendsRequestSchema = lazySchema(() =>
  z.object({}).strict(),
);
export type CourierLastSendsRequest = z.infer<
  typeof courierLastSendsRequestSchema
>;

/**
 * The newest message a task's main agent sent to the person, as the host
 * accepted it: the head of its text and the host's clock at acceptance.
 */
export const courierLastSendSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    text: z.string().max(COURIER_LAST_SEND_TEXT_MAX_LENGTH),
    at: z.number().int().nonnegative(),
  }),
);
export type CourierLastSend = z.infer<typeof courierLastSendSchema>;

/** The longest title a started task carries, in UTF-16 code units. */
export const COURIER_STARTED_TASK_TITLE_MAX_LENGTH = 280;

/**
 * A task that a task's main agent started with `traycer_create_task`, as the
 * host recorded it: the started task, the task and agent that started it, the
 * head of the title the start was given, and the host's clock at the record.
 */
export const courierStartedTaskSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    parentEpicId: z.string(),
    parentChatId: z.string(),
    title: z.string().max(COURIER_STARTED_TASK_TITLE_MAX_LENGTH),
    at: z.number().int().nonnegative(),
  }),
);
export type CourierStartedTask = z.infer<typeof courierStartedTaskSchema>;

/**
 * One entry per task, and one started task per child, from the host's memory
 * since it started: a host that restarted answers only what it recorded
 * since. A response without `startedTasks` reads as none.
 */
export const courierLastSendsResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(courierLastSendSchema),
    startedTasks: z.array(courierStartedTaskSchema).default([]),
  }),
);
export type CourierLastSendsResponse = z.infer<
  typeof courierLastSendsResponseSchema
>;

export const courierLastSendsV10 = defineRpcContract({
  method: "courier.lastSends",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: courierLastSendsRequestSchema,
  responseSchema: courierLastSendsResponseSchema,
});
