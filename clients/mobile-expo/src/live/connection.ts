import type { IRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import {
  redialRemoteSessionsFor,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { Connection, ConnectionRefusal, ConnectionState } from "../client";

export type ComputerSession = Pick<
  IRemoteSession<HostRpcRegistry, HostStreamRpcRegistry>,
  "isReady" | "isClosed" | "onClosed" | "terminalFatal"
>;

function refusalOf(fatal: FatalErrorDetails): ConnectionRefusal {
  const guidance = fatal.upgradeGuidance;
  return {
    kind: guidance?.clientShouldUpgrade
      ? "app-too-old"
      : guidance?.hostShouldUpgrade
        ? "host-too-old"
        : "refused",
    reason: fatal.reason || null,
  };
}

/** One computer's connection, as its own session reports it. */
export function createConnection(
  session: ComputerSession,
  hostId: string,
): Connection {
  let everReady = false;
  let current: ConnectionState = {
    state: "connecting",
    since: Date.now(),
    refusal: null,
  };
  const listeners = new Set<() => void>();

  function stateNow(): ConnectionState["state"] {
    if (session.isClosed()) return "lost";
    if (session.isReady()) return "connected";
    return everReady ? "reconnecting" : "connecting";
  }

  function read(): ConnectionState {
    const state = stateNow();
    if (state === "connected") everReady = true;
    if (state !== current.state) {
      const fatal = state === "lost" ? session.terminalFatal() : null;
      current = {
        state,
        since: Date.now(),
        refusal: fatal === null ? null : refusalOf(fatal),
      };
    }
    return current;
  }

  let stop: (() => void) | null = null;
  function follow(): () => void {
    const look = () => {
      const before = current;
      if (read() === before) return;
      for (const listener of [...listeners]) listener();
    };
    const stopReadiness = subscribeRemoteSessionReadiness(look);
    const stopClosed = session.onClosed(look);
    return () => {
      stopReadiness();
      stopClosed();
    };
  }

  return {
    get: read,
    subscribe(listener) {
      const entry = () => listener();
      listeners.add(entry);
      stop ??= follow();
      return () => {
        if (!listeners.delete(entry) || listeners.size > 0) return;
        stop?.();
        stop = null;
      };
    },
    retry: () => redialRemoteSessionsFor(hostId, "user-retry"),
  };
}
