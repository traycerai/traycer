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

/**
 * `all`: every notification, also one about no task. `task:<task id>`: those
 * about that task. `started`: those about a task that this bot started.
 */
export const TRAYCER_TRIGGER_SCOPE_KINDS = ["all", "task", "started"] as const;

const milliseconds = lazySchema(() =>
  z.number().int().min(0).max(2_147_483_647),
);

/**
 * What the trigger is narrowed to, and how its notifications are grouped. A
 * list left out or empty takes every value. A time left out has the server's
 * default.
 */
export const traycerTriggerParametersSchema = lazySchema(() =>
  z.strictObject({
    kinds: z.array(hostNotificationSeveritySchema).optional(),
    categories: z.array(z.enum(HOST_NOTIFICATION_CATEGORIES)).optional(),
    /** The quiet gap that completes a message. */
    debounceMs: milliseconds.optional(),
    /** The longest a notification waits for that gap. */
    maxWaitMs: milliseconds.optional(),
    /** The shortest gap between two messages. */
    throttleMs: milliseconds.optional(),
  }),
);
export type TraycerTriggerParameters = z.infer<
  typeof traycerTriggerParametersSchema
>;
