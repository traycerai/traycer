import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEventHandler,
  type ReactNode,
  type Ref,
  type RefCallback,
  type RefObject,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { v4 as uuidv4 } from "uuid";
import { toast } from "sonner";
import { useStore } from "zustand";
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
import { useOrderedSwitcherRecords } from "@/components/epic-canvas/mobile/switcher-record-order";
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
import { OverlayAnchorHoldContext } from "@/components/ui/overlay-anchor-hold";
import {
  useArtifactIndexViewportRow,
  useArtifactIndexViewportRows,
} from "@/components/epic-canvas/use-artifact-index-viewport";
import { Skeleton } from "@/components/ui/skeleton";
import { useEpicStore } from "@/hooks/use-epic-store";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { displayTitle } from "@/lib/display-title";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { LaneWriteBaseline } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { renameBaselineOf } from "@/hooks/epic/use-opened-artifact";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import type {
  ArtifactIndexSession,
  IndexLevelWindow,
} from "@/stores/epics/artifact-index/artifact-index-session";
import {
  TASK_ROOT,
  type ArtifactIndexTreeRow,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import {
  useArtifactIndexTree,
  type ArtifactIndexTree,
} from "@/stores/epics/artifact-index/use-artifact-index-tree";
import {
  ArtifactSearchStatus,
  ArtifactTypePage,
  PagedArtifactReadError,
} from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-type-results";
import { useArtifactPinRequest } from "@/stores/epics/artifact-index/use-artifact-pin-request";
import {
  useArtifactTypeResults,
  type ArtifactTypeHit,
} from "@/components/epic-canvas/sidebar/use-artifact-type-results";
import {
  useArtifactSort,
  useArtifactTypeFilter,
} from "@/stores/epics/left-panel-store";
import {
  epicNodeRefForIndexArtifact,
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
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Search,
  SearchX,
} from "lucide-react";
import { SidebarPanelEmptyState } from "@/components/epic-canvas/sidebar/sidebar-panel-empty-state";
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

interface SwitcherArtifactListProps extends SwitcherListProps {
  /** A long press opens a row's menu, which then draws no "…". */
  readonly pressOpensMenu: boolean;
}

/** The header is shared by the projected and indexed artifact lists. */
export function SwitcherArtifactsList(props: SwitcherListProps) {
  const { epicId, tabId, onClose } = props;
  const session = useArtifactIndexDisplaySession();
  const active = useArtifactIndexSession();
  const projected = useEpicStore(projectionDisplaysArtifactRecords);
  const hasSource = session !== null || projected;
  const hasCurrentSource = projected || active !== null;
  const canMutate = isEditableRole(useEpicPermissionRole());
  // Read once here: a subscription per row adds up in a long list.
  const pressOpensMenu = useCoarsePointer();
  // Query state is the sheet's, not the store's - see the Agents list for why a
  // query must not outlive a sheet that closes on the first tap.
  const [searchQuery, setSearchQuery] = useState("");
  // The same gate the sidebar's affordance uses: emptiness, not size. An epic
  // with no artifacts has nothing to match, so offering to search it is a dead
  // end - and the category's own "No artifacts yet." already says so.
  const searchAvailable = useArtifactSearchAvailable();
  const debouncedQuery = useDebouncedValue(searchQuery, SEARCH_DEBOUNCE_MS);
  const search = useArtifactSearchResults({
    epicId,
    debouncedQuery: hasSource ? debouncedQuery : "",
  });
  let list: ReactNode;
  if (!hasSource) {
    list = <SwitcherArtifactsLoading />;
  } else if (session === null) {
    list = (
      <ProjectedSwitcherArtifacts
        {...props}
        pressOpensMenu={pressOpensMenu}
        search={search}
      />
    );
  } else {
    list = (
      <IndexedSwitcherArtifacts
        {...props}
        pressOpensMenu={pressOpensMenu}
        session={session}
        search={search}
        searchQuery={searchQuery}
        debouncedQuery={debouncedQuery}
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SwitcherListHeader
        search={
          hasSource && searchAvailable ? (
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
          (session !== null || hasCurrentSource) && canMutate ? (
            <SwitcherNewArtifactMenu
              held={!hasCurrentSource}
              epicId={epicId}
              tabId={tabId}
              onClose={onClose}
            />
          ) : null
        }
        viewMenu={
          <SwitcherArtifactsViewMenu
            epicId={epicId}
            searching={search.searchActive}
            indexed={session !== null}
          />
        }
      />
      {list}
    </div>
  );
}

function ProjectedSwitcherArtifacts(
  props: SwitcherArtifactListProps & { readonly search: ArtifactSearchResults },
) {
  const { epicId, search } = props;
  const kinds = useArtifactTypeFilter(epicId);
  const records = useEpicArtifactRecords();
  const artifactRecords = useMemo(() => {
    if (kinds.length === 0) {
      return records.filter((record) => record.type !== "chat");
    }
    const selected = new Set(kinds);
    return records.filter(
      (record) => isEpicArtifactKind(record.type) && selected.has(record.type),
    );
  }, [records, kinds]);
  const artifacts = useOrderedSwitcherRecords(
    artifactRecords,
    useArtifactSort(epicId),
  );
  const hitRecords = useMemo(() => {
    if (!search.searchActive) return [];
    const recordById = new Map(
      artifactRecords.map((record) => [record.id, record]),
    );
    return search.results.flatMap((hit) => {
      const record = recordById.get(hit.artifactId);
      return record === undefined ? [] : [record];
    });
  }, [artifactRecords, search.results, search.searchActive]);

  if (!search.searchActive && kinds.length > 0 && artifacts.length === 0) {
    return <NoArtifactsOfType />;
  }
  return search.searchActive ? (
    <SwitcherArtifactSearchResults
      search={search}
      resultCount={hitRecords.length}
    >
      {hitRecords.map((record) => (
        <SwitcherArtifactSearchRow key={record.id} {...props} record={record} />
      ))}
    </SwitcherArtifactSearchResults>
  ) : (
    <SwitcherArtifactBrowseList {...props} artifacts={artifacts} />
  );
}

interface IndexedSwitcherListProps extends SwitcherArtifactListProps {
  readonly session: ArtifactIndexSession;
}

function IndexedSwitcherArtifacts(
  props: IndexedSwitcherListProps & {
    readonly search: ArtifactSearchResults;
    readonly searchQuery: string;
    readonly debouncedQuery: string;
  },
) {
  const { search, searchQuery, debouncedQuery, session, tabId } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const handle = useOpenEpicHandle();
  const kinds = useArtifactTypeFilter(props.epicId);
  const typeActive = !search.searchActive && kinds.length > 0;
  const page = useArtifactTypeResults({
    epicId: props.epicId,
    enabled: typeActive,
  });
  const openArtifact = useOpenSwitcherIndexArtifact(
    props,
    handle,
    kinds,
    page.results,
  );
  const confirmed = useStore(session.store, (state) => state.indexConfirmed);
  const openDisabled =
    !confirmed || getEpicSessionHandleHostId(handle) === null;
  const toggle = (row: BrowseOpeningRow): void => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (row.expanded) next.delete(row.expansionKey);
      else next.add(row.expansionKey);
      return next;
    });
  };

  const renderHit = (
    hit: Pick<ArtifactTypeHit, "artifactId" | "kind" | "title" | "status">,
    rowBaseline: LaneWriteBaseline | undefined,
  ) => (
    <IndexedSwitcherArtifactRow
      key={hit.artifactId}
      epicId={props.epicId}
      tabId={tabId}
      depth={0}
      record={{
        id: hit.artifactId,
        type: hit.kind,
        name: displayTitle(hit.title, hit.kind),
        status: hit.status,
      }}
      disclosure={null}
      openArtifact={openArtifact}
      openDisabled={openDisabled || searchQuery !== debouncedQuery}
      pressOpensMenu={props.pressOpensMenu}
      rowBaseline={rowBaseline}
    />
  );
  if (typeActive) {
    return (
      <ArtifactTypePage page={page}>
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1 pb-safe-bottom">
          {page.results.map((hit) => renderHit(hit, renameBaselineOf(hit)))}
        </div>
      </ArtifactTypePage>
    );
  }
  if (!search.searchActive) {
    return (
      <IndexedSwitcherBrowse
        {...props}
        expanded={expanded}
        onToggle={toggle}
        openArtifact={openArtifact}
        openDisabled={openDisabled}
        confirmed={confirmed}
      />
    );
  }
  const hits = search.results;
  return (
    <SwitcherArtifactSearchResults search={search} resultCount={hits.length}>
      {hits.map((hit) => renderHit(hit, undefined))}
    </SwitcherArtifactSearchResults>
  );
}

function NoArtifactsOfType() {
  return (
    <SidebarPanelEmptyState
      icon={FileText}
      title="No artifacts match this filter."
      description={null}
      action={null}
      testId={undefined}
    />
  );
}

function useOpenSwitcherIndexArtifact(
  {
    session,
    tabId,
    onClose,
    searchQuery,
  }: IndexedSwitcherListProps & {
    readonly searchQuery: string;
  },
  handle: OpenEpicStoreHandle,
  kinds: readonly ArtifactTypeHit["kind"][],
  typeHits: readonly ArtifactTypeHit[],
) {
  const activate = useSwitcherActivate(tabId, onClose);
  const actionScope = useMemo(
    () => ({ handle, kinds, searchQuery, session, tabId, typeHits }),
    [handle, kinds, searchQuery, session, tabId, typeHits],
  );
  const requestPin = useArtifactPinRequest(session, actionScope);
  const mountedScope = useRef<typeof actionScope | null>(null);
  useLayoutEffect(() => {
    mountedScope.current = actionScope;
    return () => {
      mountedScope.current = null;
    };
  }, [actionScope]);

  return (artifactId: string): void => {
    const hostId = getEpicSessionHandleHostId(handle);
    const confirmation = epicIndexConfirmationOf(session);
    if (
      hostId === null ||
      confirmation === null ||
      mountedScope.current !== actionScope
    )
      return;
    void requestPin(artifactId).then((pin) => {
      if (
        mountedScope.current !== actionScope ||
        getEpicSessionHandleHostId(handle) !== hostId ||
        epicIndexConfirmationOf(session) !== confirmation ||
        pin.state === "cancelled"
      )
        return;
      if (pin.state !== "live") {
        toast("That artifact no longer exists.");
        return;
      }
      activate(() => epicNodeRefForIndexArtifact(pin.row.artifact, hostId));
    });
  };
}

type BrowseOpeningRow = Extract<
  ArtifactIndexTreeRow,
  { kind: "artifact" | "folder" }
>;

interface IndexedSwitcherBrowseProps extends IndexedSwitcherListProps {
  readonly expanded: ReadonlySet<string>;
  readonly onToggle: (row: BrowseOpeningRow) => void;
  readonly openArtifact: (id: string) => void;
  readonly openDisabled: boolean;
}

function IndexedSwitcherBrowse(
  props: IndexedSwitcherBrowseProps & { readonly confirmed: boolean },
) {
  const { session, expanded, epicId, confirmed } = props;
  const sort = useArtifactSort(epicId);
  const writes = useEpicStore((state) => state.indexWrites);
  const tree = useArtifactIndexTree(
    session,
    { sort, expanded, writes },
    TASK_ROOT,
  );

  if (tree.count === 0) {
    return confirmed && tree.rootTotal === 0 ? (
      <SwitcherArtifactsEmpty />
    ) : (
      <PagedArtifactReadError
        session={session}
        fallback={<SwitcherArtifactsLoading />}
      />
    );
  }
  return <IndexedSwitcherWindow {...props} tree={tree} />;
}

function SwitcherArtifactsLoading() {
  return (
    <div
      className="flex min-h-24 flex-1 items-center justify-center"
      role="status"
    >
      <span className="sr-only">Loading artifacts…</span>
      <AgentSpinningDots
        className="size-4"
        testId="switcher-artifact-index-loading"
        variant="dots2"
        tone="muted"
      />
    </div>
  );
}

interface SwitcherIndexViewport extends IndexLevelWindow {
  readonly rowHeight: number;
  readonly stride: number;
}

// The index publishes ranges on demand. Compute the drawn offsets from the
// viewport without constructing measurements for every logical row.
function useSwitcherIndexWindow(
  scroller: RefObject<HTMLDivElement | null>,
  fontProbe: RefObject<HTMLSpanElement | null>,
): SwitcherIndexViewport {
  const [window, setWindow] =
    useState<SwitcherIndexViewport>(INITIAL_INDEX_WINDOW);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const update = (): void => {
      const rootFontSize = readRootFontSizePx();
      const rowHeight = Math.max(
        ARTIFACT_TOUCH_ROW_PX,
        ARTIFACT_ROW_HEIGHT_REM * rootFontSize,
      );
      const stride = rowHeight + ARTIFACT_ROW_GAP_REM * rootFontSize;
      const top = Math.max(0, element.scrollTop);
      const start = Math.max(
        0,
        Math.floor(top / stride) - ARTIFACT_ROW_OVERSCAN,
      );
      const end =
        Math.ceil((top + element.clientHeight) / stride) +
        ARTIFACT_ROW_OVERSCAN;
      setWindow((previous) =>
        previous.start === start &&
        previous.end === end &&
        previous.stride === stride
          ? previous
          : { start, end, rowHeight, stride },
      );
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(element);
    // Changing the UI font size can change the stride without resizing the
    // scrollport. This rem-sized element wakes the observer in that case.
    const probe = fontProbe.current;
    if (probe !== null) resize.observe(probe);
    element.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      element.removeEventListener("scroll", update);
    };
  }, [fontProbe, scroller]);
  return window;
}

function IndexedSwitcherWindow(
  props: IndexedSwitcherBrowseProps & { readonly tree: ArtifactIndexTree },
) {
  const { tree } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const fontProbe = useRef<HTMLSpanElement>(null);
  const window = useSwitcherIndexWindow(scroller, fontProbe);
  const { rowHeight, stride } = window;
  const { offsets, pinMount } = useArtifactIndexViewportRows(tree, window);
  return (
    <SwitcherTreeScroller
      ref={scroller}
      disableScrollAnchoring={props.session.pages !== undefined}
    >
      <PagedArtifactReadError session={props.session} fallback={null} />
      <div
        className="relative w-full"
        style={{
          height: (tree.count - 1) * stride + rowHeight,
        }}
      >
        <span
          ref={fontProbe}
          aria-hidden="true"
          className="pointer-events-none invisible absolute w-px"
          style={{ height: `${ARTIFACT_ROW_HEIGHT_REM}rem` }}
        />
        {offsets.map((index) => {
          const row = tree.rowAt(index);
          if (row === null) return null;
          const level = tree.layout.levels.get(row.level);
          if (level === undefined) return null;
          return (
            <IndexedSwitcherTreeItem
              key={row.key}
              {...props}
              placement={{
                index,
                top: `${index * stride}px`,
                height: rowHeight,
              }}
              row={row}
              setSize={level.level.size}
              pinMount={pinMount}
            />
          );
        })}
      </div>
    </SwitcherTreeScroller>
  );
}

function IndexedSwitcherTreeItem(
  props: IndexedSwitcherBrowseProps & {
    readonly placement: SwitcherRowPlacement;
    readonly row: ArtifactIndexTreeRow;
    readonly setSize: number;
    readonly tree: ArtifactIndexTree;
    readonly pinMount: (rowKey: string) => () => void;
  },
) {
  const { row, setSize, onToggle, tabId, placement } = props;
  const { hold, ref, onFocus, onBlur } = useArtifactIndexViewportRow({
    session: props.session,
    layout: props.tree.layout,
    rowKey: row.key,
    pinMount: props.pinMount,
  });
  const active = useIsActiveEpicArtifact(
    tabId,
    row.kind === "artifact" ? row.row.artifact.id : "",
  );
  if (row.kind === "loading" || row.kind === "pending") {
    return (
      <SwitcherTreeRow
        ref={ref}
        onFocus={onFocus}
        onBlur={onBlur}
        placement={placement}
        depth={row.depth}
        posInSet={row.offset + 1}
        setSize={Math.max(setSize, row.offset + 1)}
        active={false}
        expanded={undefined}
      >
        {row.kind === "pending" ? (
          <div role="status" className="flex min-h-11 items-center gap-2">
            <AgentSpinningDots
              className="shrink-0"
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
            <span className="truncate">{row.name}</span>
          </div>
        ) : (
          <div className="flex min-h-11 items-center" aria-hidden="true">
            <Skeleton className="h-4 w-24" />
          </div>
        )}
      </SwitcherTreeRow>
    );
  }
  const hasChildren = row.row.childCount > 0 || row.expanded;
  const name =
    row.kind === "folder"
      ? row.row.name
      : displayTitle(row.row.artifact.title, row.row.artifact.kind);
  return (
    <OverlayAnchorHoldContext.Provider value={hold}>
      <SwitcherTreeRow
        ref={ref}
        onFocus={onFocus}
        onBlur={onBlur}
        placement={placement}
        depth={row.depth}
        posInSet={row.offset + 1}
        setSize={setSize}
        active={active}
        expanded={hasChildren ? row.expanded : undefined}
      >
        {row.kind === "folder" ? (
          <div style={{ paddingLeft: `${row.depth * INDENT_PX}px` }}>
            <SwitcherDisclosureButton row={row} name={name} onToggle={onToggle}>
              <Folder aria-hidden="true" />
              <span className="truncate">{name}</span>
            </SwitcherDisclosureButton>
          </div>
        ) : (
          <SwitcherArtifactRow
            {...props}
            record={{
              id: row.row.artifact.id,
              type: row.row.artifact.kind,
              name,
              status:
                "status" in row.row.artifact ? row.row.artifact.status : null,
            }}
            depth={row.depth}
            active={active}
            disclosure={
              <div className="flex w-11 shrink-0 justify-center">
                {hasChildren ? (
                  <SwitcherDisclosureButton
                    row={row}
                    name={name}
                    onToggle={onToggle}
                  >
                    {null}
                  </SwitcherDisclosureButton>
                ) : null}
              </div>
            }
            onSelect={() => props.openArtifact(row.row.artifact.id)}
            rowBaseline={renameBaselineOf(row.row.artifact)}
          />
        )}
      </SwitcherTreeRow>
    </OverlayAnchorHoldContext.Provider>
  );
}

function SwitcherDisclosureButton({
  row,
  name,
  onToggle,
  children,
}: {
  readonly row: BrowseOpeningRow;
  readonly name: string;
  readonly onToggle: (row: BrowseOpeningRow) => void;
  readonly children: ReactNode;
}) {
  const Chevron = row.expanded ? ChevronDown : ChevronRight;
  return (
    <Button
      type="button"
      variant="ghost"
      size={row.kind === "folder" ? "default-touch" : "icon-sm-touch"}
      aria-label={row.expanded ? `Collapse ${name}` : `Expand ${name}`}
      aria-expanded={row.expanded}
      disabled={!row.expanded && !row.current}
      className={
        row.kind === "folder"
          ? "min-h-11 w-full justify-start font-normal"
          : undefined
      }
      onClick={() => onToggle(row)}
    >
      <Chevron aria-hidden="true" />
      {children}
    </Button>
  );
}

function IndexedSwitcherArtifactRow(
  props: Omit<SwitcherArtifactRowProps, "active" | "onSelect"> & {
    readonly openArtifact: (id: string) => void;
  },
) {
  const active = useIsActiveEpicArtifact(props.tabId, props.record.id);
  return (
    <SwitcherArtifactRow
      {...props}
      active={active}
      onSelect={() => props.openArtifact(props.record.id)}
    />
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
const ARTIFACT_TOUCH_ROW_PX = 44;
const INITIAL_INDEX_WINDOW: SwitcherIndexViewport = {
  start: 0,
  end: ARTIFACT_ROW_OVERSCAN,
  rowHeight: ARTIFACT_TOUCH_ROW_PX,
  stride:
    ARTIFACT_TOUCH_ROW_PX + ARTIFACT_ROW_GAP_REM * FALLBACK_ROOT_FONT_SIZE_PX,
};

/**
 * The category lists artifacts in the task's sort order and groups each child
 * under its parent. Search displays the host's ranked results.
 *
 * Only the rows in and around the viewport are mounted. A big task has
 * hundreds of artifacts and each row is a button, an icon and an actions
 * button, so drawing every row cost seconds of layout on an iPad before the
 * category showed; the window keeps that proportional to the screen.
 */
function SwitcherArtifactBrowseList(
  props: SwitcherArtifactListProps & {
    readonly artifacts: ReadonlyArray<EpicTreeRecord>;
  },
) {
  const { artifacts } = props;
  const rows = useMemo(
    () => flattenSwitcherArtifactTree(buildSwitcherArtifactTree(artifacts)),
    [artifacts],
  );
  if (rows.length === 0) return <SwitcherArtifactsEmpty />;
  return (
    <SwitcherArtifactWindow
      count={rows.length}
      renderRow={(placement, measure) => (
        <SwitcherArtifactTreeItem
          key={rows[placement.index].record.id}
          {...props}
          ref={measure}
          placement={placement}
          row={rows[placement.index]}
        />
      )}
    />
  );
}

function SwitcherArtifactsEmpty() {
  return (
    <SidebarPanelEmptyState
      icon={FileText}
      title="No artifacts yet."
      description={null}
      action={null}
      testId="epic-artifact-sidebar-empty"
    />
  );
}

interface SwitcherRowPlacement {
  readonly index: number;
  readonly top: string;
  readonly height?: number;
}

function SwitcherArtifactWindow({
  count,
  renderRow,
}: {
  readonly count: number;
  readonly renderRow: (
    placement: SwitcherRowPlacement,
    measure: RefCallback<HTMLDivElement>,
  ) => ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  // Read once per mount: the chooser is remounted when the person reopens
  // it, and a font size changed while it is open is caught by the per-row
  // measurement below.
  const [rootFontSizePx] = useState(readRootFontSizePx);
  // Measurements are read on each render, never passed through memoized
  // children.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: () => ARTIFACT_ROW_HEIGHT_REM * rootFontSizePx,
    gap: ARTIFACT_ROW_GAP_REM * rootFontSizePx,
    overscan: ARTIFACT_ROW_OVERSCAN,
  });
  const items = virtualizer.getVirtualItems();
  return (
    <SwitcherTreeScroller ref={scroller}>
      <div
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {items.map((item) =>
          renderRow(
            { index: item.index, top: `${item.start}px` },
            virtualizer.measureElement,
          ),
        )}
      </div>
    </SwitcherTreeScroller>
  );
}

function SwitcherTreeScroller({
  ref,
  children,
  disableScrollAnchoring,
}: {
  readonly ref: Ref<HTMLDivElement>;
  readonly children: ReactNode;
  readonly disableScrollAnchoring?: boolean;
}) {
  return (
    <div
      ref={ref}
      role="tree"
      aria-label="Task artifacts tree"
      className={cn(
        "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain will-change-transform p-1 pb-safe-bottom",
        disableScrollAnchoring && "[overflow-anchor:none]",
      )}
    >
      {children}
    </div>
  );
}

function SwitcherArtifactTreeItem(
  props: SwitcherArtifactListProps & {
    readonly row: SwitcherArtifactTreeRow;
    readonly placement: SwitcherRowPlacement;
    readonly ref: RefCallback<HTMLDivElement>;
  },
) {
  const { row, placement, tabId, ref, epicId, pressOpensMenu, onClose } = props;
  const active = useIsActiveEpicArtifact(tabId, row.record.id);
  return (
    <SwitcherTreeRow
      ref={ref}
      placement={placement}
      depth={row.depth}
      posInSet={row.posInSet}
      setSize={row.setSize}
      active={active}
      expanded={row.branch ? true : undefined}
    >
      <ProjectedSwitcherArtifactRow
        epicId={epicId}
        tabId={tabId}
        pressOpensMenu={pressOpensMenu}
        onClose={onClose}
        record={row.record}
        depth={row.depth}
        active={active}
      />
    </SwitcherTreeRow>
  );
}

function SwitcherTreeRow({
  ref,
  onFocus,
  onBlur,
  placement,
  depth,
  posInSet,
  setSize,
  active,
  expanded,
  children,
}: {
  readonly ref: Ref<HTMLDivElement>;
  readonly onFocus?: FocusEventHandler<HTMLDivElement>;
  readonly onBlur?: FocusEventHandler<HTMLDivElement>;
  readonly placement: SwitcherRowPlacement;
  readonly depth: number;
  readonly posInSet: number;
  readonly setSize: number;
  readonly active: boolean;
  readonly expanded: boolean | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      ref={ref}
      onFocus={onFocus}
      onBlur={onBlur}
      data-index={placement.index}
      role="treeitem"
      aria-level={depth + 1}
      aria-posinset={posInSet}
      aria-setsize={setSize}
      aria-selected={active}
      aria-expanded={expanded}
      className={cn(
        "absolute top-0 left-0 w-full",
        placement.height === undefined ? null : "flex items-center *:w-full",
      )}
      style={{
        height: placement.height,
        transform: `translateY(${placement.top})`,
      }}
    >
      {children}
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
  readonly resultCount: number;
  readonly children: ReactNode;
}) {
  const { search, resultCount } = props;
  const status = deriveArtifactSearchStatusMessage({
    searchActive: search.searchActive,
    computerNeeded: search.computerNeeded,
    isUnsupported: search.isUnsupported,
    isError: search.isError,
    response: search.response,
    resultCount,
    staleActive: false,
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ArtifactSearchStatus scopeNotice={search.scopeNotice} message={status} />
      <SwitcherArtifactSearchBody {...props} />
    </div>
  );
}

function SwitcherArtifactSearchBody({
  search,
  resultCount,
  children,
}: {
  readonly search: ArtifactSearchResults;
  readonly resultCount: number;
  readonly children: ReactNode;
}) {
  if (search.computerNeeded) {
    return (
      <ComputerNeededState testId="switcher-artifacts-search-computer-needed" />
    );
  }
  if (search.isUnsupported) {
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
      <SidebarPanelEmptyState
        icon={Search}
        title="Artifact search isn't ready yet."
        description="This task's artifacts are still syncing to this device."
        action={null}
        testId="epic-artifact-search-mirror-unavailable"
      />
    );
  }
  if (resultCount === 0) {
    return (
      <SidebarPanelEmptyState
        icon={FileText}
        title="No artifacts match your search."
        description={
          search.response.truncated
            ? "More results exist beyond the search limit - refine your query."
            : null
        }
        action={null}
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
      {children}
    </div>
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
type SwitcherArtifactLabel = Pick<
  EpicTreeRecord,
  "id" | "type" | "name" | "status"
>;

function ProjectedSwitcherArtifactRow(
  props: SwitcherArtifactListProps & {
    readonly record: EpicTreeRecord;
    readonly depth: number;
    readonly active: boolean;
  },
) {
  const { record, tabId, onClose } = props;
  const activate = useSwitcherActivate(tabId, onClose);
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
    <SwitcherArtifactRow
      {...props}
      disclosure={null}
      onSelect={onSelect}
      openDisabled={false}
    />
  );
}

interface SwitcherArtifactRowProps {
  readonly record: SwitcherArtifactLabel;
  readonly depth: number;
  readonly active: boolean;
  readonly epicId: string;
  readonly tabId: string;
  readonly disclosure: ReactNode;
  readonly onSelect: () => void;
  readonly openDisabled: boolean;
  readonly pressOpensMenu: boolean;
  readonly rowBaseline?: LaneWriteBaseline;
}

function SwitcherArtifactRow(props: SwitcherArtifactRowProps) {
  const {
    record,
    depth,
    active,
    epicId,
    tabId,
    disclosure,
    onSelect,
    pressOpensMenu,
  } = props;
  const menuRef = useRef<SwitcherRowMenuHandle | null>(null);
  return (
    // `min-w-0` for the same reason the row's own levels carry it: this wrapper
    // is one more level between the scroll container and the truncating label,
    // and one level that may not shrink below its content re-inflates the row.
    <div
      className="flex min-w-0 items-center"
      data-depth={depth}
      data-testid={`switcher-artifact-node-${record.id}`}
      style={{ paddingLeft: `${depth * INDENT_PX}px` }}
    >
      {disclosure}
      <div className="min-w-0 flex-1">
        <SwitcherRowMenuPress menuRef={pressOpensMenu ? menuRef : null}>
          <SwitcherListRow
            disabled={props.openDisabled}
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
                artifactType={record.type}
                rowBaseline={props.rowBaseline}
                pressHandle={pressOpensMenu ? menuRef : null}
              />
            }
          />
        </SwitcherRowMenuPress>
      </div>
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
  return (
    <ProjectedSwitcherArtifactRow {...props} depth={0} active={isActive} />
  );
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
