import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { shallow } from "zustand/shallow";
import { focusSandboxRow } from "@/components/settings/panels/use-sandbox-row-menu";
import { cssEscape } from "@/lib/dom/css-escape";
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
  openSandboxesListRow,
  sandboxSettingsRowAnchor,
  takeSandboxRowPageOpened,
  toggleSandboxesListRow,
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
  readonly leading: number;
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
    leading,
    matchingIds: input.matchingIds,
    heldIds: input.heldIds,
  });
  const total = leading + shownIds.length;
  const lastPage = pageOf(Math.max(0, total - 1));
  const page = Math.min(view.page, lastPage);
  // Given up for good, so a row that joins later does not move the person on.
  const emptied = read && page !== view.page;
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

/**
 * Coming back to the page with a row left open goes to the page that row is on
 * now, or folds it in where it no longer matches. Coming back from the page the
 * row opened on Settings › Hosts also brings the row into view, with focus
 * where nothing else has it. Once per visit: from then on the open row holds
 * its place, and nothing scrolls to it.
 */
export function useReturnToOpenSandboxRow(input: {
  readonly configurationKey: string;
  /** False until the rows are read. */
  readonly read: boolean;
  readonly leading: number;
  readonly shownIds: readonly string[];
  /** The listed rows not known to match the filter or not. */
  readonly undecidedIds: ReadonlySet<string>;
  /** What the rows are drawn in. */
  readonly listRef: RefObject<HTMLElement | null>;
}): void {
  const { configurationKey, read, leading, shownIds, undecidedIds, listRef } =
    input;
  const { openRow, page } = useSandboxesPageView(configurationKey);
  const leftOpen = useRef(openRow);
  const fromItsPage = useRef(false);
  useLayoutEffect(() => {
    if (takeSandboxRowPageOpened()) fromItsPage.current = true;
  }, []);
  useLayoutEffect(() => {
    const row = leftOpen.current;
    if (row === null || !read) return;
    if (openRow !== row) {
      leftOpen.current = null;
      return;
    }
    const index = shownIds.indexOf(row);
    if (index !== -1) {
      const rowPage = pageOf(leading + index);
      if (page !== rowPage) {
        // Runs again once that page is drawn.
        openSandboxesListRow(configurationKey, row, rowPage);
        return;
      }
      leftOpen.current = null;
      const drawn = fromItsPage.current
        ? listRef.current?.querySelector(
            `[data-sandbox-row="${cssEscape(row)}"]`,
          )
        : null;
      drawn?.scrollIntoView({ block: "nearest" });
      if (drawn && document.activeElement === document.body)
        focusSandboxRow(drawn);
      return;
    }
    if (undecidedIds.has(row)) return;
    leftOpen.current = null;
    toggleSandboxesListRow(configurationKey, row);
  }, [
    configurationKey,
    leading,
    listRef,
    openRow,
    page,
    read,
    shownIds,
    undecidedIds,
  ]);
}

/** A link to one row clears what could hide it, then opens it on its page. */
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
    if (!shallow(filter, SANDBOX_ROW_FILTER_NONE)) {
      filterSandboxesList(configurationKey, SANDBOX_ROW_FILTER_NONE);
      return;
    }
    applied.current = request;
    openSandboxesListRow(configurationKey, revealed, page);
  }, [configurationKey, filter, page, request, revealed]);
}
