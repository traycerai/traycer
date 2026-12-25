import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import type { HostRpcRegistry } from "@/lib/host";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

export interface PublishedRuntime {
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  readonly stream: StreamRuntimeBinding | null;
  /** Where its reads are kept. */
  readonly queries: QueryClient;
}

let state: PublishedRuntime | null = null;
let waiting = 0;
const listeners = new Set<() => void>();

function tell(): void {
  for (const listener of listeners) listener();
}

/** Publishes a runtime until the answer is called, or another replaces it. */
export function publishRuntime(next: PublishedRuntime): () => void {
  state = next;
  tell();
  return () => {
    if (state !== next) return;
    state = null;
    tell();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The running reference runtime, `null` while it starts. Asking starts it. */
export function useRuntime(): PublishedRuntime | null {
  useEffect(() => {
    waiting += 1;
    tell();
    return () => {
      waiting -= 1;
      tell();
    };
  }, []);
  return useSyncExternalStore(subscribe, () => state);
}

export function useRuntimeWanted(): boolean {
  return useSyncExternalStore(subscribe, () => waiting > 0);
}
