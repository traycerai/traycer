import { useEffect, useEffectEvent } from "react";
import type { CloudEpicTasksQueryResult } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

/** How often a task list on screen reads its page again. */
export const TASK_LIST_REFRESH_INTERVAL_MS = 15_000;
/** A list just shown keeps a page read this recently. */
export const SHOWN_LIST_MAX_AGE_MS = 3_000;
/** A tick leaves a page that something else has just read. */
const TICK_PAGE_MIN_AGE_MS = TASK_LIST_REFRESH_INTERVAL_MS / 2;

type RefreshableList = Pick<
  CloudEpicTasksQueryResult,
  "pageIdentity" | "refetchOnScreen"
>;

export interface OnScreenList {
  readonly onScreen: boolean;
  /**
   * Whether it also reads once per interval. A list whose rows are being
   * picked must not move, so it only reads when shown.
   */
  readonly ticks: boolean;
}

interface TickingPage {
  readonly reads: Set<() => void>;
  readonly stop: () => void;
}

/**
 * The pages this window's lists on screen show, each with one timer. Two lists
 * can show one page (the phone's sidebar beside History), and it is read once
 * per interval for both.
 */
const tickingPages = new Map<string, TickingPage>();

function readPageEveryInterval(
  pageIdentity: string,
  read: () => void,
): () => void {
  const page = tickingPages.get(pageIdentity) ?? startTicking(pageIdentity);
  page.reads.add(read);
  return () => {
    page.reads.delete(read);
    if (page.reads.size > 0) return;
    page.stop();
    tickingPages.delete(pageIdentity);
  };
}

function startTicking(pageIdentity: string): TickingPage {
  const reads = new Set<() => void>();
  const page: TickingPage = {
    reads,
    stop: startVisibleInterval({
      // Any one of the lists reads the page they share.
      tick: () => reads.values().next().value?.(),
      intervalMs: TASK_LIST_REFRESH_INTERVAL_MS,
      fireOnShow: false,
    }),
  };
  tickingPages.set(pageIdentity, page);
  return page;
}

/**
 * Keeps a task list current while the person can see it: one read when it
 * comes on screen or turns to another request, then one per interval. Off
 * screen it reads nothing.
 */
export function useOnScreenListRefresh(
  input: OnScreenList & { readonly list: RefreshableList },
): void {
  const { onScreen, ticks } = input;
  const { pageIdentity, refetchOnScreen } = input.list;
  const read = useEffectEvent((minAgeMs: number) => {
    void refetchOnScreen(minAgeMs);
  });
  useEffect(() => {
    if (onScreen) read(SHOWN_LIST_MAX_AGE_MS);
  }, [onScreen, pageIdentity]);
  useEffect(() => {
    if (!onScreen || !ticks) return;
    return readPageEveryInterval(pageIdentity, () =>
      read(TICK_PAGE_MIN_AGE_MS),
    );
  }, [onScreen, ticks, pageIdentity]);
}

/** The openings that have had their read. */
const readOpenings = new WeakSet<object>();

/**
 * Reads a picker's task list once per opening, when its tasks are first in
 * front of the person. It is open for a moment, so it neither ticks nor reads
 * again for another search.
 */
export function usePickerListRefresh(input: {
  /** One object for as long as the picker stays open; `null` while closed. */
  readonly opening: object | null;
  /** Its task rows are the ones on screen. */
  readonly showsTasks: boolean;
  readonly list: RefreshableList;
}): void {
  const { opening, showsTasks } = input;
  const { refetchOnScreen } = input.list;
  const read = useEffectEvent(() => {
    void refetchOnScreen(SHOWN_LIST_MAX_AGE_MS);
  });
  useEffect(() => {
    if (opening === null || !showsTasks || readOpenings.has(opening)) return;
    readOpenings.add(opening);
    read();
  }, [opening, showsTasks]);
}
