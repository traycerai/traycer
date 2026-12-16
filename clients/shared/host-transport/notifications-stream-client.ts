import {
  notificationsSubscribeServerFrameSchema,
  type NotificationsSubscribeClientFrame,
  type NotificationsSubscribeServerFrame,
} from "@traycer/protocol/host/notifications/subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IStreamClient } from "./i-stream-client";

export type NotificationsSnapshotMeta = Extract<
  NotificationsSubscribeServerFrame,
  { kind: "snapshot" }
>["meta"];

export interface NotificationsStreamCallbacks {
  /** Read the current replica at wire subscribe time, including transport reopens. */
  readonly readStateVectorBase64: () => string | undefined;
  readonly onSnapshot: (
    meta: NotificationsSnapshotMeta,
    snapshotBytes: Uint8Array,
  ) => void;
  readonly onUpdate: (updateBytes: Uint8Array) => void;
  /**
   * A y-protocols awareness update for the per-user notification room,
   * carrying each host's agent-activity presence. Only ever fires on a
   * session that negotiated `@1.1` or newer: against a `@1.0` host the transport
   * declares `1.0` on the wire and the host never emits the frame, so the
   * consumer simply sees no presence (and every activity surface reads
   * idle from this source).
   */
  readonly onAwareness: (awarenessBytes: Uint8Array) => void;
  /**
   * Connection-status changes. `reason` is non-null only on the
   * `closed` transition; see `EpicStreamCallbacks.onConnectionStatus`.
   */
  readonly onConnectionStatus: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ) => void;
}

export interface NotificationsStreamClientOptions {
  readonly wsStreamClient: IStreamClient<HostStreamRpcRegistry>;
  readonly callbacks: NotificationsStreamCallbacks;
}

/**
 * Typed wrapper over `WsStreamClient` for `notifications.subscribe`.
 *
 * Opens exactly one session on construction, binds the callback surface,
 * and exposes the fire-and-forget `applyUpdate` path plus `close`. Zod
 * parse on inbound frames is the boundary where the raw envelope becomes
 * a typed variant of `NotificationsSubscribeServerFrame`.
 *
 * The params provider runs again even when a relay reconnect keeps this
 * logical subscription alive. Older hosts always receive the empty open.
 */
export class NotificationsStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: NotificationsStreamCallbacks;
  private closed: boolean;

  constructor(options: NotificationsStreamClientOptions) {
    this.callbacks = options.callbacks;
    this.closed = false;

    this.session = options.wsStreamClient.subscribeWithParamsProvider(
      "notifications.subscribe",
      (version) => {
        if (version?.major !== 1 || version.minor < 2) return {};
        const stateVectorBase64 = this.callbacks.readStateVectorBase64();
        return stateVectorBase64 === undefined ? {} : { stateVectorBase64 };
      },
    );
    this.session.onServerFrame((envelope, binaryPayload) => {
      this.handleServerFrame(envelope, binaryPayload);
    });
    this.session.onStatusChange((status, reason) => {
      this.callbacks.onConnectionStatus(status, reason);
    });
  }

  /**
   * Fires a Y.Doc update upstream. Fire-and-forget - the host's
   * per-user notifications room applies the update on its side.
   */
  applyUpdate(updateBytes: Uint8Array): void {
    if (this.closed) {
      return;
    }
    const frame: NotificationsSubscribeClientFrame = {
      kind: "applyUpdate",
      hasBinaryPayload: true,
    };
    this.session.sendClientFrame(frame, updateBytes);
  }

  /**
   * Tears down the underlying session. Idempotent.
   */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.session.close();
  }

  private handleServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    const parsed = notificationsSubscribeServerFrameSchema.safeParse(envelope);
    if (!parsed.success) {
      return;
    }
    const frame: NotificationsSubscribeServerFrame = parsed.data;
    switch (frame.kind) {
      case "snapshot": {
        if (binaryPayload === null) {
          return;
        }
        this.callbacks.onSnapshot(frame.meta, binaryPayload);
        return;
      }
      case "update": {
        if (binaryPayload === null) {
          return;
        }
        this.callbacks.onUpdate(binaryPayload);
        return;
      }
      case "awareness": {
        if (binaryPayload === null) {
          return;
        }
        this.callbacks.onAwareness(binaryPayload);
        return;
      }
      case "pong": {
        // WsStreamClient handles pong internally for heartbeat bookkeeping.
        return;
      }
    }
  }
}
