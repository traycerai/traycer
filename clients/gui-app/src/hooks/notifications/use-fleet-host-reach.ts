import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  hasReadyRemoteSession,
  poolSessionPresence,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  readHostReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import { hostDirectoryVerdict } from "@/hooks/agent/host-directory-verdict";
import { isLocalHostBootingEntry } from "@/lib/host/transport-key";
import { isUnknownHost } from "@/lib/host/constants";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStableValue } from "@/hooks/ui/use-stable-value";

/** What this window knows about reaching one host of a fleet read. */
export interface FleetHostReach {
  /** The requester named for the host; it answers for no other. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly readiness: ReactiveHostReadiness;
  /** The host's selection lease is dead. */
  readonly dead: boolean;
  /** The host directory's verdict is that the host can be reached. */
  readonly reachable: boolean;
}

export interface FleetReach {
  /** The signed-in user, or `null`; read only while any host is named. */
  readonly userId: string | null;
  /** One entry per host id, in the order they were named. */
  readonly hosts: ReadonlyArray<FleetHostReach>;
}

/** Whether `hostId`'s selection lease is dead now. */
export function isLeaseDead(hostId: string): boolean {
  return (
    useSelectionAuthorityStore
      .getState()
      .leases.find((lease) => lease.hostId === hostId)?.status === "dead"
  );
}

export function usePerHostMemo<Input, Output>(
  items: ReadonlyArray<{ readonly hostId: string; readonly input: Input }>,
  calculate: (input: Input) => Output,
  same: (left: Input, right: Input) => boolean,
  retainEqualOutput: boolean,
): readonly Output[] {
  const [previous, setPrevious] = useState(() => ({
    entries: new Map<string, { input: Input; output: Output }>(),
    outputs: [] as readonly Output[],
  }));
  const entries = new Map<string, { input: Input; output: Output }>();
  const occurrences = new Map<string, number>();
  let changed = previous.entries.size !== items.length;
  const outputs: Output[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const { hostId, input } = items[index];
    const occurrence = occurrences.get(hostId) ?? 0;
    occurrences.set(hostId, occurrence + 1);
    const key = JSON.stringify([hostId, occurrence]);
    const old = previous.entries.get(key);
    const unchanged = old !== undefined && same(old.input, input);
    const output = unchanged ? old.output : calculate(input);
    const entry =
      old !== undefined &&
      (unchanged || (retainEqualOutput && Object.is(old.output, output)))
        ? old
        : { input, output };
    entries.set(key, entry);
    if (entry !== old || entry.output !== previous.outputs[index])
      changed = true;
    outputs.push(entry.output);
  }
  if (!changed) return previous.outputs;
  setPrevious({ entries, outputs });
  return outputs;
}

function parseReadinessSnapshot(snapshot: string): ReactiveHostReadiness[] {
  const value: unknown = JSON.parse(snapshot);
  if (!Array.isArray(value)) return [];
  return value.map((item: unknown) => {
    const parts: readonly unknown[] = Array.isArray(item) ? item : [];
    const hostId = typeof parts[0] === "string" ? parts[0] : null;
    const requestContextUserId = typeof parts[1] === "string" ? parts[1] : null;
    const hasRpcEndpoint = parts[2] === true;
    const isReady = parts[3] === true;
    return {
      hostId,
      requestContextUserId,
      isReady,
      hasRpcEndpoint,
      canExecute: parts[4] === true,
    };
  });
}

/**
 * Each named host's requester, readiness, lease and directory verdict, kept
 * current by the host rows, the leases, the directory and the remote
 * sessions. Subscribes to none of them while no host is named.
 */
export function useFleetHostReach(hostIds: ReadonlyArray<string>): FleetReach {
  const binding = useHostBinding();
  const active = hostIds.length > 0;
  const subscribeAuth = useCallback(
    (notify: () => void) =>
      active ? useAuthStore.subscribe(notify) : () => {},
    [active],
  );
  const authSnapshot = useCallback(
    () =>
      active ? (useAuthStore.getState().contextMetadata?.userId ?? null) : null,
    [active],
  );
  const userId = useSyncExternalStore(
    subscribeAuth,
    authSnapshot,
    authSnapshot,
  );
  const subscribeLeases = useCallback(
    (notify: () => void) =>
      active ? useSelectionAuthorityStore.subscribe(notify) : () => {},
    [active],
  );
  const leasesSnapshot = useCallback(
    () => hostIds.map((hostId) => (isLeaseDead(hostId) ? "1" : "0")).join(""),
    [hostIds],
  );
  const deadHosts = useSyncExternalStore(
    subscribeLeases,
    leasesSnapshot,
    leasesSnapshot,
  );
  const { entries, loading } = useHostDirectoryReading(active);
  const entriesByHost = useMemo(() => {
    const byHost = new Map<string, NonNullable<typeof entries>[number]>();
    for (const entry of entries ?? []) {
      if (!byHost.has(entry.hostId)) byHost.set(entry.hostId, entry);
    }
    return byHost;
  }, [entries]);
  const clients = usePerHostMemo(
    hostIds.map((hostId) => ({
      hostId,
      input: { binding, hostId },
    })),
    (item) => resolveNamedHostClient(item.binding, item.hostId),
    (a, b) => a.binding === b.binding,
    true,
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!active) return () => {};
      const a = subscribeRemoteSessionReadiness(notify);
      const b = poolSessionPresence.subscribe(notify);
      return () => {
        a();
        b();
      };
    },
    [active],
  );
  const subscribeRows = useCallback(
    (notify: () => void) =>
      active ? subscribeAnyHostRowChanged(notify) : () => {},
    [active],
  );
  const readinessSnapshot = useCallback(
    () =>
      JSON.stringify(
        clients.map((client) => {
          const {
            hostId,
            requestContextUserId,
            hasRpcEndpoint,
            isReady,
            canExecute,
          } = readHostReadiness(client);
          return [
            hostId,
            requestContextUserId,
            hasRpcEndpoint,
            isReady,
            canExecute,
          ];
        }),
      ),
    [clients],
  );
  const readiness = useSyncExternalStore(
    subscribeRows,
    readinessSnapshot,
    readinessSnapshot,
  );
  const directoryReadiness = useMemo(
    () => parseReadinessSnapshot(readiness),
    [readiness],
  );
  const directoryKeys = useMemo(
    () =>
      hostIds.map((hostId) => {
        const entry = entriesByHost.get(hostId);
        if (entries === undefined)
          return { key: "undefined", sessionSensitive: false };
        if (entries.length === 0)
          return { key: "empty", sessionSensitive: false };
        if (entry === undefined)
          return { key: "absent", sessionSensitive: false };
        const booting = isLocalHostBootingEntry(entry);
        const unavailability = hostUnavailability(entry);
        return {
          key: `${booting}:${unavailability}`,
          sessionSensitive:
            hostId !== POOL_HOST_ID &&
            !isUnknownHost(hostId) &&
            !booting &&
            unavailability === "offline",
        };
      }),
    [hostIds, entries, entriesByHost],
  );
  const sessionSnapshot = useCallback(
    () =>
      hostIds
        .map((hostId, index) => {
          const restarting =
            hostId === POOL_HOST_ID &&
            poolSessionPresence.isRestartExpected(hostId);
          const needsSession =
            restarting || directoryKeys[index].sessionSensitive;
          return `${needsSession && hasReadyRemoteSession(hostId) ? "1" : "0"}${restarting ? "1" : "0"}`;
        })
        .join(""),
    [hostIds, directoryKeys],
  );
  const sessions = useSyncExternalStore(
    subscribe,
    sessionSnapshot,
    sessionSnapshot,
  );
  const verdicts = usePerHostMemo(
    hostIds.map((hostId, index) => {
      const entry = entriesByHost.get(hostId);
      const directoryKey = directoryKeys[index].key;
      return {
        hostId,
        input: {
          hostId,
          entry,
          loading,
          directoryKey,
          session: sessions.slice(index * 2, index * 2 + 2),
        },
      };
    }),
    (item) => {
      if (
        item.directoryKey === "absent" &&
        item.hostId !== POOL_HOST_ID &&
        !isUnknownHost(item.hostId)
      ) {
        return false;
      }
      const directory = item.entry === undefined ? [] : [item.entry];
      return (
        hostDirectoryVerdict({
          hostId: item.hostId,
          directory: item.directoryKey === "undefined" ? undefined : directory,
          directoryLoading: item.loading,
          hasReadySession: item.session[0] === "1",
          poolRestartExpected: item.session[1] === "1",
        }).status === "reachable"
      );
    },
    (a, b) =>
      a.directoryKey === b.directoryKey &&
      a.loading === b.loading &&
      a.session === b.session,
    false,
  );
  const hostInputs = useStableValue(
    directoryReadiness.map((readiness, index) => ({
      readiness,
      reachable: verdicts[index],
    })),
    (left, right) =>
      left.length === right.length &&
      left.every((a, i) => {
        const b = right[i];
        return (
          a.reachable === b.reachable &&
          a.readiness.hostId === b.readiness.hostId &&
          a.readiness.requestContextUserId ===
            b.readiness.requestContextUserId &&
          a.readiness.hasRpcEndpoint === b.readiness.hasRpcEndpoint &&
          a.readiness.isReady === b.readiness.isReady &&
          a.readiness.canExecute === b.readiness.canExecute
        );
      }),
  );
  const hosts = useMemo(
    () =>
      hostInputs.map(
        ({ readiness: hostReadiness, reachable }, index): FleetHostReach => ({
          client: clients[index],
          readiness: hostReadiness,
          dead: deadHosts[index] === "1",
          reachable,
        }),
      ),
    [hostInputs, clients, deadHosts],
  );
  return { userId, hosts };
}
