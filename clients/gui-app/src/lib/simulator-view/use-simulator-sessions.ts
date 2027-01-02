import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useHeldHostEntry } from "@/hooks/host/use-held-host-entry";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostStreamTransportKeyFor } from "@/hooks/host/use-host-stream-client-for";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import {
  acquireSimulatorSessionsCoordinator,
  hasSimulatorSessionsCoordinator,
  SIMULATORS_UNSUPPORTED_MESSAGE,
  simulatorSessionsCoordinatorKey,
  simulatorSessionsCoordinatorState,
  subscribeToSimulatorSessionsCoordinator,
  type SimulatorSessionsState,
} from "@/lib/simulator-view/simulator-sessions-coordinator";

/**
 * The simulator inventory of one host for one epic, shared with every other
 * surface in this window reading the same host (see the coordinator).
 *
 * A host KNOWN to lack `simulator.list` (a completed handshake without it)
 * reads `unsupported` with no stream opened at all: it predates the domain
 * and negotiated the whole family away. A host whose handshake has not
 * answered yet is still asked: the stream's own compatibility check closes
 * with `INCOMPATIBLE` for `simulator.sessions` when it cannot serve it, and
 * that close reads `unsupported` the same way - so a surface with no unary
 * traffic of its own (the pending-open watcher) still learns the answer.
 */
export function useSimulatorSessionsForHost(args: {
  readonly hostId: string | null;
  readonly epicId: string;
}): SimulatorSessionsState {
  const { hostId, epicId } = args;
  const hostClient = useHostClientForHostId(hostId);
  const methodSupport = useHostMethodSupport(hostId, "simulator.list");
  const requestContextUserId = useRequestContextUserId(hostClient);
  const hostEntry = useHeldHostEntry(
    useHostDirectoryEntry(hostId ?? UNKNOWN_HOST_PLACEHOLDER),
    requestContextUserId,
  );
  const transportReady =
    hostStreamTransportKeyFor(hostEntry, requestContextUserId) !== null;
  const identityKey = remoteAwareOwnerIdentityKey(
    hostEntry,
    requestContextUserId,
  );
  const openTransport = useDurableStreamTransportFactory("replaced");
  const ownerKey =
    hostId === null || identityKey === null
      ? null
      : simulatorSessionsCoordinatorKey({ hostId, epicId, identityKey });
  // Not across a row below the version floor: an older host cannot own the stream.
  const coordinatorKey =
    ownerKey !== null &&
    methodSupport !== false &&
    (hostEntry === null ||
      !hostDirectoryEntryNeedsUpdate(hostEntry, MINIMUM_HOST_VERSION)) &&
    (transportReady || hasSimulatorSessionsCoordinator(ownerKey))
      ? ownerKey
      : null;
  const [consumerId] = useState(() => Symbol("simulator-sessions-consumer"));
  const acquire = useEffectEvent((key: string, acquiredHostId: string) =>
    acquireSimulatorSessionsCoordinator({
      key,
      consumerId,
      hostId: acquiredHostId,
      epicId,
      openTransport,
    }),
  );

  useEffect(() => {
    if (coordinatorKey === null || hostId === null) return;
    return acquire(coordinatorKey, hostId);
  }, [coordinatorKey, hostId]);

  const subscribe = useCallback(
    (listener: () => void) =>
      subscribeToSimulatorSessionsCoordinator(coordinatorKey, listener),
    [coordinatorKey],
  );
  const getSnapshot = useCallback(
    () => simulatorSessionsCoordinatorState(coordinatorKey),
    [coordinatorKey],
  );
  const live = useSyncExternalStore(subscribe, getSnapshot, () => null);
  const placeholder = useMemo(
    () => placeholderState(hostId, methodSupport),
    [hostId, methodSupport],
  );
  return live ?? placeholder;
}

function placeholderState(
  hostId: string | null,
  methodSupport: boolean | null,
): SimulatorSessionsState {
  return {
    hostId,
    lifecycle: methodSupport === false ? "unsupported" : "connecting",
    state: null,
    errorMessage:
      methodSupport === false ? SIMULATORS_UNSUPPORTED_MESSAGE : null,
    refresh: () => undefined,
    retry: () => undefined,
  };
}
