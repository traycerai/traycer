import { useState } from "react";
import { BY_DAY } from "./history-entries";
import { BY_PROVIDERS } from "./installed-skills";
import type { TableSort } from "./table-sort";
import { useKeptRowsView, type KeptRowsView } from "./use-table-rows";

export type WaitingSort = "name" | "what" | "from" | "who" | "when";
/** How Needs approval opens and a review steps through it, which is how its rows come. */
export const NEWEST_FIRST: TableSort<WaitingSort> = {
  column: "when",
  reversed: false,
};

export interface KeptWaitingView extends KeptRowsView {
  readonly sort: TableSort<WaitingSort>;
  readonly onSort: (sort: TableSort<WaitingSort>) => void;
}

/** The computer that Installed lists, once one was picked there. */
export interface KeptComputer {
  /** The one picked in Settings then: another pick there opens Installed on that one. */
  readonly over: string | null;
  readonly hostId: string | null;
}

export interface KeptInstalledView extends KeptRowsView {
  readonly computer: KeptComputer | null;
  readonly onComputer: (computer: KeptComputer) => void;
}

/**
 * What the person set on Needs approval, History and Installed. Held by the
 * page, so that it is still there after a visit to another tab.
 */
export function useKeptTables(): {
  readonly needsApproval: KeptWaitingView;
  readonly history: KeptRowsView;
  readonly installed: KeptInstalledView;
} {
  const waiting = useKeptRowsView(null);
  const [sort, onSort] = useState(NEWEST_FIRST);
  const history = useKeptRowsView(BY_DAY);
  const installed = useKeptRowsView(BY_PROVIDERS);
  const [computer, onComputer] = useState<KeptComputer | null>(null);
  return {
    needsApproval: {
      ...waiting,
      sort,
      onSort,
      onReset: () => {
        waiting.onReset();
        onSort(NEWEST_FIRST);
      },
    },
    history,
    installed: { ...installed, computer, onComputer },
  };
}
