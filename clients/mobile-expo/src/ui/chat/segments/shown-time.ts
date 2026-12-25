import { useSyncExternalStore } from "react";

let shown: string | null = null;
const listeners = new Set<() => void>();

function show(key: string | null) {
  if (shown === key) return;
  shown = key;
  for (const listener of listeners) listener();
}

export function toggleTime(key: string) {
  show(shown === key ? null : key);
}

export function hideTime() {
  show(null);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether this bubble's own time is showing. One shows at a time. */
export function useTimeShown(key: string): boolean {
  return useSyncExternalStore(subscribe, () => shown === key);
}
