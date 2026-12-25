import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { FactoryWorkLabel } from "@traycer/protocol/host/factory-dashboard";
import type {
  DashboardWorkListOpener,
  DashboardWorkRequest,
  DashboardWorkRequestOpener,
} from "@/components/factory-dashboard/dashboard-tab-scope";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const WORK_TAB = "work";

/** The list of all work that stands in for the Work tab's charts. */
export interface DashboardWorkList {
  /** What the list was opened for; `null` while the charts are shown. */
  readonly shown: DashboardWorkRequest | null;
  /** The openers are `null` while the Work tab is removed. */
  readonly openWorkList: DashboardWorkListOpener | null;
  readonly openWorkRequest: DashboardWorkRequestOpener | null;
  /** Back to the charts, where they were left. */
  readonly close: () => void;
  /** The tab row took over: the charts are back the next time. */
  readonly drop: () => void;
}

/** Where the charts were, and what was pressed there. */
interface LeftPlace {
  readonly top: number;
  readonly opener: Element | null;
}

/** What the list can have seen change since the tab's figures were read. */
const WORK_READS = [
  "host.factory.metrics",
  "host.work.items.list",
  "host.work.agents",
] as const;

export function useDashboardWorkList(input: {
  readonly epicId: string;
  readonly tabId: string;
  /** What scrolls: the open tab's panel. */
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly openWork: (() => void) | null;
  /** The open tab's label filter, which its counts are under. */
  readonly labels: readonly FactoryWorkLabel[] | null;
  /** Puts it on the Work tab, so the list has as many rows as were counted. */
  readonly onWorkLabels: (labels: readonly FactoryWorkLabel[] | null) => void;
}): DashboardWorkList {
  const { epicId, tabId, scroller, openWork, labels, onWorkLabels } = input;
  const queryClient = useQueryClient();
  const [request, setRequest] = useState<DashboardWorkRequest | null>(null);
  const left = useRef<LeftPlace | null>(null);
  const shown = tabId === WORK_TAB ? request : null;
  const isShown = shown !== null;
  // Work went while its list was open: once it is back it shows its charts.
  if (request !== null && openWork === null) setRequest(null);
  useLayoutEffect(() => {
    if (isShown) {
      scroller.current?.scrollTo({ top: 0 });
      return;
    }
    const back = left.current;
    if (back === null) return;
    left.current = null;
    // Work went while its list was open: the tab now shown starts at its top.
    if (tabId !== WORK_TAB) {
      scroller.current?.scrollTo({ top: 0 });
      return;
    }
    returnTo(scroller, back);
  }, [isShown, scroller, tabId]);
  const openRequest = useCallback(
    (next: DashboardWorkRequest): void => {
      left.current = {
        top: tabId === WORK_TAB ? scrollTopOf(scroller) : 0,
        opener: document.activeElement,
      };
      setRequest(next);
      if (tabId === WORK_TAB) return;
      onWorkLabels(labels);
      openWork?.();
    },
    [labels, onWorkLabels, openWork, scroller, tabId],
  );
  const openList = useCallback(
    (state: DashboardWorkRequest["state"]): void =>
      openRequest({ title: null, state, kinds: null, labels: null }),
    [openRequest],
  );
  const canOpen = openWork !== null;
  // The list reads the newest; the tab's figures, read before, must agree.
  const close = useCallback(() => {
    setRequest(null);
    void queryClient.invalidateQueries({
      predicate: ({ queryKey }) =>
        WORK_READS.some((method) =>
          hostQueryKeys.matchesTaskMethodOnAnyHost(queryKey, method, epicId),
        ),
    });
  }, [epicId, queryClient]);
  // Only a list that was open read newer work than the figures.
  const drop = useCallback(() => {
    left.current = null;
    if (request !== null) close();
  }, [close, request]);
  return useMemo(
    () => ({
      shown,
      openWorkList: canOpen ? openList : null,
      openWorkRequest: canOpen ? openRequest : null,
      close,
      drop,
    }),
    [canOpen, close, drop, openList, openRequest, shown],
  );
}

function scrollTopOf(scroller: RefObject<HTMLDivElement | null>): number {
  return scroller.current?.scrollTop ?? 0;
}

function returnTo(
  scroller: RefObject<HTMLDivElement | null>,
  place: LeftPlace,
): void {
  const panel = scroller.current;
  if (panel === null) return;
  panel.scrollTo({ top: place.top });
  const { opener } = place;
  const stillThere = opener instanceof HTMLElement && panel.contains(opener);
  (stillThere ? opener : panel).focus({ preventScroll: true });
}
