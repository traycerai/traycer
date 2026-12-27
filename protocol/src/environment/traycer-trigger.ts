import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { hostNotificationSeveritySchema } from "@traycer/protocol/host/notifications/host-notifications";
import { HOST_NOTIFICATION_CATEGORIES } from "@traycer/protocol/host/notifications/notification-category";

/**
 * The triggers of the service `traycer`: a person's own Traycer notifications,
 * the work that their tasks deliver, and the tasks that they or their other
 * bots create. The server offers them to the bot of that person's assistant
 * task and to no other bot, and never sends anything about the assistant task
 * itself. Work and new tasks count only where the person owns the task.
 */
export const TRAYCER_TRIGGER_KIND = "notification";
export const TRAYCER_WORK_TRIGGER_KIND = "work";
export const TRAYCER_TASK_TRIGGER_KIND = "task.created";

/**
 * What can happen to a piece of work: it is delivered, a revision of it is
 * finished, or someone reports a problem in it.
 */
export const TRAYCER_WORK_CHANGES = [
  "delivered",
  "revised",
  "reported",
] as const;
export type TraycerWorkChange = (typeof TRAYCER_WORK_CHANGES)[number];

/** Its place is always `all`. Its filters say which tasks it is for. */
export const TRAYCER_TRIGGER_SCOPE_KINDS = ["all"] as const;

/** What a trigger that leaves out a time goes by, in milliseconds. */
export const TRAYCER_TRIGGER_DEFAULT_TIMES = {
  debounceMs: 5_000,
  maxWaitMs: 60_000,
  throttleMs: 300_000,
} as const;

const milliseconds = lazySchema(() =>
  z.number().int().min(0).max(2_147_483_647),
);

/** The tasks a trigger is for, and how its events are grouped. */
const tasksAndTimes = lazySchema(() =>
  z.strictObject({
    /** The tasks that this bot started. `false` is the same as left out. */
    startedByMe: z.boolean().optional(),
    taskIds: z.array(z.string().min(1).max(64)).max(64).optional(),
    /** The quiet gap that completes a message. */
    debounceMs: milliseconds.optional(),
    /** The longest an event waits for that gap. */
    maxWaitMs: milliseconds.optional(),
    /** The shortest gap between two messages. */
    throttleMs: milliseconds.optional(),
  }),
);

/**
 * An empty `taskIds` is refused, or taking the last task out would let every
 * task in.
 */
function namesItsTasksOnce<T extends z.ZodType<z.infer<typeof tasksAndTimes>>>(
  schema: T,
) {
  return schema
    .refine(({ startedByMe, taskIds }) => !startedByMe || !taskIds?.length, {
      message: "Use two triggers, one with startedByMe and one with taskIds.",
    })
    .refine(({ taskIds }) => taskIds?.length !== 0, {
      message: "Remove the trigger, or leave taskIds out to follow everything.",
    });
}

/**
 * A filter left out or empty takes every value, and a time left out its
 * default. With neither `startedByMe` nor `taskIds` it is for every
 * notification, also one about no task.
 */
export const traycerTriggerParametersSchema = lazySchema(() =>
  namesItsTasksOnce(
    tasksAndTimes.extend({
      kinds: z.array(hostNotificationSeveritySchema).optional(),
      categories: z.array(z.enum(HOST_NOTIFICATION_CATEGORIES)).optional(),
    }),
  ),
);
export type TraycerTriggerParameters = z.infer<
  typeof traycerTriggerParametersSchema
>;

/** Like those of a notification. `changes` left out or empty takes all three. */
export const traycerWorkTriggerParametersSchema = lazySchema(() =>
  namesItsTasksOnce(
    tasksAndTimes.extend({
      changes: z.array(z.enum(TRAYCER_WORK_CHANGES)).optional(),
    }),
  ),
);
export type TraycerWorkTriggerParameters = z.infer<
  typeof traycerWorkTriggerParametersSchema
>;

/**
 * No filters: every new task counts, except one that this bot or its workers
 * start.
 */
export const traycerTaskTriggerParametersSchema = lazySchema(() =>
  tasksAndTimes.omit({ startedByMe: true, taskIds: true }),
);
