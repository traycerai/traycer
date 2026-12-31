import { useSyncExternalStore } from "react";
import {
  isPreferenceServed,
  preferenceStorage,
} from "@/lib/persist/preference-storage";

/**
 * Whether main has served `key`'s record to this window. Until then the store
 * behind it holds its defaults, which say nothing about the person.
 */
export function usePreferenceServed(key: string): boolean {
  const served = (): boolean => isPreferenceServed(key);
  return useSyncExternalStore(
    (listener) => {
      let listening = true;
      void preferenceStorage.whenServed(key).then(() => {
        if (listening) listener();
      });
      return () => {
        listening = false;
      };
    },
    served,
    served,
  );
}
