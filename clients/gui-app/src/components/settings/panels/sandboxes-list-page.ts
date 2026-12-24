import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  SANDBOX_ROW_FILTER_NONE,
  type SandboxRowFilter,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  placeSandboxRows,
  samePlacement,
  type SandboxRowPlacement,
} from "@/lib/sandboxes/sandbox-row-placement";
import {
  clampSandboxesListPage,
  filterSandboxesList,
  sandboxSettingsRowAnchor,
  selectSandboxesListPage,
  useSandboxesPageView,
} from "@/stores/sandboxes/sandboxes-page-store";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";

export const SANDBOXES_PAGE_SIZE = 10;

interface SandboxesListPage {
  /** Every row the list shows, over all its pages. */
  readonly shownIds: readonly string[];
  /** Those and the rows ahead of them. */
  readonly total: number;
  readonly page: number;
  /** Whether the item at `index`, counted over `total`, is on this page. */
  readonly onPage: (index: number) => boolean;
}

function pageOf(index: number): number {
  return Math.floor(index / SANDBOXES_PAGE_SIZE) + 1;
}

/** `placeSandboxRows` against what the list showed last. */
function useSandboxRowPlacement(input: {
  readonly filter: SandboxRowFilter;
  readonly matchingIds: readonly string[];
  readonly heldIds: readonly string[];
}): readonly string[] {
  const [placement, setPlacement] = useState<SandboxRowPlacement | null>(null);
  const next = placeSandboxRows(placement, input);
  if (samePlacement(placement, next)) return next.shownIds;
  setPlacement(next);
  return next.shownIds;
}

/** The page of the list the person is on, and the rows its pages are made of. */
export function useSandboxesListPage(input: {
  readonly configurationKey: string;
  /** False until the rows are read: nothing to clamp a kept page to. */
  readonly read: boolean;
  /** Rows drawn ahead of the sandboxes. */
  readonly leading: number;
  readonly matchingIds: readonly string[];
  readonly heldIds: readonly string[];
}): SandboxesListPage {
  const { configurationKey, read, leading } = input;
  const view = useSandboxesPageView(configurationKey);
  const shownIds = useSandboxRowPlacement({
    filter: view.filter,
    matchingIds: input.matchingIds,
    heldIds: input.heldIds,
  });
  const total = leading + shownIds.length;
  const lastPage = pageOf(Math.max(0, total - 1));
  const page = Math.min(view.page, lastPage);
  // Given up for good, so a row that joins later does not move the person on.
  // Not under Nothing running: its rows, and so the page, are back once their
  // hosts have reported again.
  const emptied = read && !view.filter.nothingRunning && page !== view.page;
  useEffect(() => {
    if (emptied) clampSandboxesListPage(configurationKey, lastPage);
  }, [configurationKey, emptied, lastPage]);
  return {
    shownIds,
    total,
    page,
    onPage: (index) => pageOf(index) === page,
  };
}

/** A link to one row clears what could hide it, then goes to the row's page. */
export function useRevealSandboxRow(input: {
  readonly configurationKey: string;
  readonly filter: SandboxRowFilter;
  readonly leading: number;
  readonly shownIds: readonly string[];
  readonly listedIds: readonly string[];
}): void {
  const { configurationKey, filter, leading, shownIds, listedIds } = input;
  const request = useSettingsSearchStore((state) => state.pendingReveal);
  const applied = useRef<SettingsRevealRequest | null>(null);
  const revealed =
    request?.section === "sandboxes"
      ? listedIds.find((id) => sandboxSettingsRowAnchor(id) === request.anchor)
      : undefined;
  const page =
    revealed === undefined ? 0 : pageOf(leading + shownIds.indexOf(revealed));
  useLayoutEffect(() => {
    if (revealed === undefined || applied.current === request) return;
    if (filter !== SANDBOX_ROW_FILTER_NONE) {
      filterSandboxesList(configurationKey, SANDBOX_ROW_FILTER_NONE);
      return;
    }
    applied.current = request;
    selectSandboxesListPage(configurationKey, page);
  }, [configurationKey, filter, page, request, revealed]);
}
