import { useSyncExternalStore } from "react";
import {
  appliedClearCount,
  subscribeAppliedClear,
} from "@/lib/persist/preference-storage";

/**
 * How many clears this window has applied: an open editor empties when it
 * moves, since everything it was showing is gone in every window by then.
 * The window's preferences opening never moves it.
 */
export function useAppliedClearCount(): number {
  return useSyncExternalStore(subscribeAppliedClear, appliedClearCount);
}
