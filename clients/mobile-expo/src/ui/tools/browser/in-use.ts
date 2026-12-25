import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

function subscribe(listener: () => void) {
  const subscription = AppState.addEventListener("change", listener);
  return () => subscription.remove();
}

/** Whether the app is on screen, whatever covers the calling screen. */
export function useInUse(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => AppState.currentState !== "background",
  );
}
