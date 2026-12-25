import type { SimulatorState } from "@traycer/protocol/host/simulator/schemas";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  acquireSimulatorSessionsCoordinator,
  simulatorSessionsCoordinatorKey,
  simulatorSessionsCoordinatorState,
  subscribeToSimulatorSessionsCoordinator,
  type SimulatorSessionsState,
} from "@/lib/simulator-view/simulator-sessions-coordinator";
import type { Remote } from "../../../live/directory/rpc";
import { connectionKey, LINGER_MS, transportOf } from "../connection";
import { serves } from "./calls";

function keyOf(remote: Remote, taskId: string): string {
  return simulatorSessionsCoordinatorKey({
    hostId: remote.hostId,
    epicId: taskId,
    identityKey: connectionKey(remote),
  });
}

/** What the computer last said, while anything watches it. */
export function simulatorsOf(
  remote: Remote,
  taskId: string,
): SimulatorSessionsState | null {
  return simulatorSessionsCoordinatorState(keyOf(remote, taskId));
}

/** Holds the task's stream open and hears it, until the returned call. */
export function watchSimulators(
  remote: Remote,
  taskId: string,
  listener: () => void,
): () => void {
  const key = keyOf(remote, taskId);
  const release = acquireSimulatorSessionsCoordinator({
    key,
    consumerId: Symbol("lab-simulator-sessions"),
    hostId: remote.hostId,
    epicId: taskId,
    openTransport: () => transportOf(remote),
  });
  const stop = subscribeToSimulatorSessionsCoordinator(key, listener);
  const state = simulatorSessionsCoordinatorState(key);
  // Another screen may still hold a stream that ended while the app was away.
  if (state?.lifecycle === "failed" || state?.lifecycle === "closed")
    state.retry();
  return () => {
    stop();
    setTimeout(release, LINGER_MS);
  };
}

const nothing = () => () => undefined;

/**
 * The computer's simulators as this task sees them, live while `active`. The
 * last state stays while the screen is covered or the stream comes back.
 */
export function useSimulators(
  remote: Remote | null,
  taskId: string,
  active: boolean,
): {
  readonly live: SimulatorSessionsState | null;
  readonly state: SimulatorState | null;
} {
  const subscribe = useCallback(
    (listener: () => void) =>
      remote === null
        ? () => undefined
        : watchSimulators(remote, taskId, listener),
    [remote, taskId],
  );
  const live = useSyncExternalStore(active ? subscribe : nothing, () =>
    remote === null ? null : simulatorsOf(remote, taskId),
  );
  const [kept, keep] = useState<SimulatorState | null>(null);
  const state = live?.state ?? kept;
  if (state !== kept) keep(state);
  useInventory(remote, live);
  return { live, state };
}

/**
 * A computer that has just started lists no simulators until it is asked, so
 * each time the stream is live with the tools ready asks it once.
 */
function useInventory(
  remote: Remote | null,
  live: SimulatorSessionsState | null,
) {
  const ready =
    live?.lifecycle === "live" &&
    live.state?.packState.kind === "ready" &&
    remote !== null &&
    serves(remote, "simulator.list") === true;
  const refresh = live?.refresh;
  const owed = useRef(true);
  useEffect(() => {
    if (!ready) owed.current = true;
    else if (owed.current) {
      owed.current = false;
      refresh?.();
    }
  }, [ready, refresh]);
}
