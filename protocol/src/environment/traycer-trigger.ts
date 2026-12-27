import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { hostNotificationSeveritySchema } from "@traycer/protocol/host/notifications/host-notifications";
import { HOST_NOTIFICATION_CATEGORIES } from "@traycer/protocol/host/notifications/notification-category";

/**
 * A trigger of the service `traycer`: a person's own Traycer notifications. The
 * server offers it to the bot of that person's assistant task and to no other
 * bot, and never sends a notification about the assistant task itself.
 */
export const TRAYCER_TRIGGER_KIND = "notification";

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

/**
 * What the trigger is narrowed to, and how its notifications are grouped.
 * `kinds` or `categories` left out or empty takes every value, and a time left
 * out its default. With neither `startedByMe` nor `taskIds` it is for every
 * notification, also one about no task. An empty `taskIds` is refused, or
 * taking the last task out would let every notification in.
 */
export const traycerTriggerParametersSchema = lazySchema(() =>
  z
    .strictObject({
      /** The tasks that this bot started. `false` is the same as left out. */
      startedByMe: z.boolean().optional(),
      taskIds: z.array(z.string().min(1).max(64)).max(64).optional(),
      kinds: z.array(hostNotificationSeveritySchema).optional(),
      categories: z.array(z.enum(HOST_NOTIFICATION_CATEGORIES)).optional(),
      /** The quiet gap that completes a message. */
      debounceMs: milliseconds.optional(),
      /** The longest a notification waits for that gap. */
      maxWaitMs: milliseconds.optional(),
      /** The shortest gap between two messages. */
      throttleMs: milliseconds.optional(),
    })
    .refine(({ startedByMe, taskIds }) => !startedByMe || !taskIds?.length, {
      message: "Use two triggers, one with startedByMe and one with taskIds.",
    })
    .refine(({ taskIds }) => taskIds?.length !== 0, {
      message: "Remove the trigger, or leave taskIds out to follow everything.",
    }),
);
export type TraycerTriggerParameters = z.infer<
  typeof traycerTriggerParametersSchema
>;
