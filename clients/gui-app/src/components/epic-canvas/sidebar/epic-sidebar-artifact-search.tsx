/**
 * Active-query artifact search for the Epic sidebar's artifact panel.
 *
 * Search is a MODE, not a permanent fixture: there is no resting search box.
 * The panel header's overflow menu owns the affordance, and entering search
 * trades the header row for the input rather than stacking a second row under
 * it. Typing into the focused tree enters the mode too; Escape leaves it.
 *
 * The affordance is gated on the Epic having ANY artifacts, and on nothing
 * else. It was once gated on holding at least ten, which hid it from most
 * Epics and read as a removed feature; whether nine artifacts are worth
 * filtering is the user's call, not this module's. Zero is not a judgement
 * call - there is nothing to match - so search is withheld only there. See
 * `useArtifactSearchAvailable`.
 *
 * While the mode is on, the input's DOM is portaled into the header's slot but
 * the component tree is unchanged - so the host query, same-scope retention,
 * combobox keyboard navigation, every load / empty / mirror-unavailable /
 * unsupported / error state, and opening a hit through the authoritative
 * selection route all stay in ONE component, right next to the results they
 * drive.
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { FileText, Search, SearchX } from "lucide-react";
import type {
  SearchArtifactHit,
  SearchArtifactsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
} from "@/hooks/epic/use-epic-index-question";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  chatTileIntent,
  type TileOpenGesture,
} from "@/lib/canvas/tile-open/intent";
import { listedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import {
  epicNodeRefForIndexArtifact,
  epicNodeRefForNodeId,
} from "@/lib/epic-selectors";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { useEpicStore } from "@/hooks/use-epic-store";
import { artifactsAwaitIndex } from "@/lib/registries/artifact-index-seam";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPinRequest } from "@/stores/epics/artifact-index/use-artifact-pin-request";
import {
  highlightSegmentsFromByteRanges,
  type SnippetByteRange,
} from "@/lib/artifacts/highlight-byte-ranges";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { EpicArtifactIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import { displayTitle } from "@/lib/display-title";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  STATUS_DOT_CLASSES,
  STATUS_LABELS,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { SidebarPanelEmptyState } from "@/components/epic-canvas/sidebar/sidebar-panel-empty-state";
import {
  isTypeToFilterEditableTarget,
  isTypeToFilterKey,
} from "@/components/epic-canvas/sidebar/epic-sidebar-filter";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { PanelSearchField } from "@/components/epic-canvas/sidebar/epic-sidebar-search-field";
import {
  type ArtifactSearchResults,
  deriveArtifactSearchStatusMessage,
  useArtifactSearchResults,
} from "@/components/epic-canvas/sidebar/use-artifact-search-results";
import { useArtifactSearchAvailable } from "@/components/epic-canvas/sidebar/artifact-search-availability";
import {
  usePanelHeaderSearchOpen,
  usePanelHeaderSearchQuery,
  usePanelHeaderSearchSlot,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import {
  useArtifactTypeFilter,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { SidebarContent } from "@/components/ui/sidebar";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  FINGER_ARTIFACT_RESULT_CLASS,
  useArtifactTreeSurface,
} from "./artifact-tree-surface";
import {
  ArtifactResultRevealButton,
  ArtifactSearchStatus,
  ArtifactTypeResultsRegion,
} from "./epic-sidebar-artifact-type-results";
import { useArtifactTypeResults } from "./use-artifact-type-results";

/** The panel whose header this search takes over while it is active. */
const ARTIFACTS_PANEL_ID = "artifacts";

interface ArtifactPanelSearchShellProps {
  readonly epicId: string;
  readonly tabId: string;
  /** The artifact tree; kept mounted (just hidden) while results are shown. */
  readonly children: ReactNode;
}

/**
 * Composes the artifact panel. In browse mode this is JUST the tree - no
 * search box occupies the panel. Entering search mode mounts
 * `ArtifactSearchBox`, which portals its input up into the header row.
 *
 * While a query is active the tree is HIDDEN (display:none) rather than
 * unmounted, so its expansion/filter state and its scroll viewport both survive
 * a round-trip through search mode. Leaving search short-circuits the debounce
 * so the tree returns in the same update cycle, not after the 200 ms delay.
 */
export function ArtifactPanelSearchShell(props: ArtifactPanelSearchShellProps) {
  const searchOpen = usePanelHeaderSearchOpen(props.tabId, ARTIFACTS_PANEL_ID);
  const searchQuery = usePanelHeaderSearchQuery(
    props.tabId,
    ARTIFACTS_PANEL_ID,
  );
  const openSearch = usePanelHeaderSearchStore((s) => s.openSearch);
  const searchAvailable = useArtifactSearchAvailable();
  const closeSearch = usePanelHeaderSearchStore((s) => s.closeSearch);
  const typeActive = useArtifactTypeFilter(props.epicId).length > 0;

  const debouncedRaw = useDebouncedValue(searchQuery, 200);
  // Treat an empty/whitespace box as immediate: clearing or leaving search must
  // restore the tree in the same cycle, not after the typing debounce.
  const debouncedQuery = searchQuery.trim().length === 0 ? "" : debouncedRaw;
  const searchActive = searchOpen && debouncedQuery.trim().length > 0;
  const resultsActive = searchActive || typeActive;

  // Preserve the tree's scroll viewport across search mode. `onScroll` captures
  // the live position while the tree is visible (a hidden element reports 0), and
  // the layout effect restores it the moment search is cleared.
  const treeScrollRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const treeScrollTopRef = useRef(0);
  const handleTreeScroll = useCallback(() => {
    const element = treeScrollRef.current;
    if (!resultsActive && element !== null)
      treeScrollTopRef.current = element.scrollTop;
  }, [resultsActive]);
  useLayoutEffect(() => {
    if (!resultsActive && treeScrollRef.current !== null) {
      treeScrollRef.current.scrollTop = treeScrollTopRef.current;
    }
  }, [resultsActive]);

  // Leaving the availability window while search is already OPEN - the last
  // artifact deleted here, by a collaborator, or in another retained view -
  // has to close the mode, not merely stop new entries into it.
  //
  // Closing the store flag rather than deriving an effective-open locally,
  // because the header reads that same flag independently
  // (`LeftPanelSectionHeader`). A local derive would unmount this box while
  // the header kept the search row, leaving an empty input with nothing
  // portaled into it - a worse version of the state being fixed.
  useEffect(() => {
    if (searchAvailable || !searchOpen) return;
    closeSearch(props.tabId, ARTIFACTS_PANEL_ID);
  }, [searchAvailable, searchOpen, closeSearch, props.tabId]);

  // Type-to-filter: a bare printable key anywhere in the focused tree enters
  // search mode seeded with that character, so the keystroke that started the
  // search is not swallowed by the focus handoff to the header input.
  //
  // Subscribed imperatively rather than via `onKeyDown`: this region is a
  // scroll container, and a JSX key handler would oblige it to claim an
  // interactive role it does not have (the tree inside owns `role="tree"`).
  useEffect(() => {
    const region = panelRef.current;
    if (region === null) return;
    // Both entry points read the same gate, so an Epic with no artifacts cannot
    // reach search by typing into a tree whose header offers no search item.
    if (!searchAvailable || searchOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (isTypeToFilterEditableTarget(event.target)) return;
      if (!isTypeToFilterKey(event)) return;
      event.preventDefault();
      openSearch(props.tabId, ARTIFACTS_PANEL_ID, event.key);
    };
    region.addEventListener("keydown", onKeyDown);
    return () => region.removeEventListener("keydown", onKeyDown);
  }, [props.tabId, searchAvailable, searchOpen, openSearch]);

  return (
    // `overflow-hidden` overrides SidebarContent's default `overflow-auto` so the
    // outer surface never competes with the inner scroll surfaces below: the
    // hidden-scrollbar tree viewport (browse mode) and the results list (search
    // mode) are each the single active scroller for their mode.
    <SidebarContent ref={panelRef} className="overflow-hidden">
      {searchOpen || typeActive ? (
        <ArtifactSearchBox
          epicId={props.epicId}
          tabId={props.tabId}
          searchQuery={searchQuery}
          debouncedQuery={debouncedQuery}
          searchOpen={searchOpen}
        />
      ) : null}
      <div
        ref={treeScrollRef}
        onScroll={handleTreeScroll}
        className={cn(
          // `no-scrollbar` keeps the sidebar's hidden-scrollbar presentation
          // that SidebarContent used to provide for the tree. A block, not a
          // flex column: the windowed tree's list is its direct child and
          // takes its height from its rows, which a flex column would shrink
          // to fit. The padding is the sidebar group's.
          "no-scrollbar min-h-0 flex-1 overflow-auto px-2 py-1",
          resultsActive && "hidden",
        )}
        data-testid="epic-artifact-tree-region"
      >
        {props.children}
      </div>
    </SidebarContent>
  );
}

interface ArtifactSearchBoxProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly searchQuery: string;
  /** Debounced form of `searchQuery`; drives the host request. */
  readonly debouncedQuery: string;
  /** A type-only view can show rows without taking over the header. */
  readonly searchOpen?: boolean;
}

function useArtifactResultSelection(
  visibleHits: readonly Pick<SearchArtifactHit, "artifactId">[],
  response: SearchArtifactsResponse | null,
  indexed: boolean,
) {
  const [staleArtifactId, setStaleArtifactId] = useState<string | null>(null);
  const listboxId = useId();
  const [activeIndex, setActiveIndex] = useState(0);
  const resultCount = visibleHits.length;

  // When the visible result set changes (new query, filter, retained→fresh),
  // reset the active row to the top and clear any stale marker. Done at render
  // time keyed on `results` identity rather than in an effect, so there is no
  // extra commit/paint cycle. Where the task is read through the index lane,
  // one response's hits come and go as their pins answer; while they settle,
  // the active hit stays active.
  const [prevResults, setPrevResults] = useState(visibleHits);
  const [prevResponse, setPrevResponse] = useState(response);
  if (prevResults !== visibleHits) {
    const settling = indexed && prevResponse === response;
    const activeId =
      activeIndex < prevResults.length
        ? prevResults[activeIndex].artifactId
        : null;
    const kept = settling
      ? visibleHits.findIndex((hit) => hit.artifactId === activeId)
      : -1;
    setPrevResults(visibleHits);
    setPrevResponse(response);
    setActiveIndex(Math.max(kept, 0));
    setStaleArtifactId(null);
  }

  const clampedActiveIndex =
    resultCount === 0 ? -1 : Math.min(activeIndex, resultCount - 1);
  const activeOptionId =
    clampedActiveIndex >= 0
      ? `${listboxId}-option-${clampedActiveIndex}`
      : undefined;

  // Scroll the active option into view without stealing focus from the input.
  useEffect(() => {
    if (activeOptionId === undefined) return;
    const element = document.getElementById(activeOptionId);
    element?.scrollIntoView({ block: "nearest" });
  }, [activeOptionId, visibleHits]);

  return {
    listboxId,
    activeOptionId,
    clampedActiveIndex,
    setActiveIndex,
    staleArtifactId,
    setStaleArtifactId,
  };
}

function searchCanShowHits(search: ArtifactSearchResults): boolean {
  return (
    !search.computerNeeded &&
    !search.isUnsupported &&
    !search.isError &&
    search.response?.outcome === "ready"
  );
}

/** Search and type filtering share a result list. Only search takes over the header. */
export function ArtifactSearchBox(props: ArtifactSearchBoxProps) {
  const { epicId, tabId, searchQuery, debouncedQuery } = props;
  const showInput = props.searchOpen !== false;
  // BOTH from the Epic session, and that is the point - these two were read
  // from two different sources (the ambient client, and the app-wide
  // addressable id beside it) and then used together: the id keys the scope
  // signature AND binds every opened hit's tile for life. So during a re-point
  // - when the sidebar stays interactive while only the canvas goes inert -
  // this searched one machine and opened the results as tiles bound to
  // another. One source makes them incapable of disagreeing.
  const activeHostId = useEpicSessionHostId();
  const inputRef = useRef<HTMLInputElement>(null);
  const headerSlot = usePanelHeaderSearchSlot(tabId, ARTIFACTS_PANEL_ID);
  const setSearchQuery = usePanelHeaderSearchStore((s) => s.setSearchQuery);
  const closeSearch = usePanelHeaderSearchStore((s) => s.closeSearch);
  const clearArtifactTypes = useLeftPanelStore(
    (s) => s.clearArtifactTypeFilter,
  );
  const onSearchQueryChange = useCallback(
    (value: string) => setSearchQuery(tabId, ARTIFACTS_PANEL_ID, value),
    [setSearchQuery, tabId],
  );

  const search = useArtifactSearchResults({
    epicId,
    debouncedQuery: showInput ? debouncedQuery : "",
  });
  const {
    searchActive,
    results: allResults,
    response,
    computerNeeded,
    isUnsupported,
    isError,
    isFetching,
    refetch,
  } = search;
  const typeResults = useArtifactTypeResults({
    epicId,
    enabled: !showInput || debouncedQuery.trim() === "",
  });
  const typeActive = typeResults.state !== "idle";

  // Retained hits stay selectable during a refresh. Once an error replaces
  // the list, keyboard navigation and pending opens must lose those hits too.
  const showSearchHits = searchCanShowHits(search);
  const results = useMemo(() => {
    if (!showSearchHits) return [];
    return allResults.filter((hit): hit is SearchArtifactHit =>
      isEpicArtifactKind(hit.kind),
    );
  }, [allResults, showSearchHits]);

  // ── Opening a hit (authoritative selection route) ─────────────────────────
  const handle = useOpenEpicHandle();
  const { openTile } = useEpicTileNavigation();
  const surface = useArtifactTreeSurface();
  const indexSession = useArtifactIndexSession();
  const awaitsIndex = useEpicStore(artifactsAwaitIndex);
  // Results are drawn before the index stands and while it is held, but
  // nothing can say what a hit is then, so none is opened, revealed or called
  // gone.
  const held = awaitsIndex && indexSession === null;
  const confirmation = useEpicIndexConfirmation(indexSession);
  const visibleHits = searchActive ? results : typeResults.results;
  const resultCount = visibleHits.length;
  const {
    listboxId,
    activeOptionId,
    clampedActiveIndex,
    setActiveIndex,
    staleArtifactId,
    setStaleArtifactId,
  } = useArtifactResultSelection(visibleHits, response, awaitsIndex);
  const actionScope = useMemo(
    () => ({
      epicId,
      tabId,
      indexSession,
      activeHostId,
      confirmation,
      searchQuery,
      visibleHits,
    }),
    [
      epicId,
      tabId,
      indexSession,
      activeHostId,
      confirmation,
      searchQuery,
      visibleHits,
    ],
  );
  const requestPin = useArtifactPinRequest(indexSession, actionScope);
  const currentActionScope = useRef<typeof actionScope | null>(null);
  useLayoutEffect(() => {
    currentActionScope.current = actionScope;
    return () => {
      currentActionScope.current = null;
    };
  }, [actionScope]);

  const openHit = useCallback(
    (hit: Pick<SearchArtifactHit, "artifactId">, gesture: TileOpenGesture) => {
      if (held || currentActionScope.current !== actionScope) return;
      const hostId = activeHostId ?? UNKNOWN_HOST_PLACEHOLDER;
      const open = (ref: EpicNodeRef | null): void => {
        if (ref === null) {
          setStaleArtifactId(hit.artifactId);
          return;
        }
        setStaleArtifactId(null);
        openTile(
          chatTileIntent(
            { node: ref, chatOwnerUserId: listedChatOwner(epicId, ref) },
            { tabId },
            gesture,
            "direct_ui",
          ),
          "user",
        );
        // As a row's tap: the surface gets out of the way, the hit already in
        // front included.
        surface?.onRowActivated();
      };
      // Re-resolve the hit against the task's own index rather than the disk
      // mirror it was found in - its pin where the task is read through the
      // index lane, else the Y.Doc projection: a stale / deleted hit resolves
      // to nothing and is reported in place instead of opening anything.
      if (indexSession === null) {
        open(
          epicNodeRefForNodeId(
            handle.store.getState(),
            hit.artifactId,
            hostId,
            activeHostId,
          ),
        );
        return;
      }
      void requestPin(hit.artifactId).then((outcome) => {
        if (
          outcome.state === "cancelled" ||
          currentActionScope.current !== actionScope ||
          epicIndexConfirmationOf(indexSession) !== confirmation
        )
          return;
        open(
          outcome.state === "live"
            ? epicNodeRefForIndexArtifact(outcome.row.artifact, hostId)
            : null,
        );
      });
    },
    [
      held,
      handle,
      epicId,
      activeHostId,
      indexSession,
      requestPin,
      setStaleArtifactId,
      openTile,
      surface,
      tabId,
      actionScope,
      confirmation,
    ],
  );
  const revealHit = useCallback(
    (artifactId: string): void => {
      if (held || currentActionScope.current !== actionScope) return;
      clearArtifactTypes(epicId);
      closeSearch(tabId, ARTIFACTS_PANEL_ID);
      requestSidebarNodeReveal(tabId, artifactId);
    },
    [actionScope, clearArtifactTypes, closeSearch, epicId, held, tabId],
  );

  const clearSearch = useCallback(() => {
    onSearchQueryChange("");
    inputRef.current?.focus();
  }, [onSearchQueryChange]);

  // Leaving search restores the header row and the tree in one step. Escape is
  // unconditional (not "clear first, then exit"): the mode is the thing the
  // user wants out of, and an empty box has no separate resting state now.
  const exitSearch = useCallback(() => {
    closeSearch(tabId, ARTIFACTS_PANEL_ID);
  }, [closeSearch, tabId]);

  // Focus the portaled input as soon as the header slot exists, so both entry
  // paths (header icon, type-to-filter) land the caret without a mouse click.
  useEffect(() => {
    if (!showInput || headerSlot === null) return;
    inputRef.current?.focus();
  }, [headerSlot, showInput]);

  const handleInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        exitSearch();
        return;
      }
      if (resultCount === 0) return;
      const navigationKey = listNavigationKey(event);
      if (navigationKey === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => Math.min(index + 1, resultCount - 1));
      } else if (navigationKey === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => Math.max(index - 1, 0));
      } else if (event.key === "Home") {
        event.preventDefault();
        setActiveIndex(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setActiveIndex(resultCount - 1);
      } else if (event.key === "Enter") {
        if (clampedActiveIndex < 0) return;
        event.preventDefault();
        openHit(visibleHits[clampedActiveIndex], "explicit");
      }
    },
    [
      exitSearch,
      resultCount,
      clampedActiveIndex,
      openHit,
      visibleHits,
      setActiveIndex,
    ],
  );

  const listboxRendered = resultCount > 0;

  const statusMessage = deriveArtifactSearchStatusMessage({
    searchActive,
    computerNeeded,
    isUnsupported,
    isError,
    response,
    resultCount,
    staleActive: staleArtifactId !== null,
  });

  const inputRow = (
    <PanelSearchField
      value={searchQuery}
      onValueChange={onSearchQueryChange}
      onClear={clearSearch}
      onClose={exitSearch}
      onKeyDown={handleInputKeyDown}
      ref={inputRef}
      combobox={{ listboxRendered, listboxId, activeOptionId }}
      placeholder="Search artifacts…"
      label="Search artifacts"
      clearLabel="Clear artifact search"
      closeLabel="Close artifact search"
      testIdPrefix="epic-artifact-search"
      className="h-7"
    />
  );

  return (
    <div
      className={cn(
        "flex min-h-0 flex-col",
        searchActive || typeActive ? "flex-1" : "shrink-0",
      )}
    >
      {/* The header slot is written by a ref callback during the header's
          commit, so it is null only on this component's very first render;
          the resulting store write re-renders us with the target in hand. */}
      {showInput && headerSlot !== null
        ? createPortal(inputRow, headerSlot)
        : null}

      <ArtifactSearchStatus
        scopeNotice={search.scopeNotice}
        message={statusMessage}
      />

      {searchActive ? (
        <ArtifactSearchResultsRegion
          epicId={epicId}
          listboxId={listboxId}
          computerNeeded={computerNeeded}
          isUnsupported={isUnsupported}
          isError={isError}
          isPending={response === null}
          isFetching={isFetching}
          onRetry={refetch}
          response={response}
          results={results}
          activeIndex={clampedActiveIndex}
          onActivate={openHit}
          onReveal={revealHit}
          onHoverIndex={setActiveIndex}
          staleArtifactId={staleArtifactId}
          held={held}
        />
      ) : null}
      {!searchActive && typeActive ? (
        <ArtifactTypeResultsRegion
          epicId={epicId}
          page={typeResults}
          listboxId={listboxId}
          combobox={showInput}
          activeIndex={clampedActiveIndex}
          onActivate={openHit}
          onReveal={revealHit}
          onHoverIndex={setActiveIndex}
          staleArtifactId={staleArtifactId}
          held={held}
        />
      ) : null}
    </div>
  );
}

interface ArtifactSearchResultsRegionProps {
  readonly epicId: string;
  readonly listboxId: string;
  readonly computerNeeded: boolean;
  readonly isUnsupported: boolean;
  readonly isError: boolean;
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly onRetry: () => void;
  readonly response: SearchArtifactsResponse | null;
  readonly results: ReadonlyArray<SearchArtifactHit>;
  readonly activeIndex: number;
  readonly onActivate: (
    hit: SearchArtifactHit,
    gesture: TileOpenGesture,
  ) => void;
  readonly onHoverIndex: (index: number) => void;
  readonly onReveal: (artifactId: string) => void;
  readonly staleArtifactId: string | null;
  /** The results are only drawn: the index does not stand, so none is revealed. */
  readonly held: boolean;
}

function ArtifactSearchResultsRegion(props: ArtifactSearchResultsRegionProps) {
  if (props.computerNeeded) {
    return (
      <ComputerNeededState testId="epic-artifact-search-computer-needed" />
    );
  }
  if (props.isUnsupported) {
    return (
      <SidebarPanelEmptyState
        icon={SearchX}
        title="Search isn't available on this host."
        description="Update this device's Traycer host to search artifacts."
        action={null}
        testId="epic-artifact-search-unsupported"
      />
    );
  }
  if (props.isError) {
    return (
      <div
        className="flex flex-col items-center gap-2 px-4 py-8 text-center"
        data-testid="epic-artifact-search-error"
      >
        <SearchX className="size-8 text-muted-foreground/45" aria-hidden />
        <p className="text-ui-sm text-muted-foreground/70">
          Artifact search failed.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onRetry}
          data-testid="epic-artifact-search-retry"
        >
          Retry
        </Button>
      </div>
    );
  }
  if (props.isPending) {
    // Decorative only: the box's persistent `role="status"` region already
    // announces "Searching artifacts…", so this spinner must not double-announce.
    return (
      <div
        aria-hidden
        className="flex flex-1 items-center justify-center py-8"
        data-testid="epic-artifact-search-loading"
      >
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      </div>
    );
  }
  if (
    props.response !== null &&
    props.response.outcome === "mirror-unavailable"
  ) {
    return (
      <SidebarPanelEmptyState
        icon={Search}
        title="Artifact search isn't ready yet."
        description="This task's artifacts are still syncing to this device."
        action={null}
        testId="epic-artifact-search-mirror-unavailable"
      />
    );
  }
  if (props.results.length === 0) {
    const truncated = props.response?.truncated === true;
    return (
      <SidebarPanelEmptyState
        icon={FileText}
        title="No artifacts match your search."
        description={
          truncated
            ? "More results exist beyond the search limit - refine your query."
            : null
        }
        action={null}
        testId="epic-artifact-search-empty"
      />
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ul
        id={props.listboxId}
        role="listbox"
        aria-label="Artifact search results"
        aria-busy={props.isFetching}
        className="no-scrollbar min-h-0 flex-1 space-y-0.5 overflow-auto px-2 pb-2"
        data-testid="epic-artifact-search-results"
      >
        {props.results.map((hit, index) => (
          <ArtifactSearchResultRow
            key={hit.artifactId}
            epicId={props.epicId}
            optionId={`${props.listboxId}-option-${index}`}
            hit={hit}
            active={index === props.activeIndex}
            stale={props.staleArtifactId === hit.artifactId}
            held={props.held}
            onActivate={props.onActivate}
            onReveal={props.onReveal}
            onHover={() => props.onHoverIndex(index)}
          />
        ))}
      </ul>
      {props.response?.truncated === true ? (
        <p className="shrink-0 px-3 pb-1 pt-1 text-ui-xs text-muted-foreground">
          More matches exist - refine your search to narrow results.
        </p>
      ) : null}
    </div>
  );
}

interface ArtifactSearchResultRowProps {
  readonly epicId: string;
  readonly optionId: string;
  readonly hit: SearchArtifactHit;
  readonly active: boolean;
  readonly stale: boolean;
  readonly held: boolean;
  readonly onActivate: (
    hit: SearchArtifactHit,
    gesture: TileOpenGesture,
  ) => void;
  readonly onHover: () => void;
  readonly onReveal: (artifactId: string) => void;
}

const ArtifactSearchResultRow = memo(function ArtifactSearchResultRow(
  props: ArtifactSearchResultRowProps,
) {
  const { hit, active, stale, onActivate, onHover } = props;
  const fingerSized = useArtifactTreeSurface()?.revealRowControls ?? false;
  const title = displayTitle(hit.title, hit.kind);
  // The RPC breadcrumb includes the artifact's own folder slug last; drop it so
  // only the ancestor trail shows (the title already names the artifact) -
  // unless the path is what matched, in which case the full slug chain IS the
  // evidence for the hit and must stay visible. These are folder slugs relative
  // to the artifact root - never host-absolute paths.
  const ancestors = hit.sources.includes("path")
    ? hit.breadcrumb
    : hit.breadcrumb.slice(0, -1);
  const showStatusDot =
    hit.status !== null && Object.hasOwn(STATUS_DOT_CLASSES, hit.status);

  return (
    <li
      role="presentation"
      className={cn(
        "flex min-w-0",
        fingerSized ? "items-center" : "items-start",
      )}
    >
      <div
        id={props.optionId}
        role="option"
        tabIndex={-1}
        aria-selected={active}
        aria-disabled={stale}
        className={cn(
          "min-w-0 flex-1 cursor-pointer rounded-md px-2 py-1.5 outline-none",
          fingerSized && FINGER_ARTIFACT_RESULT_CLASS,
          active ? "bg-accent" : "hover:bg-accent/50",
          stale && "opacity-60",
        )}
        onMouseEnter={onHover}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onActivate(hit, "single")}
        onKeyDown={(event) => {
          // The combobox input owns navigation; this only matters if a row ever
          // receives direct focus (satisfies the click/key-parity a11y rule).
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onActivate(hit, "explicit");
          }
        }}
        data-testid={`epic-artifact-search-result-${hit.artifactId}`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {showStatusDot && hit.status !== null ? (
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                STATUS_DOT_CLASSES[hit.status],
              )}
              aria-label={STATUS_LABELS[hit.status]}
            />
          ) : null}
          <EpicArtifactIcon
            epicId={props.epicId}
            artifactId={hit.artifactId}
            kind={hit.kind}
            className="size-3.5 shrink-0"
          />
          <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground">
            {title}
          </span>
        </div>
        {ancestors.length > 0 ? (
          <p className="truncate pl-5 text-ui-xs text-muted-foreground/70">
            {ancestors.join(" › ")}
          </p>
        ) : null}
        {stale ? (
          <p className="pl-5 text-ui-xs text-destructive">
            This artifact no longer exists.
          </p>
        ) : (
          <ArtifactSnippetList hit={hit} />
        )}
      </div>
      <ArtifactResultRevealButton
        title={title}
        disabled={props.held}
        onClick={() => props.onReveal(hit.artifactId)}
      />
    </li>
  );
});

function ArtifactSnippetList(props: { readonly hit: SearchArtifactHit }) {
  if (props.hit.snippets.length === 0) return null;
  return (
    <div className="space-y-0.5 pl-5 pt-0.5">
      {props.hit.snippets.map((snippet) => (
        <ArtifactSnippetLine
          key={`${snippet.lineNumber}:${snippet.text}`}
          text={snippet.text}
          ranges={snippet.ranges}
        />
      ))}
    </div>
  );
}

function ArtifactSnippetLine(props: {
  readonly text: string;
  readonly ranges: ReadonlyArray<SnippetByteRange>;
}) {
  const segments = useMemo(
    () => highlightSegmentsFromByteRanges(props.text, props.ranges),
    [props.text, props.ranges],
  );
  return (
    <p className="truncate text-ui-xs text-muted-foreground">
      {segments.map((segment) =>
        segment.highlighted ? (
          <mark
            key={segment.start}
            className="rounded-sm bg-primary/20 text-foreground"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={segment.start}>{segment.text}</span>
        ),
      )}
    </p>
  );
}
