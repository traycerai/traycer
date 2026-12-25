import { useLayoutEffect } from "react";
import type { UseHistoryQueryResult } from "@/hooks/home/use-history-query";
import {
  useOnScreenListRefresh,
  type OnScreenList,
} from "@/hooks/home/use-on-screen-list-refresh";
import { markHistoryActivityHandled } from "@/hooks/home/use-optimistic-activity-history-items";

/**
 * {@link useOnScreenListRefresh} for a list that also runs the activity layer.
 * Apart from it, so that the other lists do not load that layer.
 */
export function useOnScreenHistoryRefresh(
  input: OnScreenList & {
    readonly history: Pick<
      UseHistoryQueryResult,
      | "hostId"
      | "currentUserId"
      | "activityRefreshScope"
      | "pageIdentity"
      | "refetchOnScreen"
    >;
  },
): void {
  const { onScreen, ticks, history } = input;
  const { hostId, currentUserId, activityRefreshScope } = history;
  // A layout effect, so it is done before the activity layer's own effects
  // decide what a list that has just come on screen is owed.
  useLayoutEffect(() => {
    if (!onScreen || currentUserId === null) return;
    markHistoryActivityHandled({
      hostId,
      userId: currentUserId,
      refreshScope: activityRefreshScope,
    });
  }, [onScreen, hostId, currentUserId, activityRefreshScope]);
  useOnScreenListRefresh({ onScreen, ticks, list: history });
}
