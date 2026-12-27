import { useState } from "react";
import { BY_DAY } from "./history-entries";
import { BY_PROVIDERS } from "./installed-skills";
import type { TableSort } from "./table-sort";
import { useKeptRowsView, type KeptRowsView } from "./use-table-rows";

/** "waiting", the longest waiting first, is how the table opens and a review steps through it. */
export type WaitingSort = "waiting" | "name" | "what" | "from" | "who" | "when";
export const LONGEST_WAITING: TableSort<WaitingSort> = {
  column: "waiting",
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
  const [sort, onSort] = useState(LONGEST_WAITING);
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
        onSort(LONGEST_WAITING);
      },
    },
    history,
    installed: { ...installed, computer, onComputer },
  };
}
