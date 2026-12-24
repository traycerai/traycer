import { useTaskAwaitingFirstSession } from "@/stores/epics/use-new-task-handoff";
import { HostPickerRefreshControl } from "@/components/settings/host-scope/host-refresh-buttons";
import {
  Check,
  ListFilter,
  MoreHorizontal,
  RotateCcw,
  Search,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { LeftPanelSlotProps } from "@/components/epic-canvas/sidebar/left-panel-registry";
import { PanelSearchField } from "@/components/epic-canvas/sidebar/epic-sidebar-search-field";
import { BrowserCreatePicker } from "./browser-create-picker";
import { useBrowserListModel } from "./use-browser-list-model";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import {
  HOST_PICKER_ACTION_ICON,
  HOST_PICKER_ACTION_ROW,
  HOST_PICKER_STATUS_LINE,
} from "@/components/settings/host-scope/host-picker-action-row";
import { useEpicNodeHostIds } from "@/hooks/epic/use-epic-node-host-ids";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useBrowserLinkHostChoices } from "./browser-link-host-choices";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import {
  useSurfaceHostPin,
  useTabSurfaceKey,
} from "@/hooks/host/use-surface-host-pin";
import { useBrowserPanelPreferences } from "@/stores/epics/browser-panel-store";
import { shortMachineName } from "@/lib/host/short-machine-name";
import {
  usePanelHeaderSearchOpen,
  usePanelHeaderSearchQuery,
  usePanelHeaderSearchSlot,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";

export const BROWSERS_PANEL_ID = "browsers";
/** The list's search or, while there is no list, the first button. */
function focusHostSearch(content: HTMLDivElement | null): void {
  if (content === null || isCoarsePointer()) return;
  const search = content.querySelector<HTMLElement>('[role="combobox"]');
  (search ?? content.querySelector("button"))?.focus();
}

/** The menu's arrow keys, which skip buttons that are not menu items. */
function moveBetweenButtons(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  const from = buttons.findIndex((button) => button === event.target);
  const to = from + (event.key === "ArrowDown" ? 1 : -1);
  buttons.at(to % buttons.length)?.focus();
}

/** The Browsers header's add control. */
export function BrowsersPanelAdd(props: LeftPanelSlotProps) {
  return (
    <BrowserCreatePicker
      epicId={props.epicId}
      tabId={props.tabId}
      onOpened={null}
      testId="epic-browsers-panel-add"
      trigger="icon"
    />
  );
}

/** The Browsers header's other controls: search, the "…" menu and the filter. */
export function BrowsersPanelActions(props: LeftPanelSlotProps) {
  const opening = useTaskAwaitingFirstSession(props.epicId);
  const searchOpen = usePanelHeaderSearchOpen(props.tabId, BROWSERS_PANEL_ID);
  const openSearch = usePanelHeaderSearchStore((state) => state.openSearch);
  // Search waits for something to search. The "…" menu stays: it holds where
  // links from this task open, which matters before the first browser.
  const hasBrowsers =
    useBrowserListModel(props.epicId, "", null).rows.length > 0;
  return (
    <>
      {searchOpen || !hasBrowsers ? null : (
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          disabled={opening}
          retainEnabledAppearance={opening}
          aria-label="Search browsers"
          data-testid="epic-browsers-panel-search"
          onClick={() => openSearch(props.tabId, BROWSERS_PANEL_ID, "")}
        >
          <Search className="size-4" aria-hidden />
        </Button>
      )}
      <BrowserMoreMenu epicId={props.epicId} tabId={props.tabId} />
      <BrowserOfflineFilter
        epicId={props.epicId}
        tabId={props.tabId}
        mobile={false}
      />
    </>
  );
}

/** One offline preference shared by the rail and task switcher. */
export function BrowserOfflineFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly mobile: boolean;
}) {
  const opening = useTaskAwaitingFirstSession(props.epicId);
  const preferences = useBrowserPanelPreferences(props.epicId);
  const filterOpen = usePanelHeaderMenuOpen(
    props.tabId,
    BROWSERS_PANEL_ID,
    "filter",
  );
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const showFilter = filterOpen && !opening;
  const label = preferences.showOffline
    ? "Filter browsers, 1 filter active"
    : "Filter browsers";
  return (
    <DropdownMenu
      modal={false}
      open={showFilter}
      onOpenChange={(open) =>
        setMenuOpen(props.tabId, BROWSERS_PANEL_ID, "filter", open && !opening)
      }
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          disabled={opening}
          retainEnabledAppearance={opening}
          aria-label={label}
          data-testid={
            props.mobile
              ? "switcher-browsers-filter"
              : "epic-browsers-panel-filter"
          }
          className="relative"
        >
          <ListFilter className="size-4" aria-hidden />
          {preferences.showOffline ? (
            <span
              aria-hidden
              className="pointer-events-none absolute -right-1 -top-1 flex size-3.5 items-center justify-center rounded-full bg-foreground text-micro leading-none font-semibold text-background ring-1 ring-background"
            >
              1
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max"
        data-testid="epic-browsers-panel-filter-menu"
      >
        <DropdownMenuCheckboxItem
          checked={preferences.showOffline}
          onCheckedChange={preferences.setShowOffline}
        >
          Show offline hosts
        </DropdownMenuCheckboxItem>
        {props.mobile ? (
          <>
            <DropdownMenuSeparator />
            <BrowserLinkHostSub
              epicId={props.epicId}
              tabId={props.tabId}
              menuId="filter"
              showValue={false}
            />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The header's "…" menu: where links from this task open. */
function BrowserMoreMenu(props: LeftPanelSlotProps) {
  const opening = useTaskAwaitingFirstSession(props.epicId);
  const open = usePanelHeaderMenuOpen(props.tabId, BROWSERS_PANEL_ID, "more");
  const shown = open && !opening;
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  return (
    <DropdownMenu
      modal={false}
      open={shown}
      onOpenChange={(next) =>
        setMenuOpen(props.tabId, BROWSERS_PANEL_ID, "more", next && !opening)
      }
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          disabled={opening}
          retainEnabledAppearance={opening}
          aria-label="More browser actions"
          data-testid="epic-browsers-panel-more"
        >
          <MoreHorizontal className="size-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max"
        data-testid="epic-browsers-panel-more-menu"
      >
        <BrowserLinkHostSub
          epicId={props.epicId}
          tabId={props.tabId}
          menuId="more"
          showValue
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The "Open links on" submenu, inside the header menu `menuId`. */
function BrowserLinkHostSub(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly menuId: "filter" | "more";
  readonly showValue: boolean;
}) {
  const [hostMenuOpen, setHostMenuOpen] = useState(false);
  const hostMenuTrigger = useRef<HTMLDivElement>(null);
  const hostMenuContent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hostMenuOpen || isCoarsePointer()) return;
    // A pointer-opened Radix submenu focuses its trigger during the opening press.
    const frame = requestAnimationFrame(() =>
      focusHostSearch(hostMenuContent.current),
    );
    return () => cancelAnimationFrame(frame);
  }, [hostMenuOpen]);
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const surfaceKey = useTabSurfaceKey("browsers", props.tabId);
  return (
    <DropdownMenuSub open={hostMenuOpen} onOpenChange={setHostMenuOpen}>
      <DropdownMenuSubTrigger
        ref={hostMenuTrigger}
        onClick={(event) => {
          if (!hostMenuOpen || isCoarsePointer()) return;
          event.preventDefault();
          focusHostSearch(hostMenuContent.current);
        }}
        onPointerLeave={(event) => {
          if (hostMenuOpen) event.preventDefault();
        }}
      >
        Open links on{" "}
        {props.showValue ? (
          <BrowserHostFilterValue surfaceKey={surfaceKey} />
        ) : null}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        ref={hostMenuContent}
        onFocus={(event) => {
          if (event.target === event.currentTarget)
            focusHostSearch(event.currentTarget);
        }}
        className="flex w-[min(90vw,28rem)] flex-col overflow-hidden"
      >
        <BrowserHostFilterChoices
          surfaceKey={surfaceKey}
          epicId={props.epicId}
          onFocusLost={() => focusHostSearch(hostMenuContent.current)}
          onDismiss={() => {
            setHostMenuOpen(false);
            hostMenuTrigger.current?.focus();
          }}
          onAccepted={() =>
            setMenuOpen(props.tabId, BROWSERS_PANEL_ID, props.menuId, false)
          }
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function BrowserHostFilterValue(props: {
  readonly surfaceKey: string;
}): ReactNode {
  const hostPin = useSurfaceHostPin(props.surfaceKey);
  const options = useHostOptions();
  const selected = options.hosts.find(
    (host) => host.hostId === hostPin.selection,
  );
  let fullName = "Selected host";
  if (hostPin.selection === null) fullName = "Default";
  else if (selected !== undefined && selected.name !== selected.hostId)
    fullName = selected.name;
  const unavailable =
    hostPin.selection !== null && hostPin.honoredSelection === null;
  const short = shortMachineName(fullName);
  const ambiguous =
    selected !== undefined &&
    options.hosts.some(
      (host) =>
        host.hostId !== selected.hostId &&
        shortMachineName(host.name) === short,
    );
  const accessibleValue = unavailable ? `${fullName} unavailable` : fullName;
  return (
    <>
      <TooltipWrapper
        label={accessibleValue}
        side="top"
        sideOffset={4}
        align="end"
      >
        <span
          aria-hidden
          className="max-w-40 min-w-0 truncate text-ui-xs text-muted-foreground"
        >
          {ambiguous ? fullName : short}
          {unavailable ? " unavailable" : null}
        </span>
      </TooltipWrapper>
      <span className="sr-only">{accessibleValue}</span>
    </>
  );
}

/**
 * The machine a link opened from this task lands on: the Browsers surface
 * pin `useBrowserOpenHost` reads. Browser discovery does not read or write
 * this selection.
 */
function BrowserHostFilterChoices(props: {
  readonly surfaceKey: string;
  readonly epicId: string;
  /** The focused button went as the list came, or the list as it went. */
  readonly onFocusLost: () => void;
  readonly onDismiss: () => void;
  readonly onAccepted: () => void;
}) {
  const options = useHostOptions();
  const hostPin = useSurfaceHostPin(props.surfaceKey);
  const taskHostIds = useEpicNodeHostIds();
  const { choices, choose, recentIds } = useBrowserLinkHostChoices(
    options,
    hostPin,
    taskHostIds,
    props,
  );
  const noList =
    choices.length === 0 && (options.isLoading || options.listsFailed);
  const { onFocusLost } = props;
  useEffect(() => {
    if (document.activeElement === document.body) onFocusLost();
  }, [noList, onFocusLost]);
  const followingHostName =
    choices.find((host) => host.hostId === hostPin.followingHostId)?.name ??
    "Task host";
  const missingPin =
    options.listsResolved &&
    !options.listsFailed &&
    hostPin.selection !== null &&
    !choices.some((choice) => choice.hostId === hostPin.selection);
  const actions = (
    <>
      {missingPin ? (
        <p role="status" className={HOST_PICKER_STATUS_LINE}>
          The selected host is unavailable.
        </p>
      ) : null}
      <button
        type="button"
        aria-pressed={hostPin.selection === null}
        className={HOST_PICKER_ACTION_ROW}
        onClick={() => {
          hostPin.setSelection(null);
          props.onAccepted();
        }}
      >
        Follow task host
        <span className="min-w-0 flex-1 truncate text-end text-muted-foreground">
          {followingHostName}
        </span>
        {hostPin.selection === null ? (
          <Check aria-hidden className="size-4 shrink-0" />
        ) : null}
      </button>
      {options.isLoading ? (
        <p role="status" className={HOST_PICKER_STATUS_LINE}>
          {choices.length === 0 ? "Loading hosts…" : "Loading more hosts…"}
        </p>
      ) : null}
      {options.listsFailed && !options.isLoading ? (
        <button
          type="button"
          className={HOST_PICKER_ACTION_ROW}
          onClick={options.retryLists}
        >
          <RotateCcw aria-hidden className={HOST_PICKER_ACTION_ICON} />
          Retry loading hosts
        </button>
      ) : null}
    </>
  );
  if (noList) {
    return (
      <div
        role="presentation"
        className="contents"
        onKeyDown={moveBetweenButtons}
      >
        <DropdownMenuLabel className="ms-0.5">Open links on</DropdownMenuLabel>
        {actions}
      </div>
    );
  }
  return (
    <HostChoiceList
      choices={choices}
      selectedId={hostPin.selection}
      recentIds={recentIds}
      heading="Open links on"
      alwaysShowSearch
      onChoose={(hostId) => {
        const choice = choices.find((row) => row.hostId === hostId);
        if (choice !== undefined && choose(choice)) props.onAccepted();
      }}
      refreshControl={<HostPickerRefreshControl />}
      onDismiss={props.onDismiss}
      renderRow={null}
      footer={actions}
    />
  );
}

/**
 * Search mode for the browsers panel - the same shape as the artifacts
 * panel: one shared `PanelSearchField`
 * portaled into the header slot the panel traded its title row for.
 */
export function BrowserSearchHeaderInput(props: {
  readonly tabId: string;
  readonly resultCount: number;
}) {
  const { tabId } = props;
  const query = usePanelHeaderSearchQuery(tabId, BROWSERS_PANEL_ID);
  const headerSlot = usePanelHeaderSearchSlot(tabId, BROWSERS_PANEL_ID);
  const setSearchQuery = usePanelHeaderSearchStore(
    (state) => state.setSearchQuery,
  );
  const closeSearch = usePanelHeaderSearchStore((state) => state.closeSearch);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (headerSlot !== null) inputRef.current?.focus();
  }, [headerSlot]);

  const onSearchQueryChange = useCallback(
    (value: string) => setSearchQuery(tabId, BROWSERS_PANEL_ID, value),
    [setSearchQuery, tabId],
  );
  const exitSearch = useCallback(
    () => closeSearch(tabId, BROWSERS_PANEL_ID),
    [closeSearch, tabId],
  );
  const clearSearch = useCallback(() => {
    onSearchQueryChange("");
    inputRef.current?.focus();
  }, [onSearchQueryChange]);
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      exitSearch();
    },
    [exitSearch],
  );

  const inputRow = (
    <PanelSearchField
      value={query}
      onValueChange={onSearchQueryChange}
      onClear={clearSearch}
      onClose={exitSearch}
      onKeyDown={handleKeyDown}
      ref={inputRef}
      combobox={null}
      placeholder="Search browsers…"
      label="Search browsers"
      clearLabel="Clear browser search"
      closeLabel="Close browser search"
      testIdPrefix="epic-browser-search"
      className="h-7"
    />
  );

  return (
    <>
      {headerSlot === null ? null : createPortal(inputRow, headerSlot)}
      <p className="sr-only" role="status" aria-live="polite">
        {browserSearchStatusMessage(query, props.resultCount)}
      </p>
    </>
  );
}

function browserSearchStatusMessage(
  query: string,
  resultCount: number,
): string {
  if (query.trim().length === 0) return "";
  if (resultCount === 0) return "No browsers match your search.";
  return `${resultCount} browser ${resultCount === 1 ? "result" : "results"}.`;
}
