import { useSyncExternalStore } from "react";
import { preferenceStorage } from "@/lib/persist/preference-storage";

/**
 * The clear revision this window has heard, read again when `key`'s record
 * is reset: an open editor of that record empties when it moves, since the
 * record it was showing is gone in every window.
 */
export function useHeardClearRevision(key: string): number {
  return useSyncExternalStore(
    (onChange) => preferenceStorage.subscribe(key, onChange),
    () => preferenceStorage.writeClearRevision(),
  );
}
