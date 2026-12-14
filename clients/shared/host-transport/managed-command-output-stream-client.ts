import {
  managedCommandSubscribeOutputServerFrameSchema,
  managedCommandSubscribeOutputServerFrameSchemaV12,
  type ManagedCommandLogLine,
  type ManagedCommandLogPosition,
  type ManagedCommandSubscribeOutputClientFrame,
} from "@traycer/protocol/host/managed-command/subscribe";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IStreamClient } from "./i-stream-client";
import type { OpenViewClient } from "./open-view-client";
import type { OpenViewConfirmation } from "@traycer/protocol/host/open-view";

export interface ManagedCommandOutputSnapshot {
  readonly command: ManagedCommand;
  readonly lines: readonly ManagedCommandLogLine[];
  readonly start: ManagedCommandLogPosition;
  readonly reachedStart: boolean;
}

export interface ManagedCommandOutputOlderWindow {
  readonly requestId: string;
  readonly lines: readonly ManagedCommandLogLine[];
  readonly start: ManagedCommandLogPosition;
  readonly reachedStart: boolean;
}

export interface ManagedCommandOutputLiveFrame {
  readonly lines: readonly ManagedCommandLogLine[];
  /** Exact log boundary immediately before the first line. */
  readonly start: ManagedCommandLogPosition;
}

/**
 * Typed handlers for a `managedCommand.subscribeOutput@1.0` session - one
 * command's log as an interleaved timeline of output and lifecycle records.
 *
 * `onDeleted` does NOT end the session: the command's history is gone on the
 * host, but the window keeps the scrollback the viewer already has until the
 * human closes it.
 */
export interface ManagedCommandOutputStreamCallbacks {
  readonly onSnapshot: (snapshot: ManagedCommandOutputSnapshot) => void;
  readonly onOutput: (frame: ManagedCommandOutputLiveFrame) => void;
  readonly onOlder: (window: ManagedCommandOutputOlderWindow) => void;
  readonly onStatus: (command: ManagedCommand) => void;
  readonly onDeleted: () => void;
  readonly onConnectionStatus: StatusChangeHandler;
}

export interface ManagedCommandOutputStreamClientOptions {
  readonly opening?: {
    readonly client: OpenViewClient;
    readonly apply: (frame: OpenViewConfirmation) => void;
    readonly fail: () => void;
  };
  readonly wsStreamClient: IStreamClient<HostStreamRpcRegistry>;
  readonly epicId: string;
  readonly commandId: string;
  readonly callbacks: ManagedCommandOutputStreamCallbacks;
}

/**
 * Typed wrapper over the host stream client for
 * `managedCommand.subscribeOutput@1.0`. Upstream frames page backwards from a
 * host-minted position or request a fresh tail after the reader detached.
 */
export class ManagedCommandOutputStreamClient {
  private readonly opening: ManagedCommandOutputStreamClientOptions["opening"];
  private readonly commandId: string;
  private receivedSnapshot = false;
  private readonly session: IStreamSession;
  private readonly callbacks: ManagedCommandOutputStreamCallbacks;
  private closed: boolean;

  constructor(options: ManagedCommandOutputStreamClientOptions) {
    this.callbacks = options.callbacks;
    this.opening = options.opening;
    this.commandId = options.commandId;
    this.closed = false;

    const params = { epicId: options.epicId, commandId: options.commandId };
    if (this.opening) {
      const binding = this.opening.client.binding;
      if (!binding || !options.wsStreamClient.subscribeAtVersion) {
        throw new Error("Bound command output unavailable");
      }
      this.session = options.wsStreamClient.subscribeAtVersion(
        "managedCommand.subscribeOutput",
        { major: 1, minor: 2 },
        { ...params, opening: binding },
      );
    } else {
      this.session = options.wsStreamClient.subscribe(
        "managedCommand.subscribeOutput",
        params,
      );
    }
    this.session.onServerFrame((envelope, bytes) => {
      if (this.closed) return;
      if (this.opening) {
        const version = this.session.getNegotiatedSchemaVersion();
        if (bytes !== null || version?.major !== 1 || version.minor !== 2)
          return this.opening.fail();
      }
      this.handleServerFrame(envelope);
    });
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
    });
  }

  loadOlder(frame: ManagedCommandSubscribeOutputClientFrame): void {
    if (this.closed || (this.opening && !this.opening.client.permits())) return;
    this.session.sendClientFrame(frame, null);
  }

  /** Replaces a detached historical window with a fresh live-tail snapshot. */
  resnapshot(): void {
    if (this.closed || (this.opening && !this.opening.client.permits())) return;
    this.session.sendClientFrame(
      { kind: "resnapshot", hasBinaryPayload: false },
      null,
    );
  }

  /** Tears down the underlying session. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session.close();
  }

  private handleServerFrame(envelope: StreamFrameEnvelope): void {
    const opening = this.opening;
    if (this.closed || (opening && !opening.client.permits())) return;
    const parsed = opening
      ? managedCommandSubscribeOutputServerFrameSchemaV12.safeParse(envelope)
      : managedCommandSubscribeOutputServerFrameSchema.safeParse(envelope);
    if (!parsed.success) {
      opening?.fail();
      return;
    }
    const frame = parsed.data;
    if (
      opening &&
      (((frame.kind === "snapshot" || frame.kind === "status") &&
        frame.command.id !== this.commandId) ||
        frame.kind === "deleted")
    ) {
      opening.fail();
      return;
    }
    switch (frame.kind) {
      case "openViewConfirmed": {
        if (!opening || !this.receivedSnapshot) {
          opening?.fail();
          return;
        }
        opening.apply(frame);
        opening.client.confirm(frame);
        return;
      }
      case "snapshot": {
        this.callbacks.onSnapshot({
          command: frame.command,
          lines: frame.lines,
          start: frame.start,
          reachedStart: frame.reachedStart,
        });
        this.receivedSnapshot = true;
        return;
      }
      case "output": {
        this.callbacks.onOutput({ lines: frame.lines, start: frame.start });
        return;
      }
      case "older": {
        this.callbacks.onOlder({
          requestId: frame.requestId,
          lines: frame.lines,
          start: frame.start,
          reachedStart: frame.reachedStart,
        });
        return;
      }
      case "status": {
        this.callbacks.onStatus(frame.command);
        return;
      }
      case "deleted": {
        this.callbacks.onDeleted();
        return;
      }
      case "pong": {
        // The stream client handles pong internally for heartbeat bookkeeping.
        return;
      }
    }
  }
}
