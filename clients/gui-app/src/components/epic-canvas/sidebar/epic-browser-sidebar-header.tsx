import { useTaskAwaitingFirstSession } from "@/stores/epics/use-new-task-handoff";
import { HostPickerRefreshControl } from "@/components/settings/host-scope/host-refresh-buttons";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ListFilter,
  RotateCcw,
  Search,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import type { LeftPanelSlotProps } from "@/components/epic-canvas/sidebar/left-panel-registry";
import { PanelSearchField } from "@/components/epic-canvas/sidebar/epic-sidebar-search-field";
import { BrowserCreatePicker } from "./browser-create-picker";
import { useTaskHasBrowsers } from "./use-browser-list-model";
import { useOpenPanelSearch } from "./use-open-panel-search";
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
function focusHostSearch(content: HTMLDivElement | null): void {
  if (!isCoarsePointer())
    content?.querySelector<HTMLInputElement>('[role="combobox"]')?.focus();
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

/** The Browsers header's other controls: search, and the filter. */
export function BrowsersPanelActions(props: LeftPanelSlotProps) {
  const opening = useTaskAwaitingFirstSession(props.epicId);
  const searchOpen = usePanelHeaderSearchOpen(props.tabId, BROWSERS_PANEL_ID);
  const openSearch = useOpenPanelSearch(props.tabId, BROWSERS_PANEL_ID);
  // Search waits for something to search. The filter stays: it also holds
  // where links from this task open, which matters before the first browser.
  const hasBrowsers = useTaskHasBrowsers(props.epicId);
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
          onClick={openSearch}
        >
          <Search className="size-4" aria-hidden />
        </Button>
      )}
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
  const preferences = useBrowserPanelPreferences(props.epicId);
  const filterOpen = usePanelHeaderMenuOpen(
    props.tabId,
    BROWSERS_PANEL_ID,
    "filter",
  );
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const placement = useColumnOverlayPlacement("row");
  const showFilter = filterOpen && !opening;
  const label = preferences.showOffline
    ? "Filter browsers, 1 filter active"
    : "Filter browsers";
  const surfaceKey = useTabSurfaceKey("browsers", props.tabId);
  // Nothing fits beside a phone's menu, so there the hosts take its place.
  const hostsReplaceMenu = props.mobile && hostMenuOpen;
  const menuContent = useRef<HTMLDivElement>(null);
  // Changing the menu's page takes the chosen row away, and the focus with it.
  // The hosts take it as a list, not as their search, which on touch would
  // raise the keyboard.
  useLayoutEffect(() => {
    const menu = menuContent.current;
    if (menu === null || document.activeElement !== document.body) return;
    const hosts = menu.querySelector<HTMLElement>('[role="listbox"]');
    (hosts ?? menu).focus();
  }, [hostsReplaceMenu]);
  const closeFilter = (): void =>
    setMenuOpen(props.tabId, BROWSERS_PANEL_ID, "filter", false);
  return (
    <DropdownMenu
      modal={false}
      open={showFilter}
      onOpenChange={(open) => {
        // Reset on opening: on closing, the menu would change its page while
        // it is still fading out.
        if (open) setHostMenuOpen(false);
        setMenuOpen(props.tabId, BROWSERS_PANEL_ID, "filter", open && !opening);
      }}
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
        ref={menuContent}
        side={props.mobile ? "bottom" : (placement?.side ?? "right")}
        align={props.mobile ? "end" : (placement?.align ?? "start")}
        className={
          hostsReplaceMenu
            ? "flex w-[min(90vw,28rem)] flex-col overflow-hidden"
            : "w-max"
        }
        data-testid="epic-browsers-panel-filter-menu"
      >
        {hostsReplaceMenu ? (
          <>
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                setHostMenuOpen(false);
              }}
            >
              <ChevronLeft className="size-4" />
              Back
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <div ref={hostMenuContent} className="contents">
              <BrowserHostFilterChoices
                surfaceKey={surfaceKey}
                epicId={props.epicId}
                onDismiss={closeFilter}
                onAccepted={closeFilter}
              />
            </div>
          </>
        ) : (
          <>
            <DropdownMenuCheckboxItem
              checked={preferences.showOffline}
              onCheckedChange={preferences.setShowOffline}
            >
              Show offline hosts
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            {props.mobile ? (
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault();
                  setHostMenuOpen(true);
                }}
              >
                Open links on
                <ChevronRight className="ml-auto size-4" />
              </DropdownMenuItem>
            ) : (
              <DropdownMenuSub
                open={hostMenuOpen}
                onOpenChange={setHostMenuOpen}
              >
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
                  Open links on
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
                    onDismiss={() => {
                      setHostMenuOpen(false);
                      hostMenuTrigger.current?.focus();
                    }}
                    onAccepted={closeFilter}
                  />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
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
          <Check aria-hidden className="size-4 shrink-0 text-primary" />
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
          {choices.length === 0
            ? "Try loading hosts again"
            : "Retry loading missing hosts"}
        </button>
      ) : null}
    </>
  );
  if (choices.length === 0 && (options.isLoading || options.listsFailed)) {
    return (
      <>
        <DropdownMenuLabel className="ms-0.5">Open links on</DropdownMenuLabel>
        {actions}
      </>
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
