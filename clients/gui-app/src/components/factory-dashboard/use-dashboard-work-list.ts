import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { FactoryWorkLabel } from "@traycer/protocol/host/factory-dashboard";
import type {
  DashboardWorkListOpener,
  DashboardWorkRequest,
  DashboardWorkRequestOpener,
} from "@/components/factory-dashboard/dashboard-tab-scope";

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

export function useDashboardWorkList(input: {
  readonly tabId: string;
  /** What scrolls: the open tab's panel. */
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly openWork: (() => void) | null;
  /** The open tab's label filter, which its counts are under. */
  readonly labels: readonly FactoryWorkLabel[] | null;
  /** Puts it on the Work tab, so the list has as many rows as were counted. */
  readonly onWorkLabels: (labels: readonly FactoryWorkLabel[] | null) => void;
}): DashboardWorkList {
  const { tabId, scroller, openWork, labels, onWorkLabels } = input;
  const [request, setRequest] = useState<DashboardWorkRequest | null>(null);
  const left = useRef<LeftPlace | null>(null);
  const shown = tabId === WORK_TAB ? request : null;
  const isShown = shown !== null;
  useLayoutEffect(() => {
    if (isShown) {
      scroller.current?.scrollTo({ top: 0 });
      return;
    }
    const back = left.current;
    if (back === null) return;
    left.current = null;
    returnTo(scroller, back);
  }, [isShown, scroller]);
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
      openRequest({ basis: "delivered", state, kinds: null, labels: null }),
    [openRequest],
  );
  const canOpen = openWork !== null;
  const close = useCallback(() => setRequest(null), []);
  const drop = useCallback(() => {
    left.current = null;
    setRequest(null);
  }, []);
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
