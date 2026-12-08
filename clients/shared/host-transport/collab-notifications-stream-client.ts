import {
  NOTIFICATIONS_COLLAB_SUBSCRIBE_METHOD,
  notificationsCollabSubscribeServerFrameSchema,
  type NotificationsCollabSubscribeClientFrame,
  type NotificationsCollabSubscribeServerFrame,
} from "@traycer/protocol/host/notifications/collab-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { NotificationEntry } from "@traycer/protocol/notifications/notification-entry";
import type { IStreamClient } from "./i-stream-client";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamFrameEnvelope,
} from "./i-stream-session";

export interface CollabNotificationsStreamCallbacks {
  readonly onSnapshot: (entries: ReadonlyArray<NotificationEntry>) => void;
  readonly onConnectionStatus: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ) => void;
}

export interface CollabNotificationsStreamClientOptions {
  readonly wsStreamClient: IStreamClient<HostStreamRpcRegistry>;
  readonly callbacks: CollabNotificationsStreamCallbacks;
}

/**
 * Typed JSON-only stream client for `notifications.collab.subscribe@1.0`.
 */
export class CollabNotificationsStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: CollabNotificationsStreamCallbacks;
  private closed: boolean;

  constructor(options: CollabNotificationsStreamClientOptions) {
    this.callbacks = options.callbacks;
    this.closed = false;

    this.session = options.wsStreamClient.subscribe(
      NOTIFICATIONS_COLLAB_SUBSCRIBE_METHOD,
      {},
    );
    this.session.onServerFrame((envelope) => {
      this.handleServerFrame(envelope);
    });
    this.session.onStatusChange((status, reason) => {
      this.callbacks.onConnectionStatus(status, reason);
    });
  }

  markAsRead(notificationId: string): void {
    if (this.closed) return;
    const frame: NotificationsCollabSubscribeClientFrame = {
      kind: "markAsRead",
      notificationId,
      hasBinaryPayload: false,
    };
    this.session.sendClientFrame(frame, null);
  }

  markAllAsRead(notificationIds: ReadonlyArray<string>): void {
    if (this.closed || notificationIds.length === 0) return;
    const frame: NotificationsCollabSubscribeClientFrame = {
      kind: "markAllAsRead",
      notificationIds: [...notificationIds],
      hasBinaryPayload: false,
    };
    this.session.sendClientFrame(frame, null);
  }

  clearAll(notificationIds: ReadonlyArray<string>): void {
    if (this.closed || notificationIds.length === 0) return;
    const frame: NotificationsCollabSubscribeClientFrame = {
      kind: "clearAll",
      notificationIds: [...notificationIds],
      hasBinaryPayload: false,
    };
    this.session.sendClientFrame(frame, null);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session.close();
  }

  private handleServerFrame(envelope: StreamFrameEnvelope): void {
    const parsed =
      notificationsCollabSubscribeServerFrameSchema.safeParse(envelope);
    if (!parsed.success) return;
    const frame: NotificationsCollabSubscribeServerFrame = parsed.data;
    switch (frame.kind) {
      case "snapshot": {
        this.callbacks.onSnapshot(frame.entries);
        return;
      }
      case "pong": {
        return;
      }
    }
  }
}
