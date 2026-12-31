import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

/**
 * The computers one window's query cache holds live provider reads for. A
 * provider change is announced only on the stream of the computer it happened
 * on, so the window listens on every computer whose lists it shows, not just
 * its default one. Keyed by query client because that cache is what the event
 * refreshes.
 */
interface ProvidersChangedHosts {
  readonly streams: Map<string, AbortController>;
  readonly holds: Map<string, number>;
  readonly listeners: Set<() => void>;
  snapshot: ReadonlyArray<string>;
}

const hostsByQueryClient = new WeakMap<QueryClient, ProvidersChangedHosts>();

function providersChangedHostsFor(
  queryClient: QueryClient,
): ProvidersChangedHosts {
  const existing = hostsByQueryClient.get(queryClient);
  if (existing !== undefined) return existing;
  const created: ProvidersChangedHosts = {
    streams: new Map(),
    holds: new Map(),
    listeners: new Set(),
    snapshot: [],
  };
  hostsByQueryClient.set(queryClient, created);
  return created;
}

function publish(hosts: ProvidersChangedHosts): void {
  hosts.snapshot = [...hosts.holds.keys()];
  for (const listener of hosts.listeners) listener();
}

function hold(hosts: ProvidersChangedHosts, hostId: string): () => void {
  const held = hosts.holds.get(hostId) ?? 0;
  hosts.holds.set(hostId, held + 1);
  if (held === 0) publish(hosts);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (hosts.holds.get(hostId) ?? 1) - 1;
    if (remaining > 0) {
      hosts.holds.set(hostId, remaining);
      return;
    }
    hosts.holds.delete(hostId);
    publish(hosts);
  };
}

/**
 * Keeps `hostId`'s provider-change stream open for this window while the
 * caller is mounted (`ProvidersChangedStreamMount` opens it). Every caller
 * naming one computer shares one subscription.
 */
export function useProvidersChangedHost(hostId: string | null): void {
  useProvidersChangedHosts(hostId === null ? [] : [hostId]);
}

export function useProvidersChangedHosts(hostIds: readonly string[]): void {
  const queryClient = useQueryClient();
  const key = hostIds.join("\n");
  useEffect(() => {
    if (key.length === 0) return;
    const hosts = providersChangedHostsFor(queryClient);
    const releases = key.split("\n").map((hostId) => hold(hosts, hostId));
    return () => {
      for (const release of releases) release();
    };
  }, [key, queryClient]);
}

/** The computers some caller of `useProvidersChangedHost` currently names. */
export function useProvidersChangedHostIds(): ReadonlyArray<string> {
  const hosts = providersChangedHostsFor(useQueryClient());
  const subscribe = useCallback(
    (listener: () => void) => {
      hosts.listeners.add(listener);
      return () => {
        hosts.listeners.delete(listener);
      };
    },
    [hosts],
  );
  const getSnapshot = useCallback(() => hosts.snapshot, [hosts]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Only a continuous subscription can vouch for a private read. A change
 * or gap permanently ends the previous interval, even across a reconnect. */
export function setProviderObservation(
  client: QueryClient,
  hostId: string,
  open: boolean,
): void {
  const hosts = providersChangedHostsFor(client);
  const previous = hosts.streams.get(hostId);
  if (open) hosts.streams.set(hostId, new AbortController());
  else hosts.streams.delete(hostId);
  previous?.abort();
  for (const listener of hosts.listeners) listener();
}

export function useProviderObservation(
  hostId: string | null,
): AbortSignal | null {
  const hosts = providersChangedHostsFor(useQueryClient());
  const subscribe = useCallback(
    (listener: () => void) => {
      hosts.listeners.add(listener);
      return () => {
        hosts.listeners.delete(listener);
      };
    },
    [hosts],
  );
  const read = () =>
    hostId ? (hosts.streams.get(hostId)?.signal ?? null) : null;
  return useSyncExternalStore(subscribe, read, read);
}
