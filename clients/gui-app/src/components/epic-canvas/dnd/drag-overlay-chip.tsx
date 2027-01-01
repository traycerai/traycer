import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { useTabStripPlacement } from "@/components/layout/tabs/use-tab-strip-placement";
import type { ReactNode } from "react";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
/**
 * Drag previews mount at the app shell, outside epic session providers.
 * Header tabs share the strip's registry-backed titles and indicators; canvas
 * chips use payload snapshots unless their renderer resolves a live record.
 * A record-backed tile's snapshot is the last title its strip resolved live
 * (`useRecordTitleWriteThrough` in the canvas tab strip), not its opening
 * name, so the chip names the tile the way the strip under it does.
 */
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import {
  FileDiff,
  FilePlus,
  Folder,
  GitPullRequest,
  Globe,
  Lock,
  Smartphone,
  BotMessageSquare,
  LayoutDashboard,
  Trash2,
  ArrowLeftRight,
  type LucideIcon,
} from "lucide-react";
import { LeftPanelRailIcon } from "@/components/epic-canvas/sidebar/left-panel-rail-icon";
import { LEFT_PANEL_RAIL_TILE_CLASS } from "@/components/epic-canvas/sidebar/left-panel-rail-tile";
import { EpicNodeTabIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import { CommGraphTileIcon } from "@/components/epic-canvas/comm-graph/comm-graph-tile-icon";
import { ManagedCommandMonitorIcon } from "@/components/managed-commands/managed-command-monitor-icon";
import { managedCommandTitle } from "@/lib/managed-commands/managed-command-copy";
import { useManagedCommandOnHost } from "@/stores/managed-commands/managed-commands-for-chat";
import { HeaderTabDragOverlay } from "@/components/layout/tabs/tab-strip-drag-overlay";
import { SplitTabDragOverlay } from "@/components/layout/tabs/split-tab-drag-overlay";
import { SideTabDragOverlay } from "@/components/layout/tabs/side-strip/side-tab-drag-overlay";
import {
  useAppearanceHeaderStripItem,
  useHeaderTabs,
} from "@/stores/tabs/use-header-tabs";
import { useHeaderTabIndicators } from "@/components/layout/tabs/header-tab-presentation";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import { useTabsStore } from "@/stores/tabs/store";
import {
  useEpicDndStore,
  useActiveHeaderTabGhost,
} from "@/components/epic-canvas/dnd/dnd-store";
import {
  LEFT_PANEL_RAIL_ITEM_DND_TYPE,
  TASK_BOT_ORDER_DROP_TARGET_TYPE,
  WORKSPACE_FOLDER_DND_TYPE,
  type EpicCanvasDragSourceData,
  type EpicCanvasLeftPanelRailDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ChatDraftMark } from "@/components/task-bots/chat-draft-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import type { HeaderTabDragData } from "@/components/layout/tabs/header-tab-dnd";
import {
  isBlankTileRef,
  isBrowserSessionTileRef,
  isCommGraphTileRef,
  isAgentConversationTileRef,
  isChatOpeningTileRef,
  isPublishedChatTileRef,
  isDiffTileRef,
  isGitDiffTileRef,
  isManagedCommandOutputTileRef,
  isPrDetailTileRef,
  isPrDiffTileRef,
  isSimulatorTileRef,
  type BlankTileRef,
  type BotsDepthTileRef,
  type BrowserSessionTileRef,
  type DashboardTileRef,
  type DeletedArtifactsTileRef,
  type ManagedCommandOutputTileRef,
  type EpicCanvasTileRef,
  type EpicNodeRef,
  type GitDiffTileRef,
  type PrDetailTileRef,
  type PrDiffTileRef,
  type SnapshotDiffTileRef,
} from "@/stores/epics/canvas/types";
import { cn } from "@/lib/utils";
import {
  gitBundleGroupLabel,
  gitDiffRepositoryContextLabel,
  gitStageLabel,
} from "@/lib/git/git-diff-tile";
import { getBasename } from "@/lib/path/cross-platform-path";

type TaskViewTileRef =
  | DashboardTileRef
  | DeletedArtifactsTileRef
  | BotsDepthTileRef;

/** The task's own views, each a plain icon beside its name. */
const TASK_VIEW_ICONS: Readonly<Record<TaskViewTileRef["type"], LucideIcon>> = {
  dashboard: LayoutDashboard,
  "deleted-artifacts": Trash2,
  "bots-depth": BotMessageSquare,
};

function isTaskViewTileRef(node: EpicCanvasTileRef): node is TaskViewTileRef {
  return Object.hasOwn(TASK_VIEW_ICONS, node.type);
}

const CHIP_CLASS =
  "pointer-events-none flex h-9 w-max max-w-[min(80vw,24rem)] cursor-grabbing select-none items-center gap-1.5 rounded-md border border-canvas-border/80 bg-canvas px-3 text-ui-sm text-canvas-foreground shadow-lg";

const CHIP_MOTION = {
  initial: { opacity: 0, scale: 0.96, y: 2 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.96, y: 2 },
  transition: { duration: 0.16, ease: "easeOut" },
} as const;

type CanvasOpenableDragSource = Exclude<
  EpicCanvasDragSourceData,
  EpicCanvasLeftPanelRailDragData
>;

/**
 * Rail drags never resolve an overlay tile (`resolveOverlayTileForSource`
 * returns null for them), so a non-null tile always pairs with a
 * canvas-openable source that carries an `epicId`. Narrowing once here lets
 * the node chip render from the narrowed type instead of an empty-string
 * epic sentinel.
 */
function canvasOpenableDragSource(
  source: EpicCanvasDragSourceData | null,
): CanvasOpenableDragSource | null {
  if (source === null || source.kind === LEFT_PANEL_RAIL_ITEM_DND_TYPE) {
    return null;
  }
  return source;
}

/**
 * Overlay content host: renders the chip matching the active drag payload.
 * Keep the chip mounted and measurable when the Bots list lifts its row.
 */
export function EpicRootDragOverlayContent() {
  const lifted = useEpicDndStore(
    (s) =>
      s.dropPreview?.kind === TASK_BOT_ORDER_DROP_TARGET_TYPE &&
      s.dropPreview.type === "bot",
  );
  const overlayTile = useEpicDndStore((s) => s.activeOverlayTile);
  // A dragged TILE is the tab itself, so its overlay takes the tile's measured
  // width instead of sizing to its own content.
  const tileSourceWidth = useEpicDndStore((s) => s.tileSourceWidth);
  const activeSource = useEpicDndStore((s) => s.activeSource);
  const activeHeaderTab = useEpicDndStore((s) => s.activeHeaderTab);
  const headerTabWidth = useEpicDndStore(
    (s) => s.headerStripSourceSize?.width ?? null,
  );
  const openableSource = canvasOpenableDragSource(activeSource);
  const railSource =
    activeSource?.kind === LEFT_PANEL_RAIL_ITEM_DND_TYPE ? activeSource : null;
  const folderSource =
    activeSource?.kind === WORKSPACE_FOLDER_DND_TYPE ? activeSource : null;

  return (
    // One wrapper for every chip variant. dnd-kit's `<DragOverlay>` takes no
    // ref of its own, so this is the outermost element we own; it exists only
    // while a drag is active. `w-max` keeps the wrapper hugging the chip.
    <div
      data-testid="drag-overlay-marker"
      className={cn("pointer-events-none w-max", lifted && "invisible")}
    >
      <AnimatePresence initial={false}>
        {overlayTile === null || openableSource === null ? null : (
          <div
            style={
              tileSourceWidth === null ? undefined : { width: tileSourceWidth }
            }
            // The chip itself is `w-max max-w-[min(80vw,24rem)]`, so a width on
            // this wrapper alone does nothing - a 192px tile rendered a 360px
            // chip. The child variants override both, which makes the dragged
            // object the tile at its own measured width.
            className={cn(
              tileSourceWidth === null
                ? undefined
                : "[&>*]:w-full [&>*]:max-w-none",
            )}
          >
            <EpicCanvasNodeDragOverlay
              key={overlayTile.instanceId}
              node={overlayTile}
              epicId={openableSource.epicId}
            />
          </div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {folderSource === null ? null : (
          <WorkspaceFolderDragOverlay
            key={folderSource.folderPath}
            name={folderSource.name}
          />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {railSource === null ? null : (
          <LeftPanelRailDragOverlay
            key={railSource.panelId}
            source={railSource}
          />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {activeHeaderTab === null ? null : (
          <HeaderTabOverlayChip
            key={`${activeHeaderTab.tabKind}:${activeHeaderTab.tabId}`}
            tab={activeHeaderTab}
            width={headerTabWidth}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function WorkspaceFolderDragOverlay(props: { readonly name: string }) {
  return (
    <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
      <Folder className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-medium">{props.name}</span>
    </m.div>
  );
}

function HeaderTabOverlayChip(props: {
  readonly tab: HeaderTabDragData;
  readonly width: number | null;
}) {
  const placement = useTabStripPlacement();
  const item = useAppearanceHeaderStripItem(props.tab.stripItemId);
  const ghost = useActiveHeaderTabGhost();
  const tearOff = useEpicDndStore((state) => state.headerTearOffPreview);
  const isActive = useTabsStore(
    (state) => state.activeItemId === props.tab.stripItemId,
  );
  const axis = useEpicDndStore((state) => state.headerStripAxis);
  const size = useEpicDndStore((state) => state.headerStripSourceSize);
  if (item === null) return null;
  // A vertical strip's drag carries a row (or a row pair), not a tab.
  if (axis === "y") {
    return (
      <HeaderTabOverlayIndicators>
        <ColumnEdgeContext.Provider
          value={placement === "top" ? null : placement}
        >
          <SideTabDragOverlay
            item={item}
            ghost={ghost}
            size={size}
            source={props.tab}
            isActive={isActive}
          />
        </ColumnEdgeContext.Provider>
      </HeaderTabOverlayIndicators>
    );
  }
  if (item.kind === "tab" && ghost !== null) {
    return (
      <HeaderTabDragOverlay
        tab={item.tab}
        ghost={ghost}
        width={props.width}
        isActive={isActive}
      />
    );
  }
  return (
    <HeaderTabOverlayIndicators>
      {item.kind === "tab" ? (
        <HeaderTabDragOverlay
          tab={item.tab}
          ghost={ghost}
          width={props.width}
          isActive={isActive}
        />
      ) : (
        <SplitTabDragOverlay
          item={item}
          ghost={ghost}
          width={props.width}
          source={props.tab}
          isActive={isActive}
          tearOff={tearOff}
        />
      )}
    </HeaderTabOverlayIndicators>
  );
}

function HeaderTabOverlayIndicators(props: { readonly children: ReactNode }) {
  const tabs = useHeaderTabs();
  const { indicators, chatEpicIds, chatScopes } = useHeaderTabIndicators(tabs);
  return (
    <NotificationIndicatorsProvider indicators={indicators}>
      <ChatIndicatorHostScopes
        freshnessMode="base"
        scopes={chatScopes}
        chatEpicIds={chatEpicIds}
      >
        {props.children}
      </ChatIndicatorHostScopes>
    </NotificationIndicatorsProvider>
  );
}

function EpicCanvasNodeDragOverlay(props: {
  readonly node: EpicCanvasTileRef;
  readonly epicId: string;
}) {
  if (isDiffTileRef(props.node)) {
    return <DiffTileDragOverlay node={props.node} />;
  }
  if (isPrDetailTileRef(props.node)) {
    return <PrDetailTileDragOverlay node={props.node} />;
  }
  if (isPrDiffTileRef(props.node)) {
    return <PrDiffTileDragOverlay node={props.node} />;
  }
  if (isBlankTileRef(props.node)) {
    return <BlankTileDragOverlay node={props.node} />;
  }
  if (isBrowserSessionTileRef(props.node)) {
    return <BrowserSessionTileDragOverlay node={props.node} />;
  }
  if (isManagedCommandOutputTileRef(props.node)) {
    return (
      <ManagedCommandOutputTileDragOverlay
        node={props.node}
        epicId={props.epicId}
      />
    );
  }
  if (isCommGraphTileRef(props.node)) {
    return (
      <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
        <CommGraphTileIcon className="size-3.5" />
        <span className="min-w-0 truncate font-medium">{props.node.name}</span>
      </m.div>
    );
  }
  if (props.node.type === "chat-draft") {
    return (
      <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
        <ChatDraftMark draftId={props.node.id} />
        <span className="min-w-0 truncate font-medium">{props.node.name}</span>
      </m.div>
    );
  }
  if (isChatOpeningTileRef(props.node)) {
    return (
      <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
        <BotMascot chatId={props.node.id} appearance={null} taskId={null} />
        <span className="min-w-0 truncate font-medium">{props.node.name}</span>
      </m.div>
    );
  }
  if (
    isAgentConversationTileRef(props.node) ||
    props.node.type === "outside-activity"
  ) {
    return (
      <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
        <ArrowLeftRight className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium">{props.node.name}</span>
      </m.div>
    );
  }
  if (isTaskViewTileRef(props.node)) {
    const Icon = TASK_VIEW_ICONS[props.node.type];
    return (
      <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium">{props.node.name}</span>
      </m.div>
    );
  }
  // A published copy's chip keeps the lock whatever chat it copies: it is
  // read-only, and its tab's status says so too.
  if (isPublishedChatTileRef(props.node)) {
    return (
      <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
        <Lock className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium">{props.node.name}</span>
      </m.div>
    );
  }
  if (isSimulatorTileRef(props.node)) {
    return (
      <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
        <Smartphone className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium">{props.node.name}</span>
      </m.div>
    );
  }
  return <ArtifactNodeDragOverlay node={props.node} epicId={props.epicId} />;
}

/**
 * The dragged output window has no label of its own (its tile is just the
 * command pointer), so the chip reads the shell's live title the way the tab it
 * came from does - dragging "Output" out of a strip that says "Monitor · deploy
 * watcher" is the chip disagreeing with the thing under the cursor.
 *
 * The chat-session registry is readable from the app shell. The title falls
 * back to the payload's snapshot when the owning chat has no live session.
 */
function ManagedCommandOutputTileDragOverlay(props: {
  readonly node: ManagedCommandOutputTileRef;
  readonly epicId: string;
}) {
  const command = useManagedCommandOnHost({
    epicId: props.epicId,
    hostId: props.node.hostId,
    commandId: props.node.id,
  });
  return (
    <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
      <ManagedCommandMonitorIcon
        monitoring={command !== null && command.monitoring}
        decorative
        className="size-3.5"
      />
      <span className="min-w-0 truncate font-medium">
        {command === null ? props.node.name : managedCommandTitle(command)}
      </span>
    </m.div>
  );
}

function BlankTileDragOverlay(props: { readonly node: BlankTileRef }) {
  return (
    <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
      <FilePlus className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-medium">{props.node.name}</span>
    </m.div>
  );
}

function PrDetailTileDragOverlay(props: { readonly node: PrDetailTileRef }) {
  return (
    <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
      <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-medium">{props.node.name}</span>
    </m.div>
  );
}

function BrowserSessionTileDragOverlay(props: {
  readonly node: BrowserSessionTileRef;
}) {
  return (
    <m.div
      {...CHIP_MOTION}
      className={cn(CHIP_CLASS)}
      data-browser-tab-id={props.node.tabId}
    >
      <Globe className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">Browser</span>
    </m.div>
  );
}

function PrDiffTileDragOverlay(props: { readonly node: PrDiffTileRef }) {
  return (
    <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
      <FileDiff className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-medium">{props.node.name}</span>
    </m.div>
  );
}

function ArtifactNodeDragOverlay(props: {
  readonly node: EpicNodeRef;
  readonly epicId: string;
}) {
  const icon = (
    <EpicNodeTabIcon
      node={props.node}
      epicId={props.epicId}
      variant="static"
      className="size-3.5 shrink-0"
      defaultIcon={undefined}
    />
  );
  return (
    <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
      {props.node.type === "chat" ? (
        <ChatTabDragMark
          epicId={props.epicId}
          tile={props.node}
          fallback={icon}
        />
      ) : (
        icon
      )}
      <span className="min-w-0 truncate font-medium">{props.node.name}</span>
    </m.div>
  );
}

/**
 * A chat tab's mark on its drag chip, read from the task the chip names: the
 * overlay is drawn above every task, outside the dragged tab's own session.
 * With that task not open, the mark the tab last wore.
 */
function ChatTabDragMark(props: {
  readonly epicId: string;
  readonly tile: EpicNodeRef;
  readonly fallback: ReactNode;
}) {
  return (
    <EpicSessionContext value={getOpenEpicRegistry().peek(props.epicId)}>
      <TaskChatMark
        chat={{
          chatId: props.tile.id,
          ownerUserId: null,
          hostId: props.tile.hostId,
        }}
        tile={props.tile}
        className="size-3.5"
        fallback={props.fallback}
      />
    </EpicSessionContext>
  );
}

function DiffTileDragOverlay(props: {
  readonly node: GitDiffTileRef | SnapshotDiffTileRef;
}) {
  if (isGitDiffTileRef(props.node)) {
    return <GitDiffTileDragOverlay node={props.node} />;
  }
  return (
    <m.div {...CHIP_MOTION} className={cn(CHIP_CLASS)}>
      <FileDiff className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-medium">{props.node.name}</span>
    </m.div>
  );
}

function GitDiffTileDragOverlay(props: { readonly node: GitDiffTileRef }) {
  const scopeLabel =
    props.node.diff.kind === "bundle"
      ? gitBundleGroupLabel(props.node.diff.bundleGroup)
      : gitStageLabel(props.node.diff.stage);
  let subjectLabel = getBasename(props.node.diff.runningDir);
  if (props.node.diff.kind === "file") {
    subjectLabel = getBasename(props.node.diff.filePath);
  } else if (props.node.repositoryContext !== null) {
    subjectLabel = gitDiffRepositoryContextLabel(props.node.repositoryContext);
  }

  return (
    <m.div
      {...CHIP_MOTION}
      aria-label={`${scopeLabel}: ${subjectLabel}`}
      className={cn(CHIP_CLASS)}
      data-testid="git-diff-drag-overlay"
    >
      <FileDiff className="size-3.5 shrink-0 text-primary" />
      <span
        className="shrink-0 font-medium"
        data-testid="git-diff-drag-overlay-scope"
      >
        {scopeLabel}
      </span>
      <span aria-hidden="true" className="text-muted-foreground/70">
        ·
      </span>
      <span
        className="min-w-0 truncate text-muted-foreground"
        data-testid="git-diff-drag-overlay-subject"
      >
        {subjectLabel}
      </span>
    </m.div>
  );
}

/**
 * A rail icon drags as its own tile, not a labelled chip: the rail is a row of
 * 36px icons, and a chip three tiles wide covered the neighbours and the drop
 * line the user was aiming at.
 */
function LeftPanelRailDragOverlay(props: {
  readonly source: EpicCanvasLeftPanelRailDragData;
}) {
  return (
    <m.div
      {...CHIP_MOTION}
      data-testid="left-panel-rail-drag-overlay"
      className={cn(
        LEFT_PANEL_RAIL_TILE_CLASS,
        "pointer-events-none flex cursor-grabbing select-none items-center justify-center border border-canvas-border/80 bg-canvas text-canvas-foreground shadow-lg",
      )}
    >
      <LeftPanelRailIcon panelId={props.source.panelId} hidden={false} />
    </m.div>
  );
}
