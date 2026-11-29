import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { DraftsSubscribeServerFrameV11 } from "@traycer/protocol/host";

/**
 * A `drafts.subscribe` stream client that opens a session and then says
 * nothing. For suites that exercise the coordinator's UNARY paths (adoption,
 * stash publish/consume, list bookkeeping) and only need `acquireDraftMirrorSession`
 * to have something to subscribe against.
 *
 * Shared rather than re-stubbed per suite: the cast below is what lets a
 * partial session stand in for `IHostStreamClient`, and one copy of it means
 * a member the coordinator starts calling breaks in one place instead of
 * being silently absent in several.
 */
export function fakeDraftStreamClient(): IHostStreamClient<HostStreamRpcRegistry> {
  const session: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: () => undefined,
    onStatusChange: () => undefined,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  return { subscribe: () => session } as never;
}

/**
 * `fakeDraftStreamClient` whose stream can be spoken into: `emit` delivers a
 * real `drafts.subscribe` server frame to the session that subscribed.
 */
export interface ControllableDraftTestStream {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly emit: (frame: DraftsSubscribeServerFrameV11) => void;
  readonly ready: Promise<void>;
}

export function controllableDraftStreamClient(): ControllableDraftTestStream {
  const ready = Promise.withResolvers<void>();
  let onFrame: Parameters<IStreamSession["onServerFrame"]>[0] | null = null;
  const session: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: (handler) => {
      onFrame = handler;
      ready.resolve();
    },
    onStatusChange: () => undefined,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  return {
    client: { subscribe: () => session } as never,
    ready: ready.promise,
    emit: (frame) => {
      onFrame?.(frame, null);
    },
  };
}
