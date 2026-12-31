import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { CloudEpicTasksQueryResult } from "@/hooks/epics/use-cloud-epic-tasks-query";
import {
  holdFirstPage,
  observeFirstPage,
  type RefreshReason,
} from "@/lib/cloud-epic-tasks-query/first-page-refresh";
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
  readonly filtersOpen?: boolean;
  /**
   * Whether its page is also read once per interval. A list whose rows are
   * being picked must not move, so it holds the page for every list on it.
   */
  readonly ticks: boolean;
}

type Read = (minAgeMs: number, reason: RefreshReason) => void;

interface TickingList {
  readonly ticks: boolean | "picker";
  readonly filtersOpen: () => boolean;
  readonly read: Read;
}

interface TickingPage {
  readonly lists: Set<TickingList>;
  stop?: (() => void) | undefined;
}

/** The lists sharing a page in this window share its timer and selection
 * hold. A picker can show counts but never starts a timer of its own. */
const tickingPages = new Map<string, TickingPage>();

function held(page: TickingPage): boolean {
  return Array.from(page.lists).some((list) => list.ticks === false);
}

function joinPage(pageIdentity: string, list: TickingList): () => void {
  const page: TickingPage = tickingPages.get(pageIdentity) ?? {
    lists: new Set(),
  };
  tickingPages.set(pageIdentity, page);
  page.lists.add(list);
  const release =
    list.ticks === false ? holdFirstPage(pageIdentity, "selection") : null;
  const stopObserving = observeFirstPage(pageIdentity, () =>
    list.read(0, "resume"),
  );
  if (list.ticks !== "picker" && !page.stop) {
    page.stop = startVisibleInterval({
      tick: () => {
        const lists = Array.from(page.lists);
        const reader = lists.find((item) => item.ticks === true);
        if (!reader || held(page)) return;
        reader.read(
          TICK_PAGE_MIN_AGE_MS,
          lists.some((item) => item.filtersOpen()) ? "list" : "tick",
        );
      },
      intervalMs: TASK_LIST_REFRESH_INTERVAL_MS,
      fireOnShow: false,
    });
  }
  return () => {
    page.lists.delete(list);
    if (!Array.from(page.lists).some((item) => item.ticks !== "picker")) {
      page.stop?.();
      page.stop = undefined;
    }
    if (page.lists.size === 0) tickingPages.delete(pageIdentity);
    stopObserving();
    release?.();
  };
}

/** Register before passive effects ask to refresh a page. Ordinary list
 * mounts retain their existing age check. Opening filters shares the timer's
 * selection hold, including when it is another view that holds the page. */
function usePageRegistration(
  list: RefreshableList,
  onScreen: boolean,
  ticks: TickingList["ticks"],
  filtersOpen: boolean,
) {
  const { pageIdentity, refetchOnScreen } = list;
  const wantsCounts = useEffectEvent(() => filtersOpen);
  const read = useEffectEvent((age: number, reason: Parameters<Read>[1]) => {
    void refetchOnScreen(age, reason);
  });
  useLayoutEffect(() => {
    if (!onScreen) return;
    return joinPage(pageIdentity, {
      ticks,
      filtersOpen: () => wantsCounts(),
      read: (age, reason) => read(age, reason),
    });
  }, [onScreen, ticks, pageIdentity]);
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
  const { pageIdentity } = input.list;
  const filtersOpen = input.filtersOpen === true;
  usePageRegistration(input.list, onScreen, ticks, filtersOpen);
  const read = useEffectEvent((age: number, reason: "list" | "filters") => {
    void input.list.refetchOnScreen(age, reason);
  });
  const previousPage = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousPage.current;
    previousPage.current = onScreen ? pageIdentity : null;
    if (!onScreen) return;
    // Returning to a cached filter (including Clear) needs its counts too.
    if (filtersOpen || (previous !== null && previous !== pageIdentity)) {
      read(0, "filters");
    } else if (previous === null) {
      read(SHOWN_LIST_MAX_AGE_MS, "list");
    }
  }, [onScreen, pageIdentity, filtersOpen]);
}

const lastPageByOpening = new WeakMap<object, string>();

/**
 * Pickers read once per opening and never start a timer. The split picker
 * also checks for carried counts on page changes and when filters open.
 */
export function usePickerListRefresh(input: {
  /** One object for as long as the picker stays open; `null` while closed. */
  readonly opening: object | null;
  /** Its task rows are the ones on screen. */
  readonly showsTasks: boolean;
  readonly filtersOpen?: boolean;
  readonly list: RefreshableList;
}): void {
  const { opening, showsTasks } = input;
  const { pageIdentity } = input.list;
  const { filtersOpen } = input;
  const split = filtersOpen !== undefined;
  usePageRegistration(
    input.list,
    opening !== null && showsTasks && split,
    "picker",
    filtersOpen === true,
  );
  const read = useEffectEvent((age: number) => {
    void input.list.refetchOnScreen(age, split ? "filters" : "list");
  });
  useEffect(() => {
    if (opening === null || !showsTasks) return;
    const previous = lastPageByOpening.get(opening);
    const first = previous === undefined;
    const changedPage = split && previous !== pageIdentity;
    if (!first && !filtersOpen && !changedPage) return;
    lastPageByOpening.set(opening, pageIdentity);
    // After opening, age alone never warrants another read.
    read(first ? SHOWN_LIST_MAX_AGE_MS : Infinity);
  }, [opening, showsTasks, filtersOpen, pageIdentity, split]);
}
