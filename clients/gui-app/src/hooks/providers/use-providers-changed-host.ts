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
  readonly holds: Map<string, number>;
  /** The held computers whose connected stream says when their status changed. */
  readonly announcingStatus: Set<string>;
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
    holds: new Map(),
    announcingStatus: new Set(),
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

export function setHostAnnouncesEnvironmentStatus(
  queryClient: QueryClient,
  hostId: string,
  announces: boolean,
): void {
  const hosts = providersChangedHostsFor(queryClient);
  if (hosts.announcingStatus.has(hostId) === announces) return;
  if (announces) hosts.announcingStatus.add(hostId);
  else hosts.announcingStatus.delete(hostId);
  for (const listener of hosts.listeners) listener();
}

/**
 * Whether this window now hears when `hostId`'s `environment.status` changes.
 * A host that says so says it once at the start of every subscription, so one
 * such message on the current connection proves both that the host can and that
 * it is listening for the next change. An open stream alone proves neither.
 */
export function useHostAnnouncesEnvironmentStatus(
  hostId: string | null,
): boolean {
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
  const getSnapshot = useCallback(
    () => hostId !== null && hosts.announcingStatus.has(hostId),
    [hosts, hostId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
