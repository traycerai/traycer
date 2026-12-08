/**
 * `notifications.collab.subscribe@1.0` - JSON-only streaming-RPC contract for
 * per-user collaboration notifications backed by the user-scoped `notifications`
 * records collection.
 *
 * `userId` is inferred from the host authentication context, so the open
 * request carries no parameters.
 *
 * Server frames (all text-only, `hasBinaryPayload: false`):
 * - `snapshot` - authoritative ordered list of live collaboration notifications
 * - `pong`     - heartbeat response to a client `ping`
 *
 * Client frames (all text-only, `hasBinaryPayload: false`):
 * - `markAsRead`    - marks one notification read by id
 * - `markAllAsRead` - marks the named click-time notification ids read
 * - `clearAll`      - soft-deletes the named click-time notification ids
 * - `ping`          - heartbeat
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEntry,
  type NotificationEvent,
} from "@traycer/protocol/notifications/notification-entry";

export const NOTIFICATIONS_COLLAB_SUBSCRIBE_METHOD =
  "notifications.collab.subscribe" as const;

const commentArtifactTypeSchema = lazySchema(() =>
  z.enum(["spec", "ticket", "story", "review"]),
);

const commentEventBaseShape = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactType: commentArtifactTypeSchema,
    artifactId: z.string(),
    threadId: z.string(),
    actorName: z.string(),
  }),
);

export const collabNotificationEventSchema: z.ZodType<NotificationEvent> =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal(NOTIFICATION_EVENT_TYPES.INVITED),
        epicId: z.string(),
        actorName: z.string(),
      }),
      z.object({
        kind: z.literal(NOTIFICATION_EVENT_TYPES.ROLE_CHANGED),
        epicId: z.string(),
        actorName: z.string(),
        newRole: z.string(),
      }),
      z.object({
        kind: z.literal(NOTIFICATION_EVENT_TYPES.REVOKED),
        epicId: z.string(),
        actorName: z.string(),
      }),
      commentEventBaseShape.extend({
        kind: z.literal(NOTIFICATION_EVENT_TYPES.THREAD_CREATED),
      }),
      commentEventBaseShape.extend({
        kind: z.literal(NOTIFICATION_EVENT_TYPES.COMMENT_ADDED),
      }),
      commentEventBaseShape.extend({
        kind: z.literal(NOTIFICATION_EVENT_TYPES.THREAD_RESOLVED),
      }),
      commentEventBaseShape.extend({
        kind: z.literal(NOTIFICATION_EVENT_TYPES.THREAD_DELETED),
      }),
    ]),
  );

export const collabNotificationEntrySchema: z.ZodType<NotificationEntry> =
  lazySchema(() =>
    z.object({
      id: z.string().min(1).max(64),
      createdAt: z.number().int().nonnegative(),
      readAt: z.number().int().nonnegative().nullable(),
      event: collabNotificationEventSchema,
    }),
  );

export const notificationsCollabSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({}),
);
export type NotificationsCollabSubscribeOpenRequestV10 = z.infer<
  typeof notificationsCollabSubscribeOpenRequestSchemaV10
>;

export const notificationsCollabSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      entries: z.array(collabNotificationEntrySchema),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type NotificationsCollabSubscribeServerFrameV10 = z.infer<
  typeof notificationsCollabSubscribeServerFrameSchemaV10
>;

export const COLLAB_NOTIFICATIONS_BULK_FRAME_MAX_IDS = 200;

const notificationIdSchema = lazySchema(() => z.string().min(1).max(64));
const notificationIdListSchema = lazySchema(() =>
  z
    .array(notificationIdSchema)
    .min(1)
    .max(COLLAB_NOTIFICATIONS_BULK_FRAME_MAX_IDS),
);

export const notificationsCollabSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("markAsRead"),
      notificationId: notificationIdSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("markAllAsRead"),
      notificationIds: notificationIdListSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("clearAll"),
      notificationIds: notificationIdListSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type NotificationsCollabSubscribeClientFrameV10 = z.infer<
  typeof notificationsCollabSubscribeClientFrameSchemaV10
>;

export const notificationsCollabSubscribeServerFrameSchema =
  notificationsCollabSubscribeServerFrameSchemaV10;
export type NotificationsCollabSubscribeServerFrame =
  NotificationsCollabSubscribeServerFrameV10;

export const notificationsCollabSubscribeClientFrameSchema =
  notificationsCollabSubscribeClientFrameSchemaV10;
export type NotificationsCollabSubscribeClientFrame =
  NotificationsCollabSubscribeClientFrameV10;

export const notificationsCollabSubscribeV10 = defineStreamRpcContract({
  method: NOTIFICATIONS_COLLAB_SUBSCRIBE_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: notificationsCollabSubscribeOpenRequestSchemaV10,
  serverFrameSchema: notificationsCollabSubscribeServerFrameSchemaV10,
  clientFrameSchema: notificationsCollabSubscribeClientFrameSchemaV10,
});
