import { useSyncExternalStore } from "react";
import type { SystemTabModalApi } from "@/stores/tabs/use-system-tab-modal";

/**
 * Global handle that lets framework-free modules (router adapter,
 * keybinding dispatch, command-palette sources) drive the modal
 * without owning a React hook context. The `SystemTabModalHost`
 * publishes the live API on mount and clears it on unmount.
 */
let currentApi: SystemTabModalApi | null = null;
const listeners = new Set<() => void>();

export function setSystemTabModalApi(api: SystemTabModalApi | null): void {
  currentApi = api;
  for (const listener of [...listeners]) listener();
}

export function getSystemTabModalApi(): SystemTabModalApi | null {
  return currentApi;
}

/**
 * Whether an API is published right now, for a surface that must not offer a
 * Settings navigation before there is a host to receive it: the host mounts
 * behind `HostReadyGate`, so on a cold launch nothing framework-free can
 * open Settings until the gate lifts - `navigateToSettingsSection` no-ops
 * instead, and a surface that already acted on that no-op (a permanent
 * toast that dismissed itself) has nothing to retry with. Re-renders on
 * publish and on clear.
 */
export function useSystemTabModalApiPublished(): boolean {
  return useSyncExternalStore(subscribe, isPublished, isPublished);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function isPublished(): boolean {
  return currentApi !== null;
}

/**
 * Whether the app is up past the host-readiness gate on an ordinary route
 * (`useDefaultHostGateOpen`), published by `SystemTabModalHost`. Settings and
 * History open as modals only then: before it, the gate shows Settings only as
 * its routed page, and a modal over a page the gate holds back would be lost.
 */
let systemModalsAvailable = false;
const availabilityListeners = new Set<() => void>();

export function setSystemModalsAvailable(available: boolean): void {
  if (systemModalsAvailable === available) return;
  systemModalsAvailable = available;
  for (const listener of [...availabilityListeners]) listener();
}

export function areSystemModalsAvailable(): boolean {
  return systemModalsAvailable;
}

export function useSystemModalsAvailable(): boolean {
  return useSyncExternalStore(
    subscribeAvailability,
    areSystemModalsAvailable,
    areSystemModalsAvailable,
  );
}

function subscribeAvailability(listener: () => void): () => void {
  availabilityListeners.add(listener);
  return () => {
    availabilityListeners.delete(listener);
  };
}

/**
 * How many times Settings or History has been asked to open in this window
 * (`openSettings`, `openHistory`, a Settings or History intent, a /settings or
 * /epics link). A page handing over to its modal after stepping back notes it
 * when it starts, and opens nothing if a newer request came in meanwhile: the
 * person asked for something since.
 */
let systemModalRequests = 0;

export function noteSystemModalRequest(): void {
  systemModalRequests += 1;
}

export function systemModalRequestCount(): number {
  return systemModalRequests;
}
