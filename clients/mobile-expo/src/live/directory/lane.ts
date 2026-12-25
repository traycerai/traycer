import {
  isReopenableHostStreamClose,
  type HostReconnectEngine,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import type {
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { Remote } from "./rpc";

/** The reference's healthy-session length: a longer one resets the backoff. */
const HEALTHY_SESSION_MS = 30_000;

const engines = new WeakMap<Remote, HostReconnectEngine>();

/** The reopen policy of this computer's streams, which waking the phone hurries. */
export function reconnectEngine(remote: Remote): HostReconnectEngine {
  const held = engines.get(remote);
  if (held !== undefined) return held;
  const connection = acquireHostConnection(remote.hostId);
  engines.set(remote, connection.reconnect);
  remote.signal.addEventListener("abort", connection.release, { once: true });
  return connection.reconnect;
}

export interface LaneCallbacks {
  /** Call for each frame: a frame proves the stream works. */
  readonly received: () => void;
  readonly status: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ) => void;
  /** As `status`, for a stream that says whether its subscription went on. */
  readonly resumableStatus: StatusChangeHandler;
  /** False once this stream was replaced or closed. */
  readonly current: () => boolean;
}

/**
 * Keeps one host stream open, reopening it with the shared backoff after a
 * close the reference treats as reopenable.
 */
export function openLane(
  remote: Remote,
  open: (callbacks: LaneCallbacks) => { close(): void },
  onStatus: (
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
    reason: StreamCloseReason | null,
  ) => void,
): () => void {
  let stream: { close(): void } | null = null;
  let token: object | null = null;
  let ended = false;
  const lane = reconnectEngine(remote).openReopenLane(
    connect,
    isReopenableHostStreamClose,
  );

  function drop(): void {
    const old = stream;
    stream = null;
    token = null;
    old?.close();
  }

  function connect(): void {
    drop();
    if (ended || remote.signal.aborted) return;
    const mine = {};
    let openedAt = 0;
    token = mine;
    const current = () => token === mine;
    const resumableStatus: StatusChangeHandler = (
      status,
      reason,
      _retryCause,
      continuity,
    ) => {
      if (!current()) return;
      if (status === "open") openedAt = Date.now();
      if (status === "closed") {
        if (openedAt !== 0 && Date.now() - openedAt >= HEALTHY_SESSION_MS)
          lane.resetBackoff();
        lane.scheduleAfterClose(reason);
      }
      onStatus(status, continuity, reason);
    };
    stream = open({
      current,
      received: lane.resetBackoff,
      status: (status, reason) => resumableStatus(status, reason, null, null),
      resumableStatus,
    });
  }

  connect();
  return () => {
    ended = true;
    lane.dispose();
    drop();
  };
}
