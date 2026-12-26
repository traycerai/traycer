import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";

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
  return signallingDraftStreamClient(() => undefined);
}

/**
 * `fakeDraftStreamClient` that also tells the caller when the stream opens.
 * A drafts listing applies its rows and tombstones before it subscribes, so
 * `onSubscribe` is the bootstrap's own marker that the listing is applied.
 */
export function signallingDraftStreamClient(
  onSubscribe: () => void,
): IHostStreamClient<HostStreamRpcRegistry> {
  return drivenDraftStreamClient(onSubscribe).client;
}

/**
 * A `drafts.subscribe` stream the test drives: it delivers server frames and
 * reports the connection `open`; `onSubscribe` marks the listing applied. The
 * session skips the first `open` (its listing is the first) and re-lists on
 * each one after, as a reconnect does.
 */
export function drivenDraftStreamClient(onSubscribe: () => void): {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly emitFrame: (frame: StreamFrameEnvelope) => void;
  readonly open: () => void;
  /** The kinds of the frames the session has sent. */
  readonly sentFrames: string[];
} {
  const sentFrames: string[] = [];
  let onFrame: ServerFrameHandler | null = null;
  let onStatus: StatusChangeHandler | null = null;
  const session: IStreamSession = {
    sendClientFrame: (frame) => {
      sentFrames.push(frame.kind);
    },
    onServerFrame: (handler) => {
      onFrame = handler;
    },
    onStatusChange: (handler) => {
      onStatus = handler;
    },
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  return {
    client: {
      subscribeAtVersion: () => {
        onSubscribe();
        return session;
      },
    } as never,
    emitFrame: (frame) => {
      onFrame?.(frame, null);
    },
    open: () => {
      onStatus?.("open", null, null, null);
    },
    sentFrames,
  };
}
