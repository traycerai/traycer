import { useSyncExternalStore } from "react";
import {
  appliedClearRevision,
  subscribeAppliedClear,
} from "@/lib/persist/preference-storage";

/**
 * The clear revision whose reset this window has finished: an open editor
 * empties when it moves, since everything it was showing is gone in every
 * window by then.
 */
export function useAppliedClearRevision(): number {
  return useSyncExternalStore(subscribeAppliedClear, appliedClearRevision);
}
