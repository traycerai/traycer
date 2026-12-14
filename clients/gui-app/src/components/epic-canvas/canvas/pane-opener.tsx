import { registerPaneOpenerFocus } from "@/lib/canvas/focus-pane-opener";
/**
 * Inline opener rendered directly inside an empty tile pane (no modal). The
 * empty pane IS the opener: it shows the search input + categorized two-column
 * root grid (switching to one column below 20⅓rem inner width and to a single
 * ranked list while filtering) and drills into sub-pages in place. Each pane
 * mounts its own instance with independent query + sub-page stack, so multiple
 * empty panes are live at once.
 *
 * Builds a pane-scoped `CommandContext` (`targetGroupId = this pane's group`,
 * `activeTabId`/`activeEpicId` = this pane's tab/epic), so leaves open into
 * THIS pane via `openTileInPane`. Host-dependent hooks work directly -
 * the pane renders within the app provider stack (unlike the app-root modal).
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useCommandState } from "cmdk";
import { ArrowLeftIcon } from "lucide-react";
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { InputGroupButton } from "@/components/ui/input-group";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useCommandPaletteRouter } from "@/components/command-palette/command-palette-context";
import {
  OpenerRootSearchView,
  OpenerRootView,
  SubpageView,
} from "@/components/command-palette/palette-cmdk";
import {
  buildCmdkValue,
  handlePalettePageNavigation,
  paletteFilter,
  usePaletteController,
  usePaletteScrollReset,
} from "@/components/command-palette/palette-cmdk-controller";
import { getOpenerItems } from "@/lib/commands/registry";
import { orderOpenerRootItems } from "@/lib/commands/sources/open.source";
import { deletedArtifactsOpenerItem } from "@/lib/commands/sources/open/deleted-artifacts-leaf";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import { SearchRunView } from "@/components/epic-canvas/canvas/search-run-view";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  isSearchRunSubpageId,
  parseSearchRunSubpageId,
} from "@/lib/commands/sources/open/search-target";
import { isFilesResultSubpageId } from "@/lib/commands/sources/open/files-result-subpage";
import type {
  CommandContext,
  CommandItem as CommandItemShape,
} from "@/lib/commands/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import "./pane-opener.css";

const TWO_COLUMN_MIN_INNER_REM = 20.3333;

export interface PaneOpenerProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly groupId: string;
  /**
   * Whether this pane is the globally-active group. When it becomes active
   * (e.g. a keyboard split makes the new empty pane active) the search input
   * is focused so the user can type into the opener without a mouse click.
   */
  readonly active: boolean;
}

function pointerMoveEvent(): Event {
  if (typeof PointerEvent === "function") {
    return new PointerEvent("pointermove", { bubbles: true });
  }
  return new MouseEvent("pointermove", { bubbles: true });
}

function scrollOptionIntoView(target: HTMLElement): void {
  const group = target.closest('[cmdk-group=""]');
  if (target.parentElement?.firstElementChild === target) {
    const heading = group?.querySelector<HTMLElement>(
      '[cmdk-group-heading=""]',
    );
    heading?.scrollIntoView({ block: "nearest" });
  }
  target.scrollIntoView({ block: "nearest" });
}

let dispatchingSyntheticSelect = false;

function handleSyntheticPageNavigation(
  event: KeyboardEvent<HTMLDivElement>,
  listRef: RefObject<HTMLDivElement | null>,
): void {
  dispatchingSyntheticSelect = true;
  try {
    handlePalettePageNavigation(event, listRef);
  } finally {
    dispatchingSyntheticSelect = false;
  }
}

/**
 * Selects an arbitrary cmdk option while keeping `value`, `data-selected`,
 * `aria-selected`, and `aria-activedescendant` in sync through cmdk's own
 * store, without letting cmdk 1.1.1's `setState("value")` steal focus from an
 * input inside another split pane, then scrolls the option into view.
 */
function selectCmdkOption(target: HTMLElement): void {
  const root = target.closest('[cmdk-root=""]');
  const prevActive = document.activeElement;
  const externalCmdkActive =
    prevActive instanceof HTMLElement &&
    root !== null &&
    !root.contains(prevActive) &&
    (prevActive.hasAttribute("cmdk-input") ||
      prevActive.hasAttribute("cmdk-root"));
  const hadInputAttr =
    externalCmdkActive && prevActive.hasAttribute("cmdk-input");
  const hadRootAttr =
    externalCmdkActive && prevActive.hasAttribute("cmdk-root");
  if (hadInputAttr) prevActive.removeAttribute("cmdk-input");
  if (hadRootAttr) prevActive.removeAttribute("cmdk-root");
  dispatchingSyntheticSelect = true;
  try {
    target.dispatchEvent(pointerMoveEvent());
  } finally {
    dispatchingSyntheticSelect = false;
    if (hadInputAttr) prevActive.setAttribute("cmdk-input", "");
    if (hadRootAttr) prevActive.setAttribute("cmdk-root", "");
  }
  scrollOptionIntoView(target);
}

/**
 * Keeps `aria-activedescendant` on both the combobox input and the listbox
 * pointing at the live selected option's DOM id. cmdk skips refreshing
 * `selectedItemId` when a view remounts with the same string `value` under a
 * new React `useId()`, leaving `aria-activedescendant` absent or stale.
 */
function syncActiveDescendant(
  input: HTMLInputElement | null,
  list: HTMLElement | null,
): void {
  const selectedEl =
    list === null
      ? undefined
      : visibleEnabledOptions(list).find(
          (el) => el.getAttribute("aria-selected") === "true",
        );
  const activeId =
    selectedEl !== undefined && selectedEl.id.length > 0 ? selectedEl.id : null;
  for (const target of [input, list]) {
    if (target === null) continue;
    if (activeId === null) {
      target.removeAttribute("aria-activedescendant");
    } else {
      target.setAttribute("aria-activedescendant", activeId);
    }
  }
}

function visibleEnabledOptions(list: HTMLElement): ReadonlyArray<HTMLElement> {
  return Array.from(
    list.querySelectorAll<HTMLElement>(
      '[data-slot="command-item"]:not([aria-disabled="true"])',
    ),
  ).filter((el) => el.closest("[hidden]") === null);
}

function optionScore(
  element: HTMLElement,
  scores: ReadonlyMap<string, number>,
): number {
  const option = element.matches('[cmdk-item=""]')
    ? element
    : element.querySelector<HTMLElement>('[cmdk-item=""]');
  if (option === null) return 0;
  return scores.get(option.id) ?? 0;
}

/**
 * Re-applies cmdk's descending score order to mounted visible options and
 * groups when cmdk's own sort ran before returning items mounted after a
 * zero-hit query. Stable on ties and a no-op when already ordered.
 */
function sortVisibleOptionsByScore(
  list: HTMLElement,
  scores: ReadonlyMap<string, number>,
): boolean {
  let reordered = false;

  const containers = list.querySelectorAll<HTMLElement>(
    '[cmdk-group-items=""]',
  );
  for (const container of containers) {
    if (container.closest("[hidden]") !== null) continue;
    const children = Array.from(container.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement,
    );
    if (children.length < 2) continue;
    const sorted = [...children].sort(
      (left, right) => optionScore(right, scores) - optionScore(left, scores),
    );
    let changed = false;
    for (let index = 0; index < children.length; index += 1) {
      if (children[index] !== sorted[index]) {
        changed = true;
        break;
      }
    }
    if (!changed) continue;
    for (const child of sorted) {
      container.appendChild(child);
    }
    reordered = true;
  }

  const sizer = list.querySelector<HTMLElement>('[cmdk-list-sizer=""]');
  if (sizer !== null) {
    const groups = Array.from(sizer.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        child.matches('[cmdk-group=""]') &&
        !child.hasAttribute("hidden"),
    );
    if (groups.length >= 2) {
      const groupScore = (group: HTMLElement): number => {
        let best = 0;
        for (const item of group.querySelectorAll<HTMLElement>(
          '[cmdk-item=""]',
        )) {
          const score = scores.get(item.id) ?? 0;
          if (score > best) best = score;
        }
        return best;
      };
      const sortedGroups = [...groups].sort(
        (left, right) => groupScore(right) - groupScore(left),
      );
      let changed = false;
      for (let index = 0; index < groups.length; index += 1) {
        if (groups[index] !== sortedGroups[index]) {
          changed = true;
          break;
        }
      }
      if (changed) {
        for (const group of sortedGroups) {
          sizer.appendChild(group);
        }
        reordered = true;
      }
    }
  }

  return reordered;
}

/**
 * Detects whether the unfiltered root grid is currently laid out in two
 * columns. Prefers real rendered cell geometry (exact in Chromium/Electron at
 * any zoom or font scale), falling back to the inner column width against the
 * 20⅓rem container threshold for layout-less test environments.
 */
function isTwoColumnRootGrid(
  options: ReadonlyArray<HTMLElement>,
  columnEl: HTMLElement | null,
): boolean {
  const gridCells = options.filter(
    (el) => el.dataset.openerGridCell === "true",
  );
  if (gridCells.length < 2) return false;

  for (let index = 0; index < gridCells.length - 1; index += 1) {
    const first = gridCells[index];
    const second = gridCells[index + 1];
    if (first.parentElement !== second.parentElement) continue;
    const firstRect = first.getBoundingClientRect();
    const secondRect = second.getBoundingClientRect();
    if (firstRect.width > 0 && secondRect.width > 0) {
      if (
        Math.abs(firstRect.top - secondRect.top) < 2 &&
        Math.abs(firstRect.left - secondRect.left) > 2
      ) {
        return true;
      }
      if (Math.abs(firstRect.top - secondRect.top) >= 2) {
        return false;
      }
    }
  }

  if (columnEl !== null && columnEl.clientWidth > 0) {
    const style = getComputedStyle(columnEl);
    const padLeft = Number.parseFloat(style.paddingLeft) || 0;
    const padRight = Number.parseFloat(style.paddingRight) || 0;
    const innerWidth = columnEl.clientWidth - padLeft - padRight;
    const rootFontSize =
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
      15;
    return innerWidth >= TWO_COLUMN_MIN_INNER_REM * rootFontSize;
  }

  return true;
}

function navigateRootGrid(
  key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
  list: HTMLElement,
  columnEl: HTMLElement | null,
): boolean {
  const options = visibleEnabledOptions(list);
  if (options.length === 0) return false;
  if (!isTwoColumnRootGrid(options, columnEl)) return false;

  const selectedIndex = options.findIndex(
    (el) => el.getAttribute("data-selected") === "true",
  );
  const currentIndex = selectedIndex === -1 ? 0 : selectedIndex;
  const current = options[currentIndex];
  let target: HTMLElement | undefined;

  if (key === "ArrowRight") {
    target = options[(currentIndex + 1) % options.length];
  } else if (key === "ArrowLeft") {
    target = options[(currentIndex - 1 + options.length) % options.length];
  } else {
    const colKey = current.dataset.openerCol;
    const column =
      colKey === undefined
        ? options
        : options.filter((el) => el.dataset.openerCol === colKey);
    const colIndex = column.indexOf(current);
    const resolvedIndex = colIndex === -1 ? 0 : colIndex;
    target =
      key === "ArrowDown"
        ? column[(resolvedIndex + 1) % column.length]
        : column[(resolvedIndex - 1 + column.length) % column.length];
  }

  if (target === undefined) return false;
  selectCmdkOption(target);
  return true;
}

function findNextSurvivingValue(
  prevSelected: string,
  prevOrder: ReadonlyArray<string>,
  enabledRootValues: ReadonlyArray<string>,
): string {
  const currentSet = new Set(enabledRootValues);
  const previousIndex = prevOrder.indexOf(prevSelected);
  if (previousIndex === -1) return enabledRootValues[0];
  for (let offset = 1; offset < prevOrder.length; offset += 1) {
    const candidate = prevOrder[(previousIndex + offset) % prevOrder.length];
    if (currentSet.has(candidate)) return candidate;
  }
  return enabledRootValues[0];
}

function selectOptionByValue(list: HTMLElement, value: string): boolean {
  const match = visibleEnabledOptions(list).find(
    (el) => el.getAttribute("data-value") === value,
  );
  if (match === undefined) return false;
  selectCmdkOption(match);
  return true;
}

function clearPendingFallbackRefs(
  pendingFallbackRef: RefObject<string | null>,
  fallbackFrameRef: RefObject<number | null>,
): void {
  pendingFallbackRef.current = null;
  if (fallbackFrameRef.current !== null) {
    cancelAnimationFrame(fallbackFrameRef.current);
    fallbackFrameRef.current = null;
  }
}

function useKeepSelectedOptionInViewOnResize(
  listRef: RefObject<HTMLDivElement | null>,
): void {
  useEffect(() => {
    const list = listRef.current;
    if (list === null || typeof ResizeObserver === "undefined") return;
    let prevWidth = list.clientWidth;
    let prevHeight = list.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextWidth = list.clientWidth;
      const nextHeight = list.clientHeight;
      if (nextWidth === prevWidth && nextHeight === prevHeight) return;
      prevWidth = nextWidth;
      prevHeight = nextHeight;
      const selectedEl = visibleEnabledOptions(list).find(
        (el) => el.getAttribute("aria-selected") === "true",
      );
      if (selectedEl === undefined) return;
      const listRect = list.getBoundingClientRect();
      const itemRect = selectedEl.getBoundingClientRect();
      if (itemRect.top < listRect.top || itemRect.bottom > listRect.bottom) {
        scrollOptionIntoView(selectedEl);
      }
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [listRef]);
}

function reconcileRootFallback(args: {
  readonly list: HTMLElement;
  readonly selectedValue: string;
  readonly enabledRootValues: ReadonlyArray<string>;
  readonly prevSelectedValueRef: RefObject<string>;
  readonly prevRootOrderRef: RefObject<ReadonlyArray<string>>;
  readonly pendingFallbackRef: RefObject<string | null>;
  readonly fallbackFrameRef: RefObject<number | null>;
}): string {
  const {
    list,
    selectedValue,
    enabledRootValues,
    prevSelectedValueRef,
    prevRootOrderRef,
    pendingFallbackRef,
    fallbackFrameRef,
  } = args;
  const pendingFallback = pendingFallbackRef.current;
  if (pendingFallback !== null) {
    const currentSelected =
      visibleEnabledOptions(list)
        .find((el) => el.getAttribute("data-selected") === "true")
        ?.getAttribute("data-value") ?? "";
    if (
      selectedValue !== pendingFallback ||
      currentSelected !== pendingFallback
    ) {
      const applied = selectOptionByValue(list, pendingFallback);
      clearPendingFallbackRefs(pendingFallbackRef, fallbackFrameRef);
      return applied ? pendingFallback : selectedValue;
    }
    return selectedValue;
  }

  const prevSelected = prevSelectedValueRef.current;
  const prevOrder = prevRootOrderRef.current;
  if (
    prevSelected.length > 0 &&
    !enabledRootValues.includes(prevSelected) &&
    prevOrder.length > 0 &&
    enabledRootValues.length > 0
  ) {
    const fallbackValue = findNextSurvivingValue(
      prevSelected,
      prevOrder,
      enabledRootValues,
    );
    if (selectOptionByValue(list, fallbackValue)) {
      clearPendingFallbackRefs(pendingFallbackRef, fallbackFrameRef);
      pendingFallbackRef.current = fallbackValue;
      fallbackFrameRef.current = requestAnimationFrame(() => {
        pendingFallbackRef.current = null;
        fallbackFrameRef.current = null;
      });
      return fallbackValue;
    }
  }
  return selectedValue;
}

/**
 * Keeps opener selection, `aria-activedescendant`, and resize scroll position
 * aligned with the keyboard and focus contract:
 * - If the selected root option disappears or becomes disabled, advance to the
 *   next surviving option in reading order (wrapping as needed) rather than
 *   always snapping back to index 0.
 * - When clearing a root search or returning to a page, select the first
 *   enabled option once cmdk clears its filter.
 * - After any filter or view transition that leaves visible enabled options
 *   with none selected, select the first visible enabled option.
 * - Always sync `aria-activedescendant` to the live selected DOM option id.
 * - Keep the selected option scrolled into view when a resize changes layout.
 */
function OpenerSelectionGuard(props: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly rootGridActive: boolean;
  readonly shouldFilter: boolean;
  readonly activeSubpageId: string | null;
  readonly rootItems: ReadonlyArray<CommandItemShape>;
}) {
  const {
    inputRef,
    listRef,
    rootGridActive,
    shouldFilter,
    activeSubpageId,
    rootItems,
  } = props;
  // cmdk's store sets `value` to `undefined` when zero items match a query,
  // even though its public type declares `string`.
  const selectedValue =
    useCommandState((state): string | undefined => state.value) ?? "";
  const cmdkSearch =
    useCommandState((state): string | undefined => state.search) ?? "";
  const cmdkSelectedItemId =
    useCommandState((state): string | undefined => state.selectedItemId) ?? "";
  const filteredCount =
    useCommandState((state): number | undefined => state.filtered.count) ?? 0;
  const filteredItems = useCommandState(
    (state): ReadonlyMap<string, number> => state.filtered.items,
  );
  const prevRootOrderRef = useRef<ReadonlyArray<string>>([]);
  const prevSelectedValueRef = useRef<string>("");
  const prevRootGridActiveRef = useRef<boolean>(rootGridActive);
  const prevSubpageIdRef = useRef<string | null>(activeSubpageId);
  const cmdkSearchRef = useRef<string>(cmdkSearch);
  const shouldFilterRef = useRef<boolean>(shouldFilter);
  const filteredItemsRef = useRef<ReadonlyMap<string, number>>(filteredItems);
  const pendingSelectFirstRef = useRef<boolean>(false);
  const pendingFallbackRef = useRef<string | null>(null);
  const fallbackFrameRef = useRef<number | null>(null);

  useKeepSelectedOptionInViewOnResize(listRef);

  // Sync filter refs and re-rank returning options before cmdk's parent
  // `useLayoutEffect` runs `selectFirstItem` so recovering from zero hits
  // never selects an unsorted row even for a frame.
  useLayoutEffect(() => {
    cmdkSearchRef.current = cmdkSearch;
    shouldFilterRef.current = shouldFilter;
    filteredItemsRef.current = filteredItems;
    const list = listRef.current;
    if (
      list !== null &&
      !pendingSelectFirstRef.current &&
      pendingFallbackRef.current === null &&
      shouldFilter &&
      cmdkSearch.trim().length > 0 &&
      sortVisibleOptionsByScore(list, filteredItems)
    ) {
      const options = visibleEnabledOptions(list);
      if (options.length > 0) {
        selectCmdkOption(options[0]);
      }
      syncActiveDescendant(inputRef.current, list);
    }
  }, [
    cmdkSearch,
    filteredCount,
    filteredItems,
    inputRef,
    listRef,
    shouldFilter,
  ]);

  useEffect(() => {
    const list = listRef.current;
    if (list === null || typeof MutationObserver === "undefined") return;
    // When entering filter mode replaces a sub-page's grouped CommandGroups
    // with a flat CommandGroup (or async items mount / groups un-hide), cmdk
    // can finish its filter pass and commit visible options without re-running
    // sort, selectFirstItem, or refreshing selectedItemId. Re-rank and
    // reconcile selection and aria-activedescendant directly on DOM settlement.
    const observer = new MutationObserver(() => {
      if (pendingSelectFirstRef.current) {
        if (cmdkSearchRef.current.trim() === "") {
          const first = visibleEnabledOptions(list)[0];
          if (first !== undefined) {
            selectCmdkOption(first);
            pendingSelectFirstRef.current = false;
          }
        }
      } else if (pendingFallbackRef.current === null) {
        const reordered =
          shouldFilterRef.current && cmdkSearchRef.current.trim().length > 0
            ? sortVisibleOptionsByScore(list, filteredItemsRef.current)
            : false;
        const options = visibleEnabledOptions(list);
        if (
          options.length > 0 &&
          (reordered ||
            !options.some((el) => el.getAttribute("aria-selected") === "true"))
        ) {
          selectCmdkOption(options[0]);
        }
      }
      syncActiveDescendant(inputRef.current, list);
    });
    observer.observe(list, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-selected", "aria-disabled", "id"],
    });
    return () => observer.disconnect();
  }, [inputRef, listRef]);

  useEffect(() => {
    const root = listRef.current?.closest('[cmdk-root=""]');
    if (root === null || root === undefined) return;
    const onKeyDown = () => {
      clearPendingFallbackRefs(pendingFallbackRef, fallbackFrameRef);
    };
    root.addEventListener("keydown", onKeyDown, true);
    return () => {
      root.removeEventListener("keydown", onKeyDown, true);
      clearPendingFallbackRefs(pendingFallbackRef, fallbackFrameRef);
    };
  }, [listRef]);

  const enabledRootValues = useMemo(
    () =>
      rootItems
        .filter((item) => item.disabled !== true)
        .map((item) => buildCmdkValue(item)),
    [rootItems],
  );

  useEffect(() => {
    const list = listRef.current;
    const subpageChanged = prevSubpageIdRef.current !== activeSubpageId;
    const returnedToGrid =
      !prevRootGridActiveRef.current && rootGridActive && !subpageChanged;
    if (subpageChanged || returnedToGrid) {
      clearPendingFallbackRefs(pendingFallbackRef, fallbackFrameRef);
      pendingSelectFirstRef.current = true;
    }

    let nextRecordedSelected = selectedValue;
    if (pendingSelectFirstRef.current) {
      if (list !== null && cmdkSearch.trim() === "") {
        const first = visibleEnabledOptions(list)[0];
        if (first !== undefined) {
          selectCmdkOption(first);
          nextRecordedSelected =
            first.getAttribute("data-value") ?? selectedValue;
          pendingSelectFirstRef.current = false;
        }
      }
    } else if (list !== null && rootGridActive) {
      nextRecordedSelected = reconcileRootFallback({
        list,
        selectedValue,
        enabledRootValues,
        prevSelectedValueRef,
        prevRootOrderRef,
        pendingFallbackRef,
        fallbackFrameRef,
      });
    } else {
      clearPendingFallbackRefs(pendingFallbackRef, fallbackFrameRef);
    }

    if (
      list !== null &&
      !pendingSelectFirstRef.current &&
      pendingFallbackRef.current === null
    ) {
      const reordered =
        shouldFilter && cmdkSearch.trim().length > 0
          ? sortVisibleOptionsByScore(list, filteredItems)
          : false;
      const options = visibleEnabledOptions(list);
      if (
        options.length > 0 &&
        (reordered ||
          !options.some((el) => el.getAttribute("aria-selected") === "true"))
      ) {
        selectCmdkOption(options[0]);
        nextRecordedSelected =
          options[0].getAttribute("data-value") ?? nextRecordedSelected;
      }
    }

    syncActiveDescendant(inputRef.current, list);

    prevSubpageIdRef.current = activeSubpageId;
    prevRootGridActiveRef.current = rootGridActive;
    if (rootGridActive) {
      prevRootOrderRef.current = enabledRootValues;
      if (nextRecordedSelected.length > 0) {
        prevSelectedValueRef.current = nextRecordedSelected;
      }
    } else {
      prevRootOrderRef.current = [];
      prevSelectedValueRef.current = "";
    }
  }, [
    activeSubpageId,
    cmdkSearch,
    cmdkSelectedItemId,
    enabledRootValues,
    filteredCount,
    filteredItems,
    inputRef,
    listRef,
    rootGridActive,
    selectedValue,
    shouldFilter,
  ]);

  return null;
}

export function PaneOpener(props: PaneOpenerProps) {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const stages = useStagedSandboxStore((state) => state.bySurface);
  const hasContent = useEpicCanvasStore((state) =>
    Object.values(
      state.canvasByTabId[props.tabId]?.tilesByInstanceId ?? {},
    ).some((tile) => tile !== undefined && tile.type !== "blank"),
  );
  const hasPendingMessage = usePendingSandboxSendStore((state) =>
    Object.values(state.sends).some((send) => {
      if (
        send.epicId !== props.epicId ||
        send.userId !== userId ||
        send.request.kind !== "chat" ||
        send.delivery !== null ||
        send.ended === true
      )
        return false;
      const placement = send.request.placement;
      if (placement === null ? hasContent : placement.paneId !== props.groupId)
        return false;
      // A held Stop or uncertain dispatch still owns the pending message.
      if (
        send.stopRequested === true ||
        (send.dispatch !== undefined && send.dispatch !== null)
      )
        return true;
      const failure =
        (stages[pendingSendSurfaceKey(send.id)] ?? send.stopStage)?.failure ??
        null;
      return failure === null || failure.kind === "timed-out";
    }),
  );
  // The pending message already occupies this empty pane. Keep the opener's
  // input and focus registration unmounted until the send releases it.
  if (hasPendingMessage) return null;
  return <AvailablePaneOpener {...props} />;
}

function AvailablePaneOpener(props: PaneOpenerProps) {
  const { epicId, tabId, groupId, active } = props;
  const router = useCommandPaletteRouter();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const focusedActivation = useRef<string | null>(null);
  const coarsePointer = useCoarsePointer();

  useEffect(() => {
    if (!active) {
      focusedActivation.current = null;
      return;
    }
    const activation = JSON.stringify([tabId, groupId, coarsePointer]);
    // Effect replay must not repeat implicit autofocus after a cancelled
    // explicit request. A real activation change gets a fresh autofocus.
    const autofocus =
      focusedActivation.current !== activation && !coarsePointer;
    focusedActivation.current = activation;
    return registerPaneOpenerFocus(
      tabId,
      groupId,
      () => inputRef.current?.focus({ preventScroll: true }),
      autofocus,
    );
  }, [active, coarsePointer, tabId, groupId]);

  const ctx = useMemo<CommandContext>(
    () => ({
      pathname: router.getPathname(),
      router,
      activeTabId: tabId,
      activeEpicId: epicId,
      focusedComposerKind: null,
      targetGroupId: groupId,
    }),
    [router, tabId, epicId, groupId],
  );

  const controller = usePaletteController({
    ctx,
    resetQuery: () => setQuery(""),
    // The inline opener has no recents/pins and no dialog to close.
    recordUse: () => undefined,
    close: () => undefined,
  });

  const epicHostId = useEpicSessionHostId();
  const deletedArtifactsAvailable = useDeletedArtifactsAvailable(epicHostId);
  const openerItems = useMemo(() => {
    const items = getOpenerItems(ctx);
    const withRecovery =
      deletedArtifactsAvailable && epicHostId !== null
        ? [...items, deletedArtifactsOpenerItem(ctx, epicHostId)]
        : items;
    return orderOpenerRootItems(withRecovery);
  }, [ctx, deletedArtifactsAvailable, epicHostId]);
  const { activeSubpage, runItem, popSubpage } = controller;
  const initialRootValue = useMemo(() => {
    const first = openerItems.find((item) => item.disabled !== true);
    return first === undefined ? undefined : buildCmdkValue(first);
  }, [openerItems]);

  const handleBack = () => {
    popSubpage();
    if (!coarsePointer) {
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  const handleSelectItem = (item: CommandItemShape) => {
    runItem(item);
    // Clicking a category option moves focus onto `[cmdk-list][tabIndex=-1]`;
    // return it to the search box on fine pointers so immediate typing filters
    // the opened sub-page without raising a software keyboard on touch devices.
    if (item.subpage !== null && !coarsePointer) {
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  // The text-search step-2 sub-page is rendered by a bespoke view (query +
  // options + results) rather than the generic fuzzy list, and cmdk's own
  // filtering is disabled for it: content search is literal/regex, so the
  // pattern must never fuzzy-filter the result rows.
  const searchRunTarget =
    activeSubpage !== null && isSearchRunSubpageId(activeSubpage.id)
      ? parseSearchRunSubpageId(activeSubpage.id)
      : null;

  // The Files step-2 result lists come pre-ranked from `workspace.searchPaths`
  // (host Fuse, typo/transposition tolerant). cmdk's own filter must NOT
  // re-score/re-order them or drop typo matches, and must not hide the typed
  // notice/truncation rows under a non-matching query. Its filtering stays ON
  // for the Files step-1 source picker and every other opener page.
  const hostRankedResultSubpage =
    activeSubpage !== null && isFilesResultSubpageId(activeSubpage.id);

  const rootGridActive = activeSubpage === null && query.trim() === "";
  // Treat whitespace-only queries as empty for cmdk filtering/sorting so
  // typing spaces at the root keeps the full categorized grid unfiltered.
  const shouldFilter =
    searchRunTarget === null && !hostRankedResultSubpage && query.trim() !== "";

  const inputPlaceholder = (): string => {
    if (searchRunTarget !== null) return "Text search…";
    return activeSubpage !== null ? activeSubpage.title : "Open into pane…";
  };

  const renderListBody = () => {
    if (searchRunTarget !== null) {
      return (
        <SearchRunView
          key={activeSubpage?.id}
          target={searchRunTarget}
          ctx={ctx}
        />
      );
    }
    if (activeSubpage !== null) {
      return (
        <SubpageView
          key={activeSubpage.id}
          subpage={activeSubpage}
          ctx={ctx}
          onSelect={handleSelectItem}
          emptySearchMessage="No matches"
        />
      );
    }
    if (query.trim() !== "") {
      return (
        <OpenerRootSearchView
          items={openerItems}
          ctx={ctx}
          onSelect={handleSelectItem}
        />
      );
    }
    return <OpenerRootView items={openerItems} onSelect={handleSelectItem} />;
  };

  // Typing re-filters the list; `handleQueryChange` keeps the auto-selected
  // first match in view by snapping the scroll container back to the top.
  const { listRef, handleQueryChange } = usePaletteScrollReset(setQuery);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Escape backs out of a sub-page (returning focus to the input on fine
    // pointers, including when Back was focused); at the root it does nothing
    // (the pane stays empty/open, still a drop target).
    if (event.key === "Escape" && activeSubpage !== null) {
      event.preventDefault();
      event.stopPropagation();
      handleBack();
      return;
    }

    if (
      rootGridActive &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (event.key === "ArrowLeft" ||
        event.key === "ArrowRight" ||
        event.key === "ArrowUp" ||
        event.key === "ArrowDown")
    ) {
      if (
        event.target instanceof Element &&
        event.target.closest("button") !== null
      ) {
        return;
      }
      const list = listRef.current;
      if (
        list !== null &&
        navigateRootGrid(event.key, list, columnRef.current)
      ) {
        event.preventDefault();
        return;
      }
    }

    handleSyntheticPageNavigation(event, listRef);
  };

  // Hovering an option in an inactive split (or behind another open cmdk
  // surface such as the modal palette) must never run cmdk's pointer-move
  // selection, which calls `focus()` on this opener's input and steals
  // keyboard ownership. Clicking an option or input still activates it.
  const handlePointerMoveCapture = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (dispatchingSyntheticSelect) return;
    if (!active) {
      event.stopPropagation();
      return;
    }
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLElement &&
      !event.currentTarget.contains(activeEl) &&
      (activeEl.hasAttribute("cmdk-input") ||
        activeEl.hasAttribute("cmdk-root"))
    ) {
      event.stopPropagation();
    }
  };

  return (
    <div
      data-testid="pane-opener"
      data-group-id={groupId}
      className="flex h-full min-h-0 w-full flex-col"
      onPointerMoveCapture={handlePointerMoveCapture}
    >
      {/* `label` is what actually names the search box: cmdk points the input's
          `aria-labelledby` at its own hidden label element, so without this the
          input's `aria-label` is overridden by an empty name. */}
      <Command
        defaultValue={initialRootValue}
        filter={paletteFilter}
        label="Open into pane"
        loop
        shouldFilter={shouldFilter}
        onKeyDown={handleKeyDown}
        variant="opener"
        className="h-full min-h-0"
      >
        <div
          ref={columnRef}
          data-pane-opener-column=""
          className="flex h-full min-h-0 flex-col"
        >
          <PaletteQueryProvider value={query}>
            <CommandInput
              ref={inputRef}
              value={query}
              onValueChange={handleQueryChange}
              leading={
                activeSubpage !== null ? (
                  <InputGroupButton
                    size="icon-xs"
                    aria-label="Back"
                    data-opener-back-button="true"
                    data-own-hit-area=""
                    onClick={handleBack}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.stopPropagation();
                        handleBack();
                      } else if (event.key === " ") {
                        event.stopPropagation();
                      }
                    }}
                  >
                    <ArrowLeftIcon />
                  </InputGroupButton>
                ) : undefined
              }
              placeholder={inputPlaceholder()}
              aria-label="Open into pane"
            />
            {/* `max-h-none` overrides the primitive's `max-h-72` cap so the list
                fills the full pane height instead of clipping mid-way. */}
            <CommandList
              ref={listRef}
              data-pane-opener-list=""
              data-opener-layout={rootGridActive ? "grid" : "list"}
              className="max-h-none min-h-0 flex-1"
            >
              {renderListBody()}
            </CommandList>
            <OpenerSelectionGuard
              inputRef={inputRef}
              listRef={listRef}
              rootGridActive={rootGridActive}
              shouldFilter={shouldFilter}
              activeSubpageId={activeSubpage?.id ?? null}
              rootItems={openerItems}
            />
          </PaletteQueryProvider>
        </div>
      </Command>
    </div>
  );
}
