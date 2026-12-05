import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  indicatorGeneration,
  subscribeIndicatorGeneration,
} from "@/lib/notifications/notification-indicator-generation";

export function useIndicatorGeneration(): number {
  const client = useQueryClient();
  const subscribe = useCallback(
    (listener: () => void) => subscribeIndicatorGeneration(client, listener),
    [client],
  );
  const getSnapshot = useCallback(() => indicatorGeneration(client), [client]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
