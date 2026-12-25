import { useEffect, useEffectEvent } from "react";
import type { CloudEpicTasksQueryResult } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

/** How often a task list on screen reads its page again. */
export const TASK_LIST_REFRESH_INTERVAL_MS = 15_000;
/** A list just shown keeps a page read this recently. */
const SHOWN_PAGE_MAX_AGE_MS = 3_000;
/**
 * Two lists on screen can show one page (the phone's sidebar beside History).
 * Each keeps its own time, so a tick leaves a page the other has just read.
 */
const TICK_PAGE_MIN_AGE_MS = TASK_LIST_REFRESH_INTERVAL_MS / 2;

export interface OnScreenList {
  readonly onScreen: boolean;
  /**
   * Whether it also reads once per interval. Without that it only reads when
   * shown, as a picker that is open for a moment does, or a list whose rows
   * are being picked and must not move.
   */
  readonly ticks: boolean;
}

/**
 * Keeps a task list current while the person can see it: one read when it
 * comes on screen or turns to another request, then one per interval. Off
 * screen it reads nothing.
 */
export function useOnScreenListRefresh(
  input: OnScreenList & {
    readonly list: Pick<
      CloudEpicTasksQueryResult,
      "pageIdentity" | "refetchOnScreen"
    >;
  },
): void {
  const { onScreen, ticks } = input;
  const { pageIdentity, refetchOnScreen } = input.list;
  const read = useEffectEvent((minAgeMs: number) => {
    void refetchOnScreen(minAgeMs);
  });
  useEffect(() => {
    if (onScreen) read(SHOWN_PAGE_MAX_AGE_MS);
  }, [onScreen, pageIdentity]);
  useEffect(() => {
    if (!onScreen || !ticks) return;
    return startVisibleInterval({
      tick: () => read(TICK_PAGE_MIN_AGE_MS),
      intervalMs: TASK_LIST_REFRESH_INTERVAL_MS,
      fireOnShow: false,
    });
  }, [onScreen, ticks]);
}
