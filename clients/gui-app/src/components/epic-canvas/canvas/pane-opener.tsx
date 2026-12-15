import { useBrowserHostCommandGuard } from "@/components/command-palette/use-browser-host-command-guard";
import { seededOpenerPaneId } from "@/stores/epics/canvas/tile-tree";
import { commitOpeningPane } from "@/lib/perf/task-open";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { SnapshotLoadingContext } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { registerPaneOpenerFocus } from "@/lib/canvas/focus-pane-opener";
import { usePaneDispatch } from "../opening/selected-pane";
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
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { useCommandState } from "cmdk";
import { ArrowLeftIcon } from "lucide-react";
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { InputGroupButton } from "@/components/ui/input-group";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useCommandPaletteRouter } from "@/components/command-palette/command-palette-context";
import {
  OpenerRowsProvider,
  type OpenerRows,
} from "@/components/command-palette/opener-rows";
import {
  OpenerRootSearchView,
  OpenerRootView,
  SubpageView,
} from "@/components/command-palette/palette-cmdk";
import {
  paletteRowOnePageAway,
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

/**
 * Selection values while no row can be selected. cmdk selects its first row,
 * and focuses its own input, whenever its value is empty, so an opener with
 * nothing to select holds a value no row has. There are two so that cmdk
 * emptying its value while the opener already holds one still changes the
 * controlled value and so reaches cmdk's store.
 */
const NO_ROW = "pane-opener:no-row";
const NO_ROW_AGAIN = "pane-opener:no-row-again";

function isNoRow(value: string): boolean {
  return value === NO_ROW || value === NO_ROW_AGAIN;
}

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

function visibleEnabledOptions(list: HTMLElement): ReadonlyArray<HTMLElement> {
  return Array.from(
    list.querySelectorAll<HTMLElement>(
      '[data-slot="command-item"]:not([aria-disabled="true"])',
    ),
  ).filter((el) => el.closest("[hidden]") === null);
}

function optionValue(option: HTMLElement): string {
  return option.getAttribute("data-value") ?? "";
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

/** The cell an arrow key reaches in the two-column root grid, if it is one. */
function rootGridTarget(
  key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
  list: HTMLElement,
  columnEl: HTMLElement | null,
): HTMLElement | undefined {
  const options = visibleEnabledOptions(list);
  if (options.length === 0) return undefined;
  if (!isTwoColumnRootGrid(options, columnEl)) return undefined;

  const selectedIndex = options.findIndex(
    (el) => el.getAttribute("data-selected") === "true",
  );
  const currentIndex = selectedIndex === -1 ? 0 : selectedIndex;
  const current = options[currentIndex];

  if (key === "ArrowRight") {
    return options[(currentIndex + 1) % options.length];
  }
  if (key === "ArrowLeft") {
    return options[(currentIndex - 1 + options.length) % options.length];
  }
  const colKey = current.dataset.openerCol;
  const column =
    colKey === undefined
      ? options
      : options.filter((el) => el.dataset.openerCol === colKey);
  const colIndex = column.indexOf(current);
  const resolvedIndex = colIndex === -1 ? 0 : colIndex;
  return key === "ArrowDown"
    ? column[(resolvedIndex + 1) % column.length]
    : column[(resolvedIndex - 1 + column.length) % column.length];
}

type ListMove =
  | "next"
  | "previous"
  | "first"
  | "last"
  | "next-group"
  | "previous-group";

/**
 * The move cmdk's own keyboard handling binds to a key, if any. The arrows,
 * Home and End name the same key on every layout; Ctrl+N/J/P/K follow the
 * letters' labels, as cmdk's list keys do.
 */
function listMoveForKey(
  key: string,
  modifiers: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey">,
): ListMove | null {
  switch (key) {
    case "ArrowDown":
      if (modifiers.metaKey) return "last";
      return modifiers.altKey ? "next-group" : "next";
    case "ArrowUp":
      if (modifiers.metaKey) return "first";
      return modifiers.altKey ? "previous-group" : "previous";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "n":
    case "j":
      return modifiers.ctrlKey ? "next" : null;
    case "p":
    case "k":
      return modifiers.ctrlKey ? "previous" : null;
    default:
      return null;
  }
}

function siblingGroup(group: Element, forward: boolean): Element | null {
  let sibling = forward
    ? group.nextElementSibling
    : group.previousElementSibling;
  while (sibling !== null && !sibling.matches('[cmdk-group=""]')) {
    sibling = forward
      ? sibling.nextElementSibling
      : sibling.previousElementSibling;
  }
  return sibling;
}

/** The row a list move reaches from `selected`, wrapping at either end. */
function optionAfterMove(
  list: HTMLElement,
  selected: string,
  move: ListMove,
): HTMLElement | undefined {
  const options = visibleEnabledOptions(list);
  const last = options.length - 1;
  const index = options.findIndex((el) => optionValue(el) === selected);
  if (move === "first") return options[0];
  if (move === "last") return options[last];
  if (move === "next-group" || move === "previous-group") {
    const forward = move === "next-group";
    let group = index === -1 ? null : options[index].closest('[cmdk-group=""]');
    while (group !== null) {
      const candidate = siblingGroup(group, forward);
      const first =
        candidate === null
          ? undefined
          : options.find((el) => candidate.contains(el));
      if (first !== undefined) return first;
      group = candidate;
    }
    return optionAfterMove(list, selected, forward ? "next" : "previous");
  }
  if (move === "next") return index === last ? options[0] : options[index + 1];
  return index <= 0 ? options[last] : options[index - 1];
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

/** Lets the opener's rows tell its selection that the row list changed. */
interface RowsSignal {
  readonly notify: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

function createRowsSignal(): RowsSignal {
  const listeners = new Set<() => void>();
  return {
    notify: () => {
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The row the person chose, while it is still listed. On the root grid a
 * chosen cell that leaves passes the choice to the next cell in reading order.
 */
function survivingChoice(
  choice: string | null,
  values: ReadonlyArray<string>,
  previousRootValues: ReadonlyArray<string> | null,
): string | null {
  if (choice === null || values.includes(choice)) return choice;
  if (previousRootValues === null || values.length === 0) return null;
  return findNextSurvivingValue(choice, previousRootValues, values);
}

function pointActiveDescendant(
  option: HTMLElement | undefined,
  targets: ReadonlyArray<HTMLElement | null>,
): void {
  for (const target of targets) {
    if (target === null) continue;
    if (option === undefined || option.id.length === 0) {
      target.removeAttribute("aria-activedescendant");
    } else {
      target.setAttribute("aria-activedescendant", option.id);
    }
  }
}

interface OpenerSelectionSyncProps {
  readonly selected: string;
  readonly setSelected: Dispatch<SetStateAction<string>>;
  readonly choiceRef: RefObject<string | null>;
  readonly scrollPendingRef: RefObject<boolean>;
  /** Changes with the query and the page; a change selects the first row. */
  readonly scope: string;
  readonly rootGridActive: boolean;
  readonly rowsSignal: RowsSignal;
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly inputRef: RefObject<HTMLInputElement | null>;
}

/**
 * Runs after every change to the rows or the selection: picks the selected row
 * by the opener's rules, then, once cmdk's store holds it, points
 * `aria-activedescendant` on the input and the list at its DOM id and scrolls
 * it into view when a key or a list change (never the pointer) moved it.
 */
function OpenerSelectionSync(props: OpenerSelectionSyncProps) {
  const {
    selected,
    setSelected,
    choiceRef,
    scrollPendingRef,
    scope,
    rootGridActive,
    rowsSignal,
    listRef,
    inputRef,
  } = props;
  // cmdk's store takes the controlled value one commit after `selected`.
  const storeValue = useCommandState(
    (state): string | undefined => state.value,
  );
  // cmdk writes its own, older active descendant when this id changes; the
  // subscription re-runs the sync after it.
  useCommandState((state): string | undefined => state.selectedItemId);
  const [, setRowsVersion] = useState(0);
  const scopeRef = useRef<string | null>(null);
  const rootValuesRef = useRef<ReadonlyArray<string>>([]);

  useLayoutEffect(
    () => rowsSignal.subscribe(() => setRowsVersion((version) => version + 1)),
    [rowsSignal],
  );

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const options = visibleEnabledOptions(list);
    const values = options.map(optionValue);
    if (scopeRef.current !== scope) {
      scopeRef.current = scope;
      choiceRef.current = null;
    }
    choiceRef.current = survivingChoice(
      choiceRef.current,
      values,
      rootGridActive ? rootValuesRef.current : null,
    );
    rootValuesRef.current = rootGridActive ? values : [];
    const nothing = isNoRow(selected) ? selected : NO_ROW;
    const next = choiceRef.current ?? values.at(0) ?? nothing;
    if (next !== selected) {
      scrollPendingRef.current = true;
      setSelected(next);
      return;
    }
    if (storeValue !== selected) return;
    const option = options.find((el) => optionValue(el) === selected);
    pointActiveDescendant(option, [inputRef.current, list]);
    if (scrollPendingRef.current && option !== undefined) {
      scrollOptionIntoView(option);
    }
    scrollPendingRef.current = false;
  });

  return null;
}

interface OpenerCommandProps {
  readonly children: ReactNode;
  readonly initialValue: string;
  readonly query: string;
  readonly pageId: string | null;
  readonly rootGridActive: boolean;
  readonly rowsSignal: RowsSignal;
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly columnRef: RefObject<HTMLDivElement | null>;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

type RootGridArrow = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

function isRootGridArrow(
  key: string,
  event: KeyboardEvent<HTMLDivElement>,
): key is RootGridArrow {
  return (
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (key === "ArrowLeft" ||
      key === "ArrowRight" ||
      key === "ArrowUp" ||
      key === "ArrowDown") &&
    !(
      event.target instanceof Element && event.target.closest("button") !== null
    )
  );
}

/**
 * The opener's cmdk root and the selection it owns. cmdk's filtering is off
 * (the views rank their rows) and so are its pointer and keyboard selection:
 * the opener moves the selection itself, so cmdk never focuses the input of
 * an idle split pane. `children` do not re-render when only the selection
 * moves.
 *
 * - Until the person moves the selection, the first row is selected.
 * - A row they moved to stays selected, by id, while it is still listed, even
 *   as its title, parent or position change.
 * - A new query or page, or the chosen row leaving the list, selects the first
 *   row again; on the root grid, the next cell in reading order.
 * - Hover moves the selection only in the opener that has keyboard focus.
 */
function OpenerCommand(props: OpenerCommandProps) {
  const {
    children,
    initialValue,
    query,
    pageId,
    rootGridActive,
    rowsSignal,
    listRef,
    inputRef,
    columnRef,
    onKeyDown,
  } = props;
  const [selected, setSelected] = useState(initialValue);
  const browserHostGuard = useBrowserHostCommandGuard("pane");
  // The row the person moved the selection to; `null` follows the first row.
  const choiceRef = useRef<string | null>(null);
  const scrollPendingRef = useRef(false);

  useKeepSelectedOptionInViewOnResize(listRef);

  const choose = (option: HTMLElement | undefined, scroll: boolean) => {
    browserHostGuard.armKeyboard(scroll ? (option ?? null) : null);
    if (option === undefined) return;
    const value = optionValue(option);
    choiceRef.current = value;
    scrollPendingRef.current = scroll;
    setSelected(value);
  };

  // cmdk still sets its value for a click and for its first row after a query
  // change; an empty value means it found no row.
  const handleValueChange = (value: string) => {
    if (value !== "") {
      setSelected(value);
      return;
    }
    setSelected((current) => (current === NO_ROW ? NO_ROW_AGAIN : NO_ROW));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown(event);
    const list = listRef.current;
    if (
      event.defaultPrevented ||
      list === null ||
      event.nativeEvent.isComposing ||
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports a key an input method handles with isComposing false; only keyCode 229 marks it, and there is no non-deprecated spelling
      event.keyCode === 229
    ) {
      return;
    }
    // Arrow, Home, End and Page keys name the same key on every layout.
    const { key } = event;
    if (rootGridActive && isRootGridArrow(key, event)) {
      const target = rootGridTarget(key, list, columnRef.current);
      if (target !== undefined) {
        event.preventDefault();
        choose(target, true);
        return;
      }
    }
    if (key === "PageDown" || key === "PageUp") {
      event.preventDefault();
      const target = paletteRowOnePageAway(
        list,
        key === "PageDown" ? "down" : "up",
      );
      if (target !== null && target.getAttribute("aria-disabled") !== "true") {
        choose(target, true);
      }
      return;
    }
    const move = listMoveForKey(key, event);
    if (move === null) return;
    event.preventDefault();
    choose(optionAfterMove(list, selected, move), true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(document.activeElement)) return;
    const option =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[cmdk-item=""]')
        : null;
    if (option === null || option.getAttribute("aria-disabled") === "true") {
      return;
    }
    if (optionValue(option) !== selected) choose(option, false);
  };

  // `label` is what actually names the search box: cmdk points the input's
  // `aria-labelledby` at its own hidden label element, so without this the
  // input's `aria-label` is overridden by an empty name.
  return (
    <Command
      {...browserHostGuard.handlers}
      value={selected}
      onValueChange={handleValueChange}
      shouldFilter={false}
      disablePointerSelection
      label="Open into pane"
      onKeyDown={handleKeyDown}
      onPointerMove={handlePointerMove}
      variant="opener"
      className="h-full min-h-0"
    >
      {children}
      <OpenerSelectionSync
        selected={selected}
        setSelected={setSelected}
        choiceRef={choiceRef}
        scrollPendingRef={scrollPendingRef}
        scope={JSON.stringify([pageId, query])}
        rootGridActive={rootGridActive}
        rowsSignal={rowsSignal}
        listRef={listRef}
        inputRef={inputRef}
      />
    </Command>
  );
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

function useOpeningMeasurement(props: PaneOpenerProps) {
  const { epicId, tabId, groupId, active } = props;
  const focused = usePaneFocused();
  const snapshot = use(SnapshotLoadingContext);
  const confirmed =
    snapshot?.snapshotLoaded === true && snapshot.snapshotFetchError === null;
  const measureEmpty = useCallback(
    (element: HTMLDivElement | null) => {
      if (
        !element ||
        !active ||
        !focused ||
        !confirmed ||
        element.closest("[data-tile-find-scope], [data-open-bound]")
      )
        return undefined;
      return commitOpeningPane({
        epicId,
        tabId,
        element,
        seeded:
          seededOpenerPaneId(
            useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null,
          ) === groupId,
        node: { type: "blank", id: groupId, instanceId: groupId },
      });
    },
    [active, confirmed, epicId, focused, tabId, groupId],
  );
  return { confirmed: confirmed && active, measureEmpty };
}

function AvailablePaneOpener(props: PaneOpenerProps) {
  const { epicId, tabId, groupId, active } = props;
  const { confirmed, measureEmpty } = useOpeningMeasurement(props);
  const router = useCommandPaletteRouter();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const focusedActivation = useRef<string | null>(null);
  const coarsePointer = useCoarsePointer();
  const [rowsSignal] = useState(createRowsSignal);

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
  const dispatch = usePaneDispatch();

  const handleBack = () => {
    popSubpage();
    if (!coarsePointer) {
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  const handleSelectItem = (item: CommandItemShape) => {
    if (
      dispatch &&
      item.subpage === null &&
      !item.openerNavigation &&
      !dispatch.allows(dispatch.begin())
    )
      return;
    runItem(item);
    // Clicking a category option moves focus onto `[cmdk-list][tabIndex=-1]`;
    // return it to the search box on fine pointers so immediate typing filters
    // the opened sub-page without raising a software keyboard on touch devices.
    if (item.subpage !== null && !coarsePointer) {
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  // The text-search step-2 sub-page is rendered by a bespoke view (query +
  // options + results) rather than the generic fuzzy list, and is never
  // ranked: content search is literal/regex, so the pattern must never
  // fuzzy-filter the result rows.
  const searchRunTarget =
    activeSubpage !== null && isSearchRunSubpageId(activeSubpage.id)
      ? parseSearchRunSubpageId(activeSubpage.id)
      : null;

  // The Files step-2 result lists come pre-ranked from `workspace.searchPaths`
  // (host Fuse, typo/transposition tolerant). The opener must NOT re-score or
  // re-order them or drop typo matches, and must not hide the typed
  // notice/truncation rows under a non-matching query. Ranking stays ON for
  // the Files step-1 source picker and every other opener page.
  const hostRankedResultSubpage =
    activeSubpage !== null && isFilesResultSubpageId(activeSubpage.id);

  const rootGridActive = activeSubpage === null && query.trim() === "";
  const rankQuery =
    searchRunTarget === null && !hostRankedResultSubpage ? query : null;
  const openerRows = useMemo<OpenerRows>(
    () => ({ rankQuery, rowsChanged: rowsSignal.notify }),
    [rankQuery, rowsSignal],
  );
  const initialRootValue =
    openerItems.find((item) => item.disabled !== true)?.id ?? NO_ROW;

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

  // Escape backs out of a sub-page (returning focus to the input on fine
  // pointers, including when Back was focused); at the root it does nothing
  // (the pane stays empty/open, still a drop target).
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && activeSubpage !== null) {
      event.preventDefault();
      event.stopPropagation();
      handleBack();
    }
  };

  return (
    <div
      ref={measureEmpty}
      data-confirmed-opener={String(confirmed)}
      data-testid="pane-opener"
      data-group-id={groupId}
      className="flex h-full min-h-0 w-full flex-col"
    >
      <OpenerCommand
        initialValue={initialRootValue}
        query={query}
        pageId={activeSubpage?.id ?? null}
        rootGridActive={rootGridActive}
        rowsSignal={rowsSignal}
        listRef={listRef}
        inputRef={inputRef}
        columnRef={columnRef}
        onKeyDown={handleKeyDown}
      >
        <div
          ref={columnRef}
          data-pane-opener-column=""
          className="flex h-full min-h-0 flex-col"
        >
          <OpenerRowsProvider value={openerRows}>
            <PaletteQueryProvider value={query}>
              <CommandInput
                data-pane-navigation=""
                ref={inputRef}
                value={query}
                onValueChange={handleQueryChange}
                leading={
                  activeSubpage !== null ? (
                    <InputGroupButton
                      size="icon-xs"
                      aria-label="Back"
                      data-opener-back-button="true"
                      data-pane-navigation=""
                      data-own-hit-area=""
                      onClick={handleBack}
                      onKeyDown={(event) => {
                        const { key } = event;
                        if (key === "Enter") {
                          event.preventDefault();
                          event.stopPropagation();
                          handleBack();
                        } else if (key === " ") {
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
                data-pane-navigation=""
                ref={listRef}
                data-pane-opener-list=""
                data-opener-layout={rootGridActive ? "grid" : "list"}
                className="max-h-none min-h-0 flex-1"
              >
                {renderListBody()}
              </CommandList>
            </PaletteQueryProvider>
          </OpenerRowsProvider>
        </div>
      </OpenerCommand>
    </div>
  );
}
