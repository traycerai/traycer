import { createContext, useContext, useSyncExternalStore } from "react";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import {
  FLAGGED_NEEDS_YOU,
  useTaskNeedsYouCountAlone,
  type NeedsYouReading,
} from "./task-needs-you-counts";
import type { KeyedSource } from "./keyed-source";

/** A list's needs-you counts, computed once for the whole list (`TaskNeedsYouCountsScope`). */
export const TaskNeedsYouCountsContext =
  createContext<KeyedSource<number> | null>(null);

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * How many conversations wait on the person in task `epicId`: its number in
 * the list's {@link TaskNeedsYouCountsScope}, or outside one (a drag's
 * overlay) counted for that task alone. `0` where its requests are known and
 * count for nothing (a hidden chat's); `null` where it has none to count, and
 * for no task.
 */
function useTaskNeedsYouCount(epicId: string | null): number | null {
  const source = useContext(TaskNeedsYouCountsContext);
  const listed = useSyncExternalStore(
    source?.subscribe ?? NO_SUBSCRIPTION,
    () =>
      source === null || epicId === null ? null : (source.get(epicId) ?? null),
    () => null,
  );
  const alone = useTaskNeedsYouCountAlone(source === null ? epicId : null);
  return source === null ? alone : listed;
}

/**
 * What a phone row's amber pill draws: how many conversations wait (counted),
 * or, where the task's indicator says it waits but no prompt can be counted
 * (one this app cannot read, so no request is known at all), a flag: one,
 * saying "Needs you". A request known and not counted (a hidden chat's, or
 * one its own chat's live session answered) is no such gap and draws nothing;
 * another chat's live session answers nothing for it.
 * `null` while nothing waits.
 */
export function useTaskNeedsYouReading(
  epicId: string | null,
  indicator: NotificationIndicatorState,
): NeedsYouReading | null {
  const count = useTaskNeedsYouCount(epicId);
  if (count !== null && count > 0) return { count, counted: true };
  // Known to count for nothing: no flag stands in for it.
  if (count === 0) return null;
  const waiting = indicator.pendingApproval || indicator.pendingInterview;
  return epicId !== null && waiting ? FLAGGED_NEEDS_YOU : null;
}
