import { useSyncExternalStore } from "react";
import { AppState, type NativeEventSubscription } from "react-native";

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let states: NativeEventSubscription | null = null;
let second = 0;

function tick() {
  second = Math.floor(Date.now() / 1000);
  for (const listener of listeners) listener();
}
function run() {
  const wanted = listeners.size > 0 && AppState.currentState !== "background";
  if (wanted && timer === null) {
    timer = setInterval(tick, 1000);
    tick();
  } else if (!wanted && timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  states ??= AppState.addEventListener("change", run);
  run();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    run();
    states?.remove();
    states = null;
  };
}

/**
 * Whole seconds since `from`, less the time spent waiting. Every clock on
 * screen shares one timer, which stops with the last of them and while the
 * app is in the background.
 */
export function useElapsed(
  from: number,
  pausedMs: number,
  pausedSince: number | null,
): number {
  useSyncExternalStore(subscribe, () => second);
  const until = pausedSince ?? Date.now();
  return Math.max(0, Math.floor((until - from - pausedMs) / 1000));
}
