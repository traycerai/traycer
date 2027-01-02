import { artifactIndexPinConfirmsAbsence } from "@/stores/epics/artifact-index/artifact-index-record-evidence";
import { useCallback, useMemo, useRef, useState, type MouseEvent } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { useStore } from "zustand";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { EpicIndexSort } from "@traycer/protocol/host/epic/index-subscribe";
import {
  computeArtifactNodeStatusDot,
  STATUS_DOT_CLASSES,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { useArtifactDragSource } from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import {
  useArtifactIndexViewportRow,
  useArtifactIndexViewportRows,
} from "@/components/epic-canvas/use-artifact-index-viewport";
import { useScrollAreaWindow } from "@/components/epic-canvas/use-scroll-area-window";
import {
  OverlayAnchorHoldContext,
  useOverlayAnchorHold,
} from "@/components/ui/overlay-anchor-hold";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Skeleton } from "@/components/ui/skeleton";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useEpicStore } from "@/hooks/use-epic-store";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { EpicArtifactIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import { useChildIdsOf, useTreeNodeById } from "@/lib/epic-selectors";
import { formatCount } from "@/lib/format-count";
import { cn } from "@/lib/utils";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { appLogger } from "@/lib/logger";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
} from "@/stores/epics/artifact-index/artifact-index-store";
import type {
  ArtifactIndexTreeRow,
  ArtifactIndexTreeStart,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import { indexArtifactStatus } from "@/stores/epics/artifact-index/pinned-artifact";
import {
  useArtifactIndexTree,
  type ArtifactIndexTree,
} from "@/stores/epics/artifact-index/use-artifact-index-tree";
import {
  readArtifactPin,
  useArtifactPinOn,
} from "@/stores/epics/artifact-index/use-artifact-pin";

interface ArtifactChildIndexProps {
  readonly epicId: string;
  readonly parentId: string;
  readonly viewTabId: string;
  readonly hostId: string;
}

/** What a child row shows of the artifact it opens. */
interface ChildArtifact {
  readonly id: string;
  readonly kind: EpicArtifactKind;
  readonly title: string;
  readonly status: number | null;
}

type ChildFolderTreeRow = Extract<ArtifactIndexTreeRow, { kind: "folder" }>;

/** The projection's order, and the sidebar's default. */
const UPDATED_DESC: EpicIndexSort = { field: "updated", direction: "desc" };
/** A row's height: {@link ChildArtifactLink}'s `py-1.5` around `text-sm`. */
const ROW_REM = 2;
const BODY_SCROLL_SELECTOR = "[data-artifact-body-scroll]";

/**
 * Presentation-only index of an artifact's immediate children, rendered below
 * its body. The list is derived live from the task's tree - it is never
 * written into the artifact's markdown - so it stays correct as children are
 * added, renamed, reordered, or removed. An empty-bodied container (e.g. a
 * grouping `spec` materialized from an index.md-less folder) therefore reads as
 * "the children are the page". Renders nothing when the artifact has no
 * children. Each row mirrors the sidebar's node identity (canonical kind icon +
 * color, status dot for status-bearing kinds) and is navigation-only: clicking
 * opens the child as a preview tile in the same tab. While the index is
 * withheld the rows last read stay, and open and drag nothing; the list asks
 * for no others, so only a folder with rows already read expands.
 */
export function ArtifactChildIndex(props: ArtifactChildIndexProps) {
  const session = useArtifactIndexDisplaySession();
  if (session === null) return <ProjectedChildIndex {...props} />;
  return <IndexedChildIndex {...props} session={session} />;
}

/** The children as the projection lists them. */
function ProjectedChildIndex(props: ArtifactChildIndexProps) {
  const childIds = useChildIdsOf(props.parentId);
  if (childIds.length === 0) return null;
  return (
    <nav
      data-testid="artifact-child-index"
      className="flex flex-col border-t border-border/40 pt-2"
    >
      {childIds.map((childId) => (
        <ChildIndexRow
          key={childId}
          epicId={props.epicId}
          childId={childId}
          viewTabId={props.viewTabId}
          hostId={props.hostId}
        />
      ))}
    </nav>
  );
}

function ChildIndexRow(props: {
  readonly epicId: string;
  readonly childId: string;
  readonly viewTabId: string;
  readonly hostId: string;
}) {
  const { epicId, childId, viewTabId, hostId } = props;
  const treeNode = useTreeNodeById(childId);
  const type = treeNode?.type ?? null;

  // Children of an artifact are themselves artifacts; the guard keeps the row
  // type-safe and quietly drops any non-artifact node that ever appears here.
  if (treeNode === null || type === null || !isEpicArtifactKind(type)) {
    appLogger.warn("[artifact-child-index] skipping child row", {
      childId,
      viewTabId,
      hostId,
      reason: getSkippedChildRowReason(treeNode !== null, type),
    });
    return null;
  }

  return (
    <ChildArtifactLink
      epicId={epicId}
      viewTabId={viewTabId}
      hostId={hostId}
      artifact={{
        id: childId,
        kind: type,
        title: treeNode.title,
        status: treeNode.status,
      }}
      openable
    />
  );
}

function getSkippedChildRowReason(
  treeNodeExists: boolean,
  type: string | null,
): string {
  if (!treeNodeExists) return "missing tree node";
  if (type === null) return "missing node type";
  return `non-artifact node type=${type}`;
}

/**
 * Where the child index's tree starts: the parent's own level, laid out at
 * its pinned row's child count until the lane states the level's total.
 */
function useChildIndexStart(
  session: ArtifactIndexSession,
  parentId: string,
): ArtifactIndexTreeStart {
  const pin = useArtifactPinOn(session, parentId, "row");
  const answer = pin?.state === "pending" ? pin.previous : pin;
  const rowCount = answer?.state === "live" ? answer.row.childCount : 0;
  return useMemo(
    () => ({ position: { kind: "artifact", artifactId: parentId }, rowCount }),
    [parentId, rowCount],
  );
}

/**
 * The children as the index lane serves them, with this device's writes in
 * flight drawn over them. Their folders show collapsed; expanding one holds
 * its level, nested folders' too, until it collapses or the index unmounts,
 * and a folder only toggles. Only the rows around what the artifact body's
 * scroll area shows are read; a row not read yet shows as loading, and an
 * artifact with no children shows nothing.
 */
function IndexedChildIndex(
  props: ArtifactChildIndexProps & { readonly session: ArtifactIndexSession },
) {
  const { session, parentId } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const writes = useEpicStore((state) => state.indexWrites);
  const start = useChildIndexStart(session, parentId);
  const tree = useArtifactIndexTree(
    session,
    { sort: UPDATED_DESC, expanded, writes },
    start,
  );
  const list = useRef<HTMLDivElement>(null);
  const window = useScrollAreaWindow(
    list,
    tree.count,
    { selector: BODY_SCROLL_SELECTOR },
    null,
  );
  const { offsets, pinMount } = useArtifactIndexViewportRows(tree, window);
  const toggle = useCallback((row: ChildFolderTreeRow): void => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (row.expanded) next.delete(row.expansionKey);
      else next.add(row.expansionKey);
      return next;
    });
  }, []);

  if (tree.count === 0) return null;
  return (
    <nav
      data-testid="artifact-child-index"
      className="flex flex-col border-t border-border/40 pt-2"
    >
      <div
        ref={list}
        className="relative"
        style={{ height: `${tree.count * ROW_REM}rem` }}
      >
        {offsets.map((offset) => {
          const row = tree.rowAt(offset);
          return row === null ? null : (
            <IndexedChildViewportRow
              key={row.key}
              {...props}
              tree={tree}
              row={row}
              offset={offset}
              pinMount={pinMount}
              onToggle={toggle}
            />
          );
        })}
      </div>
    </nav>
  );
}

/**
 * A drawn row, kept drawn while it holds focus or anything holds it through
 * {@link OverlayAnchorHoldContext}, though it leaves the window.
 */
function IndexedChildViewportRow(
  props: ArtifactChildIndexProps & {
    readonly session: ArtifactIndexSession;
    readonly tree: ArtifactIndexTree;
    readonly row: ArtifactIndexTreeRow;
    readonly offset: number;
    readonly pinMount: (rowKey: string) => () => void;
    readonly onToggle: (row: ChildFolderTreeRow) => void;
  },
) {
  const { row, offset } = props;
  const { ref, hold, onFocus, onBlur } = useArtifactIndexViewportRow({
    session: props.session,
    layout: props.tree.layout,
    rowKey: row.key,
    pinMount: props.pinMount,
  });
  return (
    <div
      ref={ref}
      onFocus={onFocus}
      onBlur={onBlur}
      className="absolute inset-x-0 h-8"
      style={{
        top: `${offset * ROW_REM}rem`,
        paddingInlineStart: `${row.depth}rem`,
      }}
    >
      <OverlayAnchorHoldContext.Provider value={hold}>
        <IndexedChildRow {...props} />
      </OverlayAnchorHoldContext.Provider>
    </div>
  );
}

function IndexedChildRow(
  props: ArtifactChildIndexProps & {
    readonly session: ArtifactIndexSession;
    readonly row: ArtifactIndexTreeRow;
    readonly onToggle: (row: ChildFolderTreeRow) => void;
  },
) {
  const { session, row } = props;
  const withheld = useArtifactIndexSession() === null;
  const gone = useStore(
    session.store,
    () => row.kind === "artifact" && answeredGone(session, row.row.artifact.id),
  );
  if (row.kind === "folder")
    return (
      <ChildFolderRow session={session} row={row} onToggle={props.onToggle} />
    );
  if (row.kind === "pending")
    return (
      <div
        role="status"
        className="flex h-full items-center gap-2 px-2 text-muted-foreground"
      >
        <AgentSpinningDots
          className="shrink-0"
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
        <span className="truncate">{row.name}</span>
      </div>
    );
  if (row.kind === "loading")
    return <Skeleton aria-hidden="true" className="my-1.5 h-5" />;
  const artifact = row.row.artifact;
  return (
    <ChildArtifactLink
      epicId={props.epicId}
      viewTabId={props.viewTabId}
      hostId={props.hostId}
      artifact={{
        id: artifact.id,
        kind: artifact.kind,
        title: artifact.title,
        status: indexArtifactStatus(artifact),
      }}
      openable={!withheld && !gone}
    />
  );
}

/**
 * Whether the index, as confirmed now, answered that the artifact is gone. A
 * pin another surface holds hears so before the level that lists the row is
 * read again. With no answer yet, or only one from before a hold, the row
 * stands.
 */
function answeredGone(
  session: ArtifactIndexSession,
  artifactId: string,
): boolean {
  const { state } = readArtifactPin(session, artifactId, "row");
  return (
    artifactIndexPinConfirmsAbsence(session, state) &&
    session.pinAnswerConfirmed(artifactId)
  );
}

/**
 * A folder of the list. It expands where its row was read at the level's
 * latest revision or, while the index is withheld, where rows of the level it
 * opens are held already.
 */
function ChildFolderRow(props: {
  readonly session: ArtifactIndexSession;
  readonly row: ChildFolderTreeRow;
  readonly onToggle: (row: ChildFolderTreeRow) => void;
}) {
  const { session, row, onToggle } = props;
  const withheld = useArtifactIndexSession() === null;
  const opens = canonicalIndexLevelKey({
    position: row.position,
    sort: UPDATED_DESC,
  });
  const retained = useStore(
    session.store,
    (state) => (indexLevelOf(state, opens)?.ranges.length ?? 0) > 0,
  );
  const expandable = withheld ? retained : row.current;
  const Chevron = row.expanded ? ChevronDown : ChevronRight;
  const FolderIcon = row.expanded ? FolderOpen : Folder;
  const count = row.row.childCount;
  return (
    <button
      type="button"
      aria-expanded={row.expanded}
      disabled={!row.expanded && !expandable}
      onClick={() => onToggle(row)}
      data-testid={`artifact-child-index-folder-${row.row.path}`}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-muted/50 disabled:opacity-60"
    >
      <Chevron
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
      <FolderIcon
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground/70"
      />
      <span className="min-w-0 flex-1 truncate">{row.row.name}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {formatCount(count)}
        <span className="sr-only">{count === 1 ? " item" : " items"}</span>
      </span>
    </button>
  );
}

/** A child artifact's row: opens it in the tab on click, and drags it. */
function ChildArtifactLink(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly artifact: ChildArtifact;
  /** Whether the row may open or be dragged now. */
  readonly openable: boolean;
}) {
  const { epicId, viewTabId, hostId, artifact, openable } = props;
  const { id, kind, title } = artifact;
  const { openTile } = useEpicTileNavigation();
  const {
    isDraggable,
    setNodeRef: dragRef,
    listeners: dragListeners,
    attributes: dragAttributes,
    isDragging,
  } = useArtifactDragSource({
    epicId,
    viewTabId,
    identity:
      title.length === 0 ? null : { id, type: kind, name: title, hostId },
    enabled: openable && title.length > 0,
  });
  // dnd-kit reads a drag's data from its mounted source at the drop, so a
  // dragged row stays drawn for the gesture though it scrolls out of view.
  useOverlayAnchorHold(isDragging);

  const open = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (!openable) return;
      openTile(
        {
          node: makeOpenableNodeRef({
            id,
            instanceId: uuidv4(),
            type: kind,
            name: title,
            hostId,
          }),
          target: { tabId: viewTabId },
          gesture: "single",
          modifiers: modifiersFromMouseEvent(event),
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
    },
    [kind, title, id, viewTabId, hostId, openTile, openable],
  );

  return (
    <button
      ref={isDraggable ? dragRef : undefined}
      {...(isDraggable ? dragAttributes : undefined)}
      {...(isDraggable ? dragListeners : undefined)}
      type="button"
      aria-disabled={!openable}
      onClick={open}
      onAuxClick={onMiddleClick(open)}
      data-testid={`artifact-child-index-row-${id}`}
      className={cn(
        "group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-muted/50",
        isDraggable && "cursor-grab",
        isDragging && "cursor-grabbing opacity-60",
      )}
    >
      <EpicArtifactIcon
        epicId={epicId}
        artifactId={id}
        kind={kind}
        className="size-4 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <ArtifactStatusDot type={kind} status={artifact.status} />
    </button>
  );
}

function ArtifactStatusDot(props: {
  readonly type: EpicArtifactKind;
  readonly status: number | null;
}) {
  const showStatusDot = computeArtifactNodeStatusDot(props.type, props.status);
  if (!showStatusDot || props.status === null) return null;
  return (
    <span
      className={cn(
        "size-2 shrink-0 rounded-full",
        STATUS_DOT_CLASSES[props.status] ?? "bg-muted-foreground",
      )}
    />
  );
}
