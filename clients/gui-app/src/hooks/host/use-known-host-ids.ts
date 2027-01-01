import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useHostBinding } from "@/lib/host";

/** Includes computers known to the directory even while their rows are unavailable. */
export function useKnownHostIds(): readonly string[] | null {
  return useHostIds("knownHostIds");
}

export function useCompleteHostIds(): readonly string[] | null {
  return useHostIds("completeHostIds");
}

// A stable key lets a coverage change notify subscribers even when the
// same rows are visible before and after the directory settles.
function useHostIds(
  read: "knownHostIds" | "completeHostIds",
): readonly string[] | null {
  const directory = useHostBinding()?.directory ?? null;
  const subscribe = useCallback(
    (callback: () => void) => {
      if (directory === null) return () => undefined;
      const subscription = directory.onChange(() => {
        callback();
      });
      return () => {
        subscription.dispose();
      };
    },
    [directory],
  );
  const getSnapshot = useCallback(
    () => directory?.[read]()?.join("\n") ?? null,
    [directory, read],
  );
  const key = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(
    () => (key === null ? null : key.split("\n").filter((id) => id !== "")),
    [key],
  );
}
