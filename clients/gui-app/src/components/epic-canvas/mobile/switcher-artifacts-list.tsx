import { useCallback, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { v4 as uuidv4 } from "uuid";
import {
  SwitcherListHeader,
  SwitcherListRow,
} from "@/components/epic-canvas/mobile/switcher-list-row";
import { SwitcherRowActions } from "@/components/epic-canvas/mobile/switcher-row-actions";
import {
  SwitcherRowMenuPress,
  type SwitcherRowMenuHandle,
} from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import { SwitcherNewArtifactMenu } from "@/components/epic-canvas/mobile/switcher-create-actions";
import { useSwitcherActivate } from "@/components/epic-canvas/mobile/use-switcher-activate";
import { useNarrowedSwitcherRecords } from "@/components/epic-canvas/mobile/switcher-record-order";
import {
  buildSwitcherArtifactTree,
  flattenSwitcherArtifactTree,
  type SwitcherArtifactTreeRow,
} from "@/components/epic-canvas/mobile/switcher-artifact-tree";
import { SwitcherArtifactsViewMenu } from "@/components/epic-canvas/mobile/switcher-view-menu";
import { SwitcherSearchField } from "@/components/epic-canvas/mobile/switcher-search-field";
import { useArtifactSearchAvailable } from "@/components/epic-canvas/sidebar/artifact-search-availability";
import {
  deriveArtifactSearchStatusMessage,
  useArtifactSearchResults,
  type ArtifactSearchResults,
} from "@/components/epic-canvas/sidebar/use-artifact-search-results";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useArtifactFilterMatchIds } from "@/components/epic-canvas/sidebar/epic-sidebar-panel-filters";
import {
  useArtifactSort,
  useEpicLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  useEpicArtifactRecords,
  useEpicPermissionRole,
  type EpicTreeRecord,
} from "@/lib/epic-selectors";
import { isEditableRole } from "@/lib/epic-permissions";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import {
  EpicArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { FileText, Search, SearchX } from "lucide-react";
import { EmptyState, NoMatchState } from "@/components/ui/empty-state";
import {
  INDENT_PX,
  STATUS_DOT_CLASSES,
  computeArtifactNodeStatusDot,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { useIsActiveEpicArtifact } from "@/stores/epics/canvas/canvas-selectors";
import {
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
} from "@/stores/epics/canvas/types";
import { cn } from "@/lib/utils";
import { ComputerNeededState } from "@/components/host/computer-needed-state";

/**
 * Matches the sidebar's own search debounce: long enough that a typed word is
 * one request rather than five, short enough that the list does not feel stuck.
 */
const SEARCH_DEBOUNCE_MS = 200;

interface SwitcherListProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly onClose: () => void;
}

/**
 * Artifacts category: spec / ticket / story / review over the shared
 * `useEpicArtifactRecords()` projection (everything that is not a chat).
 * Reuses the desktop status-dot helpers, the desktop indent
 * step and the desktop tree's roles, so a nested artifact reads as nested here
 * exactly as it does in the sidebar and in the Agents category beside it -
 * which mounts the desktop chat tree outright.
 *
 * What this surface does NOT take from the sidebar is collapsing. Every node is
 * always drawn, so there is no chevron column - which is also why the sidebar's
 * indent-guide rails are absent: `TreeGroupGuide` is positioned against the
 * parent's chevron, and a rail here would descend from nothing.
 */
export function SwitcherArtifactsList(props: SwitcherListProps) {
  const { epicId, tabId, onClose } = props;
  const records = useEpicArtifactRecords();
  const filtered = useMemo(
    () => records.filter((record) => record.type !== "chat"),
    [records],
  );
  const artifacts = useNarrowedSwitcherRecords(
    filtered,
    useArtifactFilterMatchIds(epicId),
    useArtifactSort(epicId),
  );
  const canMutate = isEditableRole(useEpicPermissionRole());
  // Read once here: a subscription per row adds up in a long list.
  const pressOpensMenu = useCoarsePointer();
  // Query state is the sheet's, not the store's - see the Agents list for why a
  // query must not outlive a sheet that closes on the first tap.
  const [searchQuery, setSearchQuery] = useState("");
  // The same gate the sidebar's affordance uses: emptiness, not size. An epic
  // with no artifacts has nothing to match, so offering to search it is a dead
  // end - and the category's own "No artifacts yet" already says so.
  const searchAvailable = useArtifactSearchAvailable();
  const debouncedQuery = useDebouncedValue(searchQuery, SEARCH_DEBOUNCE_MS);
  const search = useArtifactSearchResults({ epicId, debouncedQuery });
  // Hits are the host's, ordered by its ranking; the rows are this list's own.
  // A hit the projection cannot resolve is stale in the on-disk mirror, and the
  // switcher has no row to offer for it - unlike the sidebar, which lists it and
  // reports the staleness when tapped. Dropping it keeps every row openable.
  const recordById = useMemo(
    () => new Map(records.map((record) => [record.id, record])),
    [records],
  );
  const hitRecords = useMemo(
    () =>
      search.results.flatMap((hit) => {
        const record = recordById.get(hit.artifactId);
        return record === undefined ? [] : [record];
      }),
    [search.results, recordById],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SwitcherListHeader
        // Gated exactly as the sidebar's affordance is: withheld only on an epic
        // with nothing to match, never rendered as a dead control.
        search={
          searchAvailable ? (
            <SwitcherSearchField
              value={searchQuery}
              onValueChange={setSearchQuery}
              placeholder="Search artifacts…"
              label="Search artifacts"
              clearLabel="Clear artifact search"
              testIdPrefix="switcher-artifacts-search"
            />
          ) : null
        }
        action={
          canMutate ? (
            <SwitcherNewArtifactMenu
              epicId={epicId}
              tabId={tabId}
              onClose={onClose}
            />
          ) : null
        }
        viewMenu={<SwitcherArtifactsViewMenu epicId={epicId} />}
      />
      {search.searchActive ? (
        <SwitcherArtifactSearchResults
          search={search}
          query={debouncedQuery}
          onClearSearch={() => setSearchQuery("")}
          hitRecords={hitRecords}
          epicId={epicId}
          tabId={tabId}
          pressOpensMenu={pressOpensMenu}
          onClose={onClose}
        />
      ) : (
        <SwitcherArtifactBrowseList
          artifacts={artifacts}
          hasAnyArtifacts={filtered.length > 0}
          epicId={epicId}
          tabId={tabId}
          pressOpensMenu={pressOpensMenu}
          onClose={onClose}
        />
      )}
    </div>
  );
}

/**
 * A row is the shared `SwitcherListRow`'s `min-h-11` (2.75rem) and nothing
 * taller: its label truncates to one line. The estimate seeds a row's place
 * before it is drawn; each drawn row is then measured, because the root font
 * size is the person's UI font size setting and a row grows with it.
 */
const ARTIFACT_ROW_HEIGHT_REM = 2.75;
/** The `space-y-0.5` (0.125rem) the rows had as a plain list. */
const ARTIFACT_ROW_GAP_REM = 0.125;
const FALLBACK_ROOT_FONT_SIZE_PX = 16;

function readRootFontSizePx(): number {
  const size = Number.parseFloat(
    window.getComputedStyle(document.documentElement).fontSize,
  );
  return Number.isFinite(size) && size > 0 ? size : FALLBACK_ROOT_FONT_SIZE_PX;
}
/**
 * Rows drawn beyond the viewport at either end, so a flick has rows ready
 * before the scroller shows the gap. A big task has a thousand rows; drawing
 * them all is what made the category take seconds to open.
 */
const ARTIFACT_ROW_OVERSCAN = 12;

/**
 * The category's ordinary list: every artifact surviving the facet filters, in
 * the epic's sort order, each child grouped under whichever of its ancestors
 * survived with it. Search replaces this wholesale rather than narrowing it,
 * because the host ranks its own hits and that ranking is the answer.
 *
 * Only the rows in and around the viewport are mounted. A big task has
 * hundreds of artifacts and each row is a button, an icon and an actions
 * button, so drawing every row cost seconds of layout on an iPad before the
 * category showed; the window keeps that proportional to the screen.
 */
function SwitcherArtifactBrowseList(props: {
  readonly artifacts: ReadonlyArray<EpicTreeRecord>;
  readonly hasAnyArtifacts: boolean;
  readonly epicId: string;
  readonly tabId: string;
  readonly pressOpensMenu: boolean;
  readonly onClose: () => void;
}) {
  const { artifacts } = props;
  const rows = useMemo(
    () => flattenSwitcherArtifactTree(buildSwitcherArtifactTree(artifacts)),
    [artifacts],
  );
  if (rows.length === 0) {
    return (
      <SwitcherArtifactsEmpty
        hasAnyArtifacts={props.hasAnyArtifacts}
        epicId={props.epicId}
      />
    );
  }
  return <SwitcherArtifactWindow {...props} rows={rows} />;
}

function SwitcherArtifactWindow(props: {
  readonly rows: ReadonlyArray<SwitcherArtifactTreeRow>;
  readonly epicId: string;
  readonly tabId: string;
  readonly pressOpensMenu: boolean;
  readonly onClose: () => void;
}) {
  const { rows, epicId, tabId, pressOpensMenu, onClose } = props;
  const scroller = useRef<HTMLDivElement>(null);
  // Read once per mount: the chooser is remounted when the person reopens
  // it, and a font size changed while it is open is caught by the per-row
  // measurement below.
  const [rootFontSizePx] = useState(readRootFontSizePx);
  // Measurements are read on each render, never passed through memoized
  // children - the same arrangement as the canvas layers tree.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ARTIFACT_ROW_HEIGHT_REM * rootFontSizePx,
    gap: ARTIFACT_ROW_GAP_REM * rootFontSizePx,
    overscan: ARTIFACT_ROW_OVERSCAN,
  });
  return (
    // The desktop artifact tree's roles, for the same reason it carries them:
    // indentation is a sighted reader's only cue, and a screen reader that is
    // handed a flat run of buttons is told nothing at all about what contains
    // what. Windowed rows are DOM siblings, so each says its own level and
    // position (`aria-level`, `aria-posinset`, `aria-setsize`) instead of the
    // sidebar's `role="group"` containment.
    <div
      ref={scroller}
      role="tree"
      aria-label="Task artifacts tree"
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain will-change-transform p-1 pb-safe-bottom"
    >
      <div
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((item) => (
          <SwitcherArtifactTreeItem
            key={rows[item.index].record.id}
            row={rows[item.index]}
            index={item.index}
            measure={virtualizer.measureElement}
            top={item.start}
            epicId={epicId}
            tabId={tabId}
            pressOpensMenu={pressOpensMenu}
            onClose={onClose}
          />
        ))}
      </div>
    </div>
  );
}

function SwitcherArtifactTreeItem(props: {
  readonly row: SwitcherArtifactTreeRow;
  readonly index: number;
  readonly measure: (element: HTMLDivElement | null) => void;
  readonly top: number;
  readonly epicId: string;
  readonly tabId: string;
  readonly pressOpensMenu: boolean;
  readonly onClose: () => void;
}) {
  const { row, index, measure, top, epicId, tabId, pressOpensMenu, onClose } =
    props;
  const isActive = useIsActiveEpicArtifact(tabId, row.record.id);
  return (
    // A tree that never collapses still owes its branches an expansion state:
    // with none, a parent is announced as a leaf and the rows under it read
    // as unrelated. Leaves omit the attribute entirely - that omission is what
    // marks them as leaves, so it must not be `false`.
    // `data-index` is how the measured element is matched back to its row.
    <div
      ref={measure}
      data-index={index}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-posinset={row.posInSet}
      aria-setsize={row.setSize}
      aria-selected={isActive}
      aria-expanded={row.branch ? true : undefined}
      className="absolute top-0 left-0 w-full"
      style={{ transform: `translateY(${top}px)` }}
    >
      <SwitcherArtifactRow
        record={row.record}
        depth={row.depth}
        active={isActive}
        epicId={epicId}
        tabId={tabId}
        pressOpensMenu={pressOpensMenu}
        onClose={onClose}
      />
    </div>
  );
}

/**
 * The host's ranked hits, as switcher rows.
 *
 * The phone needs none of the sidebar's tree-hiding machinery: this list IS the
 * results surface, so a search simply renders different rows into it. What it
 * does owe the user is the sidebar's honesty about WHY there are no rows - a
 * search that needs a computer, an old host that cannot answer, a mirror that
 * is not built yet, and a failure are four different situations and only one
 * of them means "no matches".
 */
function SwitcherArtifactSearchResults(props: {
  readonly search: ArtifactSearchResults;
  readonly query: string;
  readonly onClearSearch: () => void;
  readonly hitRecords: ReadonlyArray<EpicTreeRecord>;
  readonly epicId: string;
  readonly tabId: string;
  readonly pressOpensMenu: boolean;
  readonly onClose: () => void;
}) {
  const { search, hitRecords } = props;
  const status = deriveArtifactSearchStatusMessage({
    searchActive: search.searchActive,
    computerNeeded: search.computerNeeded,
    isUnsupported: search.isUnsupported,
    isError: search.isError,
    response: search.response,
    resultCount: hitRecords.length,
    staleActive: false,
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
      <SwitcherArtifactSearchBody {...props} />
    </div>
  );
}

function SwitcherArtifactSearchBody(props: {
  readonly search: ArtifactSearchResults;
  readonly query: string;
  readonly onClearSearch: () => void;
  readonly hitRecords: ReadonlyArray<EpicTreeRecord>;
  readonly epicId: string;
  readonly tabId: string;
  readonly pressOpensMenu: boolean;
  readonly onClose: () => void;
}) {
  const { search, hitRecords, epicId, tabId, pressOpensMenu, onClose } = props;
  if (search.computerNeeded) {
    return (
      <ComputerNeededState testId="switcher-artifacts-search-computer-needed" />
    );
  }
  if (search.isUnsupported) {
    return (
      <EmptyState
        icon={SearchX}
        title="Search isn't available on this host."
        description="Update this device's Traycer host to search artifacts."
        action={null}
        testId="epic-artifact-search-unsupported"
      />
    );
  }
  if (search.isError) {
    return (
      <div
        className="flex flex-col items-center gap-2 px-6 py-8 text-center"
        data-testid="switcher-artifacts-search-error"
      >
        <p className="text-ui-sm text-muted-foreground">
          Artifact search failed.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={search.refetch}
          data-testid="switcher-artifacts-search-retry"
        >
          Retry
        </Button>
      </div>
    );
  }
  // No response yet is the FIRST load for this query, not a quiet failure. The
  // status line above already announces it, so the spinner is decorative.
  if (search.response === null) {
    return (
      <div
        aria-hidden
        className="flex min-h-24 flex-1 items-center justify-center py-8"
      >
        <AgentSpinningDots
          className="size-4"
          testId="switcher-artifacts-search-loading"
          variant="dots2"
          tone="muted"
        />
      </div>
    );
  }
  if (search.response.outcome === "mirror-unavailable") {
    return (
      <EmptyState
        icon={Search}
        title="Artifact search isn't ready yet."
        description="This task's artifacts are still syncing to this device."
        action={null}
        testId="epic-artifact-search-mirror-unavailable"
      />
    );
  }
  if (hitRecords.length === 0) {
    return (
      <NoMatchState
        things="artifacts"
        query={props.query}
        note={
          search.response.truncated
            ? "More results may exist. Try a longer search."
            : null
        }
        onClear={props.onClearSearch}
        size="panel"
        testId="epic-artifact-search-empty"
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain will-change-transform p-1 pb-safe-bottom">
      {/* Hits stay flat at depth 0, and carry no tree roles. They are a
          ranking, not a tree: indenting one under another would claim a
          containment the host's ordering never asserted, and the parent it
          looked nested under may not even be a hit. */}
      {hitRecords.map((record) => (
        <SwitcherArtifactSearchRow
          key={record.id}
          record={record}
          epicId={epicId}
          tabId={tabId}
          pressOpensMenu={pressOpensMenu}
          onClose={onClose}
        />
      ))}
    </div>
  );
}

/**
 * Desktop's own artifact empty states, mounted rather than restated - same
 * component, icons, wording and test ids as the sidebar's artifact panel.
 */
function SwitcherArtifactsEmpty(props: {
  readonly hasAnyArtifacts: boolean;
  readonly epicId: string;
}) {
  const clearArtifactFilter = useEpicLeftPanelStore(
    (state) => state.clearArtifactFilter,
  );
  if (!props.hasAnyArtifacts) {
    return (
      <EmptyState
        icon={FileText}
        title="No artifacts yet"
        description={null}
        action={null}
        testId="epic-artifact-sidebar-empty"
      />
    );
  }
  return (
    <NoMatchState
      things="artifacts"
      query={null}
      note={null}
      onClear={() => clearArtifactFilter(props.epicId)}
      size="panel"
      testId="epic-artifact-sidebar-filter-empty"
    />
  );
}

/**
 * One artifact row, indented by its depth in the list's own tree.
 *
 * The indent is the sidebar's `INDENT_PX` step rather than a mobile-only scale,
 * so a tree the user reads on the phone steps at the same rate as the one they
 * read on the desktop. It is padding on a wrapper, not on the row, which keeps
 * the row itself the shared `SwitcherListRow` every other category renders -
 * indentation narrows the row, and cannot shorten it below its 44px minimum.
 *
 * On a touch device a long press on the row opens its menu and no "…" is drawn;
 * with a mouse the "…" is the menu's button.
 */
function SwitcherArtifactRow(props: {
  readonly record: EpicTreeRecord;
  readonly depth: number;
  readonly active: boolean;
  readonly epicId: string;
  readonly tabId: string;
  readonly pressOpensMenu: boolean;
  readonly onClose: () => void;
}) {
  const { record, depth, active, epicId, tabId, pressOpensMenu, onClose } =
    props;
  const activate = useSwitcherActivate(tabId, onClose);
  const menuRef = useRef<SwitcherRowMenuHandle | null>(null);

  const onSelect = useCallback(() => {
    const type = record.type;
    if (!isOpenableEpicNodeKind(type)) return;
    activate(() =>
      makeOpenableNodeRef({
        id: record.id,
        instanceId: uuidv4(),
        type,
        name: record.name,
        hostId: record.hostId,
      }),
    );
  }, [activate, record]);

  return (
    // `min-w-0` for the same reason the row's own levels carry it: this wrapper
    // is one more level between the scroll container and the truncating label,
    // and one level that may not shrink below its content re-inflates the row.
    <div
      className="min-w-0"
      data-depth={depth}
      data-testid={`switcher-artifact-node-${record.id}`}
      style={{ paddingLeft: `${depth * INDENT_PX}px` }}
    >
      <SwitcherRowMenuPress menuRef={pressOpensMenu ? menuRef : null}>
        <SwitcherListRow
          disabled={false}
          icon={
            <SwitcherArtifactIcon
              epicId={epicId}
              id={record.id}
              type={record.type}
              status={record.status}
            />
          }
          label={record.name}
          secondaryLabel={null}
          badge={null}
          active={active}
          onSelect={onSelect}
          selectTestId={`switcher-artifact-row-${record.id}`}
          actions={
            <SwitcherRowActions
              epicId={epicId}
              tabId={tabId}
              kind="artifact"
              nodeId={record.id}
              name={record.name}
              pressHandle={pressOpensMenu ? menuRef : null}
            />
          }
        />
      </SwitcherRowMenuPress>
    </div>
  );
}

/**
 * A ranked hit. Same row, no tree membership: it reads its own active state
 * because there is no enclosing `treeitem` to have read it already.
 */
function SwitcherArtifactSearchRow(props: {
  readonly record: EpicTreeRecord;
  readonly epicId: string;
  readonly tabId: string;
  readonly pressOpensMenu: boolean;
  readonly onClose: () => void;
}) {
  const isActive = useIsActiveEpicArtifact(props.tabId, props.record.id);
  return <SwitcherArtifactRow {...props} depth={0} active={isActive} />;
}

function SwitcherArtifactIcon(props: {
  readonly epicId: string;
  readonly id: string;
  readonly type: EpicTreeRecord["type"];
  readonly status: number | null;
}) {
  const { type, status } = props;
  const showDot = computeArtifactNodeStatusDot(type, status);
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      {isEpicArtifactKind(type) ? (
        <EpicArtifactIcon
          epicId={props.epicId}
          artifactId={props.id}
          kind={type}
          className="size-4"
        />
      ) : (
        <StaticEpicNodeIcon type={type} className="size-4" />
      )}
      {showDot && status !== null ? (
        <span
          aria-hidden
          className={cn(
            "absolute -right-1 -bottom-1 size-1.5 rounded-full ring-1 ring-popover",
            STATUS_DOT_CLASSES[status],
          )}
        />
      ) : null}
    </span>
  );
}
