import { useSavedTileLabel } from "./use-saved-tile-label";
import { ScopeContext } from "../first-chat-pending";

import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useHostCannotTakeWrite } from "@/hooks/host/use-host-cannot-take-write";
import { useChatTitleOwner } from "@/lib/chats/chat-open-expectations";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  readWriteFieldBusy,
  useWriteFieldBusy,
} from "@/hooks/epic/use-write-field-busy";
import { useBrowserAttention } from "@/hooks/notifications/use-browser-attention";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { NOTIFICATION_STATUS_TONES } from "@/components/notifications/notification-indicator-tones";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  type DraggableSyntheticListeners,
  useDraggable,
  useDroppable,
} from "@dnd-kit/core";
import {
  FileDiff,
  FilePlus,
  Eye,
  EyeClosed,
  GitPullRequest,
  Lock,
  PanelLeft,
  PanelRight,
  Smartphone,
  SplitSquareHorizontal,
  SplitSquareVertical,
  BotMessageSquare,
  LayoutDashboard,
  Trash2,
  ArrowLeftRight,
  X,
} from "lucide-react";
import { LayoutGroup, useReducedMotion, type Transition } from "motion/react";
import * as m from "motion/react-m";
import { runTileStripCommitHandoff } from "@/components/epic-canvas/dnd/tile-strip-commit-handoff";
import { useTileTabDisplacement } from "@/components/epic-canvas/dnd/use-tile-tab-displacement";
import { mergeRefs } from "@/lib/merge-refs";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  ChatProgressIcon,
  type ChatProgressRollup,
} from "@/components/chat/chat-progress-icon";
import { UNREAD_NAME_CLASS } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { useUnreadReply } from "@/components/notifications/notification-indicator-context";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ChatDraftMark } from "@/components/task-bots/chat-draft-mark";
import { BotTabStateDot } from "@/components/task-bots/bot-tab-state-dot";
import { useResolvedTaskChatMark } from "@/components/task-bots/use-task-chat-mark";
import type { TaskChatMarkKind } from "@/components/task-bots/task-chat-mark";
import { useThreadTabStatus } from "@/components/task-bots/use-bot-tab-live-chat";
import {
  TaskChatMark,
  TaskChatTabIcon,
} from "@/components/task-bots/task-chat-mark-icon";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { tileChatIdentity } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  courierViewSwitchLabel,
  useCourierViewSwitch,
} from "@/components/courier/use-courier-chat";
import { useCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import {
  useExistingChatSessionHandle,
  useTileSessionAddress,
} from "@/lib/registries/chat-session-registry";
import {
  setCourierDetailedView,
  setUnwrittenBotDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { revealedPanelRowOf } from "@/components/task-bots/task-panel/task-panel-reveal";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import { useThreadTabTitle } from "./use-thread-tab-title";
import { useTabRenameEditor } from "./use-rename-canvas-tab";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropLine } from "@/components/ui/drop-line";
import { Kbd } from "@/components/ui/kbd";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  useEpicTabDisplayTitle,
  useEpicLiveArtifactTitleGenerating,
  useRegisteredEpicNodeArchived,
} from "@/lib/epic-selectors";
import {
  useInlineRename,
  type InlineRenameInputProps,
} from "@/hooks/ui/use-inline-rename";
import {
  ARTIFACT_TAB_DND_TYPE,
  getArtifactTabDragId,
  getArtifactTabDropId,
  getArtifactTabStripEndDropId,
  type EpicCanvasArtifactTabDragData,
  type EpicCanvasDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import {
  useTabStripDropIndex,
  useTileStripOffsets,
} from "@/components/epic-canvas/dnd/dnd-store";
import type {
  BrowserSessionTileRef,
  EpicArtifactRef,
  EpicCanvasTileRef,
  EpicTerminalRef,
  SplitDirection,
} from "@/stores/epics/canvas/types";
import {
  isGitDiffTileRef,
  isManagedCommandOutputTileRef,
  isOpenableEpicNodeKind,
  isRecordBackedEpicNodeKind,
} from "@/stores/epics/canvas/types";
import { isEpicNodeTileRef } from "@/stores/epics/canvas/tile-schema";
import { CommGraphTileIcon } from "@/components/epic-canvas/comm-graph/comm-graph-tile-icon";
import { ManagedCommandMonitorIcon } from "@/components/managed-commands/managed-command-monitor-icon";
import { useManagedCommandOnHost } from "@/stores/managed-commands/managed-commands-for-chat";
import {
  persistChatTileTitle,
  useEpicCanvasStore,
  useIsActivePane,
  useTabActivation,
} from "@/stores/epics/canvas/store";
import { useRenameInFlight } from "@/stores/epics/open-epic/rename-in-flight";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useTerminalRenameFor } from "@/hooks/terminal/use-terminal-rename-for-mutation";
import { useUsageSummarySupported } from "@/hooks/usage-analytics/use-usage-summary-support";
import { useChatUsageDialogStore } from "@/stores/chats/chat-usage-dialog-store";
import {
  TabStripContextMenu,
  type TabStripContextMenuProps,
} from "@/components/epic-canvas/canvas/tab-strip-context-menu";
import {
  EpicNodeTabIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { useHorizontalWheelScroll } from "@/hooks/use-horizontal-wheel-scroll";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import { useCanvasTabLeaderModifierForIndex } from "@/providers/keybinding-context";
import { LeaderDigitBadge } from "@/components/ui/leader-digit-badge";
import {
  leaderDigitFor,
  leaderHint,
} from "@/components/ui/leader-digit-shortcuts";
import {
  gitBundleGroupLabel,
  gitDiffRepositoryContextLabel,
  gitStageLabel,
} from "@/lib/git/git-diff-tile";
import { getBasename } from "@/lib/path/cross-platform-path";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { useShownChord } from "@/stores/settings/keybinding-store";
import {
  reportShiftKeyHeld,
  useShiftKeyHeld,
} from "@/hooks/use-shift-key-held";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { resolveAbsolutePath } from "@/lib/path/cross-platform-path";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  terminalTabUsesLegacyReads,
  useTerminalTabControl,
  type TerminalTabControl,
} from "@/components/epic-canvas/canvas/use-terminal-tab-control";
import { BrowserFavicon } from "@/components/epic-canvas/browser-favicon";
import {
  useBrowserTabPresentation,
  type BrowserTabPresentation,
} from "@/components/epic-canvas/canvas/browser-tab-presentation";
import { useArrangementValue } from "@/lib/layout-overrides";
import { NotificationConsumptionContext } from "@/components/notifications/notification-consumption-context";

/**
 * Neighbour displacement while a tile is dragged past it. Same shape as the
 * header's certified reorder spring: overdamped (no overshoot, which Chrome
 * also has none of) and ~174ms to settle, comfortably inside the 320ms budget.
 */
const EPIC_TAB_REORDER_TRANSITION = {
  type: "tween",
  duration: 0.09,
  ease: [0.2, 0, 0, 1],
} satisfies Transition;

const EPIC_TAB_DROP_INDICATOR_TRANSITION = {
  duration: 0.12,
  ease: "easeOut",
} as const;

export interface MergedTabStripState {
  readonly paneIdByInstanceId: ReadonlyMap<string, string>;
  readonly indexInPaneByInstanceId: ReadonlyMap<string, number>;
  readonly activeTabId: string | null;
  readonly endPaneId: string;
  readonly endPaneTabCount: number;
}

export interface TabStripProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly groupId: string;
  readonly tabs: ReadonlyArray<EpicCanvasTileRef>;
  // Only auto-scroll needs the active id. Passing it to every row would
  // invalidate siblings whose own activation flags stayed equal.
  readonly activeTabId: string | null;
  readonly onSelectTab: (groupId: string, tabId: string) => void;
  readonly onCloseTab: (groupId: string, tabId: string) => void;
  readonly onPromotePreview: (groupId: string) => void;
  readonly onSplit:
    | ((groupId: string, direction: SplitDirection) => void)
    | null;
  readonly onCloseGroup: ((groupId: string) => void) | null;
  readonly onOpenTaskPanel?: (() => void) | null;
  readonly onOpenBlankTab: (groupId: string) => void;
  readonly canRenameTabs: boolean;
  /**
   * Chat tabs in a bots or threads pane draw a mascot and keep the close
   * button on the active tab. Absent on every other strip.
   */
  readonly taskPane?: boolean;
  /**
   * Present when this strip merges tabs from multiple underlying panes into
   * one visual pane (desktop side-by-side view).
   */
  readonly merged?: MergedTabStripState;
  readonly menuHandlers: Pick<
    TabStripContextMenuProps,
    | "onClose"
    | "onCloseOthers"
    | "onCloseRight"
    | "onCloseAll"
    | "onSplit"
    | "onRevealInSidebar"
    | "onRename"
  >;
}

function useTabElementRegistry() {
  const tabRefs = useRef<Map<string, HTMLElement> | null>(null);

  const getTabElements = useCallback(() => {
    if (tabRefs.current === null) {
      tabRefs.current = new Map();
    }
    return tabRefs.current;
  }, []);

  const setTabRef = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      const tabElements = getTabElements();
      if (el === null) tabElements.delete(id);
      else tabElements.set(id, el);
    },
    [getTabElements],
  );

  const getTabElement = useCallback(
    (id: string) => tabRefs.current?.get(id),
    [],
  );

  return { setTabRef, getTabElement };
}

/**
 * VS Code-style tab strip. Renders one tab item per canvas tile ref, with
 * preview-mode italic, hover/active close buttons, top-border accent on
 * the globally-active tab, an overflow chevron-dropdown, and far-right
 * "split right" + "close group" buttons (always shown). Acts as a drop
 * target for both new sidebar nodes and tab moves; computes the
 * insertion index from the cursor x against rendered tab rects.
 */
export function TabStrip(props: TabStripProps) {
  const presentation = useContext(EpicSessionPresentationContext);
  const readOnly = presentation !== null && presentation.kind !== "ready";
  const {
    epicId,
    tabId,
    groupId,
    tabs,
    activeTabId,
    onSelectTab,
    onCloseTab,
    onPromotePreview,
    onSplit,
    onCloseGroup,
    onOpenTaskPanel,
    onOpenBlankTab,
    canRenameTabs,
    merged,
    menuHandlers,
  } = props;
  const taskPane = props.taskPane === true;

  const stripRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    runTileStripCommitHandoff(groupId);
  });
  const handleWheel = useHorizontalWheelScroll();
  const { setTabRef, getTabElement } = useTabElementRegistry();
  useStripPosition(stripRef, groupId, activeTabId, getTabElement);
  const stripEndGroupId = merged?.endPaneId ?? groupId;
  const stripEndIndex = merged?.endPaneTabCount ?? tabs.length;
  const stripEndDropData = useMemo<EpicCanvasDropTargetData>(
    () => ({
      kind: "artifact-tab-strip-end",
      viewTabId: tabId,
      groupId: stripEndGroupId,
      index: stripEndIndex,
    }),
    [stripEndGroupId, stripEndIndex, tabId],
  );
  const { setNodeRef: stripEndDropRef } = useDroppable({
    id: getArtifactTabStripEndDropId(stripEndGroupId),
    data: stripEndDropData,
    disabled: readOnly,
  });

  // Double-clicking the empty area after the tabs opens a blank tab in this
  // group (browser new-tab gesture). Guarded to the strip-end container itself
  // so double-clicking a tab (preview-promote) is never hijacked.
  const handleStripEndDoubleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      onOpenBlankTab(groupId);
    },
    [groupId, onOpenBlankTab],
  );

  // Narrow per-strip subscription: preview ticks re-render only the strip
  // actually hovered, not every strip on the canvas. Non-null only while a
  // drag's preview targets THIS group, so it needs no active-source guard -
  // and any source that produces a strip preview (sidebar node, workspace
  // file, terminal tile, ...) gets the indicator, not just a dragged tile.
  const dndDropIndicator = useTabStripDropIndex(groupId);
  // Displacement is an explicit per-tile x offset resolved by the drag model,
  // not a provisional CSS `order`. Empty map => every tile sits at x 0.
  const tileOffsets = useTileStripOffsets(groupId);
  // Grouped by the tab's OWN bound host, not asked of the app-wide active one.
  // A strip can hold a retained cross-host tab beside a local one, and
  // `indicatorState` only ever answers about the rows its own host holds: the
  // active-host read could light a tab from an unrelated chat on A that shares
  // its host-minted id.
  const sessionReady = useMaybeOpenEpicHandle() !== null;
  const indicatorScopes = useMemo(
    () =>
      sessionReady
        ? chatIndicatorHostScopes(
            tabs.flatMap((tab) =>
              tab.type === "chat"
                ? [{ hostId: tab.hostId, chatId: tab.id }]
                : [],
            ),
          )
        : [],
    [sessionReady, tabs],
  );
  // Every chat tab on this strip belongs to the strip's epic; naming the
  // owner lets a host layer ask for its exact `home: local` partition in
  // mixed mode.
  const chatEpicIds = useMemo<Readonly<Record<string, string>>>(
    () =>
      Object.fromEntries(
        indicatorScopes.flatMap((scope) =>
          scope.chatIds.map((chatId): readonly [string, string] => [
            chatId,
            epicId,
          ]),
        ),
      ),
    [indicatorScopes, epicId],
  );

  return (
    <ChatIndicatorHostScopes
      freshnessMode="base"
      scopes={indicatorScopes}
      chatEpicIds={chatEpicIds}
    >
      <div
        ref={stripRef}
        data-testid="tab-strip"
        data-group-id={groupId}
        data-view-tab-id={tabId}
        className={stripClass(taskPane)}
      >
        <div className="relative flex min-w-0 flex-1 items-stretch">
          <div
            ref={stripEndDropRef}
            data-testid="tab-strip-end"
            onWheel={handleWheel}
            onDoubleClick={handleStripEndDoubleClick}
            className="no-scrollbar flex min-w-0 flex-1 touch-pan-x items-stretch overflow-x-auto overscroll-x-contain"
          >
            <LayoutGroup id={`epic-tab-strip-${groupId}`}>
              <ChatsAheadScope>
                {tabs.map((tab, index) => {
                  const owningGroupId =
                    merged?.paneIdByInstanceId.get(tab.instanceId) ?? groupId;
                  const dropIndex =
                    merged?.indexInPaneByInstanceId.get(tab.instanceId) ??
                    index;
                  const mergedSelected =
                    merged === undefined
                      ? null
                      : merged.activeTabId === tab.instanceId;
                  return (
                    <TabItem
                      key={tab.instanceId}
                      setTabRef={setTabRef}
                      tab={tab}
                      epicId={epicId}
                      tabId={tabId}
                      groupId={owningGroupId}
                      dropIndex={dropIndex}
                      mergedSelected={mergedSelected}
                      offsetX={tileOffsets.get(tab.instanceId) ?? 0}
                      showDropIndicatorBefore={
                        merged === undefined && dndDropIndicator === index
                      }
                      index={index}
                      onSelect={onSelectTab}
                      onClose={onCloseTab}
                      onPromotePreview={onPromotePreview}
                      canRenameTabs={canRenameTabs}
                      taskPane={taskPane}
                      menuHandlers={menuHandlers}
                      canCloseRight={index < tabs.length - 1}
                    />
                  );
                })}
              </ChatsAheadScope>
              <TabStripEndDropIndicator
                visible={
                  merged === undefined &&
                  dndDropIndicator !== null &&
                  dndDropIndicator >= tabs.length
                }
              />
            </LayoutGroup>
          </div>
        </div>
        <div
          className={cn(
            "flex shrink-0 items-center gap-0.5 bg-canvas px-1",
            // Every tab already draws its own right border, so a border here
            // too would stack two hairlines against each other. Only an empty
            // strip has no preceding tab to supply the separator.
            tabs.length === 0 && "border-l border-canvas-border/70",
          )}
        >
          <TabStripTools
            groupId={groupId}
            onSplit={onSplit}
            onCloseGroup={onCloseGroup}
            onOpenTaskPanel={onOpenTaskPanel ?? null}
          />
        </div>
      </div>
    </ChatIndicatorHostScopes>
  );
}

function TabStripTools(props: {
  readonly groupId: string;
  readonly onSplit:
    | ((groupId: string, direction: SplitDirection) => void)
    | null;
  readonly onCloseGroup: ((groupId: string) => void) | null;
  readonly onOpenTaskPanel: (() => void) | null | undefined;
}): ReactNode {
  return (
    <>
      {props.onOpenTaskPanel === null ? null : (
        <OpenTaskPanelButton onOpen={props.onOpenTaskPanel} />
      )}
      {props.onSplit === null ? null : (
        <SplitGroupButton groupId={props.groupId} onSplit={props.onSplit} />
      )}
      {props.onCloseGroup === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => props.onCloseGroup?.(props.groupId)}
          aria-label="Close group"
          data-testid="tab-strip-close-group"
        >
          <X className="size-4" />
        </Button>
      )}
    </>
  );
}

export function OpenTaskPanelButton(props: {
  readonly onOpen: (() => void) | undefined;
}) {
  const sidebarSide = useArrangementValue("sidebarSide");
  const sidebarToggleBinding = useShownChord("app.sidebar.toggle");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={props.onOpen}
          disabled={props.onOpen === undefined}
          aria-label="In this task"
          data-testid="tab-strip-task-panel"
        >
          {sidebarSide === "left" ? (
            <PanelLeft className="size-4" />
          ) : (
            <PanelRight className="size-4" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        <span className="flex items-center gap-2">
          <span>In this task</span>
          {sidebarToggleBinding === null ? null : (
            <ShortcutHint>
              <Kbd>{formatChordForDisplay(sidebarToggleBinding)}</Kbd>
            </ShortcutHint>
          )}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

interface SplitGroupButtonProps {
  readonly groupId: string;
  readonly onSplit: (groupId: string, direction: SplitDirection) => void;
}

function SplitGroupButton(props: SplitGroupButtonProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const shiftHeld = useShiftKeyHeld();
  const splitHorizontalBinding = useShownChord("group.split.horizontal");
  const splitVerticalBinding = useShownChord("group.split.vertical");
  const splitsDown = shiftHeld && (hovered || focused);
  const direction = splitsDown ? "vertical" : "horizontal";
  const actionLabel = splitsDown ? "Split group down" : "Split group right";
  const shortcut = splitsDown ? splitVerticalBinding : splitHorizontalBinding;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onPointerEnter={(event) => {
            setHovered(true);
            reportShiftKeyHeld(event.shiftKey);
          }}
          onPointerLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onClick={(event) =>
            props.onSplit(
              props.groupId,
              event.shiftKey ? "vertical" : "horizontal",
            )
          }
          aria-label={actionLabel}
          data-testid="tab-strip-split"
          data-split-direction={direction}
        >
          {splitsDown ? (
            <SplitSquareVertical className="size-4" />
          ) : (
            <SplitSquareHorizontal className="size-4" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        sideOffset={4}
        className="flex-col items-start gap-1"
      >
        <span className="flex items-center gap-2">
          <span>{actionLabel}</span>
          {shortcut === null ? null : (
            <ShortcutHint>
              <Kbd>{formatChordForDisplay(shortcut)}</Kbd>
            </ShortcutHint>
          )}
        </span>
        <span className="text-background/70">
          {splitsDown
            ? "Release Shift to split right"
            : "Shift+click to split down"}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function shortenedTitleClass(
  pinClose: boolean,
  leaderBadge: CanvasLeaderBadge | null,
  stateSlot: boolean,
): string {
  // A state slot's padding already keeps the dot's and the close's room.
  if (stateSlot) {
    if (pinClose || leaderBadge !== null) return "right-[26px] flex";
    return "right-[26px] hidden group-focus-within:flex group-hover:flex";
  }
  if (pinClose) return "right-5 flex";
  if (leaderBadge === null) {
    return "right-5 hidden group-focus-within:flex group-hover:flex";
  }
  return "right-0";
}

/** The title box's limits and padding, with or without a state slot. */
function stateSlotTitleClass(stateSlot: boolean, taskPane: boolean): string {
  if (stateSlot) {
    return taskPane
      ? STATE_SLOT_TITLE_CLASS.taskPane
      : STATE_SLOT_TITLE_CLASS.other;
  }
  return taskPane ? "min-w-[7ch] max-w-60 pr-5" : "min-w-[7ch] max-w-40";
}

/**
 * A tab's icon in the canvas strip and wherever a tile is listed by its tab's
 * icon. A chat tab wears what {@link TaskChatTabIcon} decides: a bot its
 * mascot, a thread the thread mark, an agent the worker mark, and one the task
 * does not place the chat glyph (while its row is still loading, the mark the
 * tab last wore), each at rest
 * (its state is {@link TabItemStateDot}, after the title); anything else the
 * tab kind's icon.
 */
export function TabItemIcon(props: {
  readonly epicId: string;
  readonly tab: EpicCanvasTileRef;
  readonly titleGenerationPending: boolean;
  readonly browserPresentation: BrowserTabPresentation | null;
}): ReactNode {
  const chat = tileChatIdentity(props.tab);
  const icon =
    props.tab.type === "chat" ? (
      <ChatTabRestingIcon
        epicId={props.epicId}
        tab={props.tab}
        titleGenerationPending={props.titleGenerationPending}
        mark={undefined}
      />
    ) : (
      <TabIcon
        epicId={props.epicId}
        tab={props.tab}
        titleGenerationPending={props.titleGenerationPending}
        browserPresentation={props.browserPresentation}
      />
    );
  if (chat === null) return icon;
  return (
    <TaskChatTabIcon
      epicId={props.epicId}
      tab={chat}
      tile={props.tab}
      thread={
        props.tab.type === "chat" ? (
          <ChatTabRestingIcon
            epicId={props.epicId}
            tab={props.tab}
            titleGenerationPending={props.titleGenerationPending}
            mark={<ThreadMark className="size-3.5" />}
          />
        ) : null
      }
      worker={
        <ChatTabRestingIcon
          epicId={props.epicId}
          tab={props.tab}
          titleGenerationPending={props.titleGenerationPending}
          mark={<WorkerMark className="size-3.5" />}
        />
      }
      fallback={icon}
    />
  );
}

/**
 * The chat in front: its id, the host its tab is bound to, and the tile
 * instance that shows it.
 */
interface ActiveChatTile {
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
}

/**
 * Switches the bot's chat or the thread in front between its conversation and
 * Detailed view, as the eye in the chat does; none for any other chat, nor
 * where the eye is hidden (`useCourierViewSwitch`), nor for a new
 * thread nothing has been written in yet. In a bot nothing has been written
 * in, the pick is also this device's default view.
 * `onSwitched` runs after the switch, for the menu drawn over the chat to get
 * out of its way. A separator heads it, drawn only with the item, since it
 * opens a group of its own. Its eye is the chat's: open in Detailed view,
 * shut in the conversation.
 */
export function DetailedViewMenuItem(props: {
  readonly chat: ActiveChatTile;
  readonly onSwitched: () => void;
}): ReactNode {
  const { chatId } = props.chat;
  const viewSwitch = useCourierViewSwitch(chatId);
  const disabled = viewSwitch === "disabled";
  const detailed = useCourierDetailedView(chatId);
  const blankThread = useIsBlankNewThread(props.chat);
  const emptyBot = useIsEmptyBotChat(props.chat);
  // Nothing to show yet is a reason not to go in, never one to stay.
  if (viewSwitch === "hidden" || (blankThread && !detailed)) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        aria-disabled={disabled}
        onSelect={(event) => {
          if (disabled) {
            event.preventDefault();
            return;
          }
          if (emptyBot) setUnwrittenBotDetailedView(chatId, !detailed);
          else setCourierDetailedView(chatId, !detailed);
          props.onSwitched();
        }}
      >
        {detailed ? <Eye aria-hidden /> : <EyeClosed aria-hidden />}
        {courierViewSwitchLabel({ disabled, detailed })}
      </DropdownMenuItem>
    </>
  );
}

/**
 * Whether the chat is a thread started on its own, not from a message, whose
 * transcript, as last loaded here, has nothing in it yet: not what its
 * conversation draws, which leaves out rows a Detailed view still shows.
 */
function useIsBlankNewThread(chat: ActiveChatTile): boolean {
  // The host its conversation is keyed by, while it is such a thread.
  const threadHostId = useMaybeEpicStore((s) => {
    if (!Object.hasOwn(s.chats.byId, chat.chatId)) return null;
    const record = s.chats.byId[chat.chatId];
    if (record.threadOf === undefined) return null;
    if (record.anchorMessageId !== undefined) return null;
    return record.hostId ?? chat.hostId;
  }, null);
  const summary = useCourierThreadSummary({
    hostId: threadHostId,
    chatId: chat.chatId,
  });
  return threadHostId !== null && summary !== null && !summary.hasHistory;
}

const NO_SESSION_SUBSCRIBE = (): (() => void) => () => {};

/**
 * Whether the chat is a bot's, not a thread, and the session its tile
 * instance selected has loaded with nothing in it and nothing of this
 * window's on its way: a first message still sending is
 * not empty. `false` while nothing is loaded, and before the tile has
 * selected a session: what is not known here is not empty.
 */
function useIsEmptyBotChat(chat: ActiveChatTile): boolean {
  const epicId = useMaybeEpicStore((s) => s.epicId, null);
  const botChat = useMaybeEpicStore(
    (s) =>
      Object.hasOwn(s.chats.byId, chat.chatId) &&
      s.chats.byId[chat.chatId].threadOf === undefined,
    false,
  );
  const address = useTileSessionAddress(chat.instanceId);
  const handle = useExistingChatSessionHandle(
    epicId ?? "",
    address ?? chat.chatId,
    botChat && epicId !== null && address !== null ? chat.hostId : null,
  );
  return useSyncExternalStore(
    handle === null ? NO_SESSION_SUBSCRIBE : handle.store.subscribe,
    () => {
      if (handle === null) return false;
      const state = handle.store.getState();
      return (
        state.snapshotLoaded &&
        state.messages.length === 0 &&
        state.transcriptWindow.rowCount === 0 &&
        state.queue.items.length === 0 &&
        state.pendingUserMessages.length === 0 &&
        Object.keys(state.pendingActions).length === 0
      );
    },
  );
}

interface TabItemProps {
  readonly tab: EpicCanvasTileRef;
  readonly epicId: string;
  /** The view (canvas) tab id - scopes the per-tab activation selector. */
  readonly tabId: string;
  readonly groupId: string;
  readonly dropIndex: number;
  /** Non-null when rendered inside a merged side-by-side strip. */
  readonly mergedSelected: boolean | null;
  readonly offsetX: number;
  readonly index: number;
  readonly showDropIndicatorBefore: boolean;
  readonly onSelect: (groupId: string, tabId: string) => void;
  readonly onClose: (groupId: string, tabId: string) => void;
  readonly onPromotePreview: (groupId: string) => void;
  readonly canRenameTabs: boolean;
  /** Chat tabs draw a mascot, and the active tab keeps its close button. */
  readonly taskPane: boolean;
  readonly menuHandlers: TabStripProps["menuHandlers"];
  readonly canCloseRight: boolean;
  readonly setTabRef: (id: string) => (el: HTMLElement | null) => void;
}

// The chat cost line: the tab's own overflow (this context menu),
// never the header. `null` for every non-chat tab kind and for a chat whose
// host hasn't negotiated `host.usage.summary` - "unsupported chats show
/** The tab's bound host, for the tile kinds that have one. */
function tabHostId(tab: EpicCanvasTileRef): string | null {
  return "hostId" in tab ? tab.hostId : null;
}

// nothing" applied to the menu item itself rather than opening a dialog that
// would then show a capability notice. Extracted out of `TabItem` to keep
// that component's branching under the complexity budget.
function useChatUsageMenuHandler(
  epicId: string,
  tab: EpicCanvasTileRef,
  chatTitle: string,
): (() => void) | null {
  const usageChatHostId = tab.type === "chat" ? tabHostId(tab) : null;
  const ownerUserId = tab.type === "chat" ? (tab.ownerUserId ?? null) : null;
  const usageSupported = useUsageSummarySupported(usageChatHostId);
  const openChatUsageDialog = useChatUsageDialogStore((s) => s.open);
  return useMemo(() => {
    if (usageChatHostId === null || !usageSupported) return null;
    return () => {
      openChatUsageDialog({
        hostId: usageChatHostId,
        chatId: tab.id,
        chatTitle,
        epicId,
        ownerUserId,
      });
    };
  }, [
    chatTitle,
    epicId,
    openChatUsageDialog,
    ownerUserId,
    tab.id,
    usageChatHostId,
    usageSupported,
  ]);
}

const TabItem = memo(function TabItem(props: TabItemProps) {
  if (props.tab.type === "browser-session") {
    return <BrowserTabItem {...props} tab={props.tab} />;
  }
  if (props.tab.type !== "terminal") {
    return (
      <TabItemBody
        {...props}
        terminalControl={null}
        browserPresentation={null}
      />
    );
  }
  return (
    <TabHostProvider hostId={props.tab.hostId}>
      <TerminalTabItem {...props} tab={props.tab} />
    </TabHostProvider>
  );
});

function BrowserTabItem(
  props: Omit<TabItemProps, "tab"> & { readonly tab: BrowserSessionTileRef },
) {
  const browserPresentation = useBrowserTabPresentation(
    props.tab,
    props.epicId,
  );
  return (
    <TabItemBody
      {...props}
      terminalControl={null}
      browserPresentation={browserPresentation}
    />
  );
}

function TerminalTabItem(
  props: Omit<TabItemProps, "tab"> & { readonly tab: EpicTerminalRef },
) {
  const control = useTerminalTabControl(props.epicId, props.tab);
  return (
    <TabItemBody
      {...props}
      terminalControl={control}
      browserPresentation={null}
    />
  );
}

function useTabRenameAvailability(tab: EpicCanvasTileRef) {
  const handle = useMaybeOpenEpicHandle();
  const artifactId =
    isOpenableEpicNodeKind(tab.type) && tab.type !== "chat" ? tab.id : null;
  const { editor, startBlocked, isBlocked, send } =
    useTabRenameEditor(artifactId);
  const titleBusy = useWriteFieldBusy(handle, "rename", artifactId);
  // A chat tab's rename is sent to the tab's host: while that computer cannot
  // take it, the title opens no editor, as the row's Rename is disabled.
  const hostCannotTake = useHostCannotTakeWrite(tabHostId(tab));
  return {
    editor,
    send,
    renameBlocked:
      startBlocked || titleBusy || (tab.type === "chat" && hostCannotTake),
    isBlocked: () =>
      isBlocked() || readWriteFieldBusy(handle, "rename", artifactId),
  };
}

function useTabRenameControl(args: {
  readonly tab: EpicCanvasTileRef;
  readonly epicId: string;
  /** The view (canvas) tab id the tile's persisted snapshot lives under. */
  readonly viewTabId: string;
  readonly canRenameTabs: boolean;
  readonly terminalControl: TerminalTabControl | null;
  readonly browserPresentation: BrowserTabPresentation | null;
  readonly onRename: TabItemProps["menuHandlers"]["onRename"];
}) {
  const {
    tab,
    epicId,
    viewTabId,
    canRenameTabs,
    terminalControl,
    browserPresentation,
    onRename,
  } = args;
  const isTerminalTab = tab.type === "terminal";
  const resolvedHostClient = useHostClientForHostId(
    isTerminalTab ? tabHostId(tab) : null,
  );
  const terminalHostClient =
    isTerminalTab && terminalTabUsesLegacyReads(terminalControl)
      ? resolvedHostClient
      : null;
  const titleOwner = useChatTitleOwner(
    tab.type === "chat" ? { epicId, chatId: tab.id, hostId: tab.hostId } : null,
    tab.instanceId,
    tab.type === "chat" ? tab.ownerUserId : undefined,
  );
  const fallbackDisplayTitle = useEpicTabDisplayTitle(
    {
      id: tab.id,
      name: tab.name,
      type: tab.type,
      hostId: tabHostId(tab),
      titleOwner,
    },
    epicId,
    terminalHostClient,
  );
  const threadTitle = useThreadTabTitle(tab);
  const liveTitle = threadTitle ?? fallbackDisplayTitle.display;
  useRecordTitleWriteThrough(
    tab,
    epicId,
    viewTabId,
    threadTitle ?? fallbackDisplayTitle.saveable,
  );
  const displayTitle =
    browserPresentation?.title ??
    (terminalControl?.mode === "capable" || terminalControl?.mode === "unknown"
      ? terminalControl.displayTitle
      : liveTitle);
  const canRename = canRenameCanvasTab(tab, canRenameTabs, terminalControl);
  const { editor, renameBlocked, isBlocked, send } =
    useTabRenameAvailability(tab);
  const renameTerminal = useTerminalRenameFor(terminalHostClient);
  const { mutate: renameTerminalMutate } = renameTerminal;
  const handleRename = (next: string) => {
    if (isTerminalTab) {
      const trimmed = next.trim();
      if (trimmed.length === 0) return;
      if (terminalControl?.mode === "capable") {
        terminalControl.rename(trimmed);
        return;
      }
      if (terminalControl?.mode === "unknown") return;
      renameTerminalMutate({ sessionId: tab.id, title: trimmed });
      return;
    }
    onRename(tab, next, send(next));
  };
  const rename = useInlineRename({
    value: displayTitle,
    canEdit: canRename && !renameBlocked,
    isBlocked,
    onCommit: handleRename,
    editor,
  });
  return {
    displayTitle,
    browserPresentation,
    canRename,
    rename,
    onEditTitle: renameBlocked ? null : rename.startEditing,
  };
}

/**
 * Keeps a record-backed tile's persisted `name` snapshot at the last title the
 * strip resolved live. The snapshot is written once at open, which for a chat
 * is before its title is generated, and only an explicit rename touched it
 * afterwards: so every reader that has no live source (the drag overlay chip,
 * the strip before the projection hydrates) kept announcing "Untitled agent"
 * for the tile's life. Chat titles are written to the resolving instance.
 * Other record-backed tiles use the artifact rename action. The live answer must be
 * a different non-empty title - the hook falls back to the snapshot itself,
 * so an unresolved title never writes. Terminal tiles are out: their snapshot
 * carries a title source the terminal rename path owns.
 *
 * Held while a rename of this node is in flight (`useRenameInFlight`): the
 * live title is then the OPTIMISTIC overlay, and a snapshot has no rollback
 * path, so writing it would let a title the host refused resurface from a
 * cold render. The store clears the mark only once the outcome is in the
 * projection, so the first write after it reads the settled title. A chat's
 * title is held too while it is drawn ahead of the task's own list.
 */
function useRecordTitleWriteThrough(
  tab: EpicCanvasTileRef,
  epicId: string,
  viewTabId: string,
  liveTitle: string,
): void {
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);
  const renameInFlight = useRenameInFlight(epicId, tab.id);
  const chatAhead = useChatsDrawnAhead() && tab.type === "chat";
  const trimmed = liveTitle.trim();
  const nextName =
    !renameInFlight &&
    !chatAhead &&
    isEpicNodeTileRef(tab) &&
    isRecordBackedEpicNodeKind(tab.type) &&
    trimmed.length > 0 &&
    trimmed !== tab.name
      ? trimmed
      : null;
  const hostId = tabHostId(tab);
  useEffect(() => {
    if (nextName === null) return;
    if (tab.type === "chat") {
      persistChatTileTitle(viewTabId, tab, nextName);
      return;
    }
    renameArtifactInTab(viewTabId, tab.id, nextName, hostId);
  }, [hostId, nextName, renameArtifactInTab, tab, viewTabId]);
}

function canRenameCanvasTab(
  tab: EpicCanvasTileRef,
  canRenameTabs: boolean,
  terminalControl: TerminalTabControl | null,
): boolean {
  if (!canRenameTabs) return false;
  if (!isOpenableEpicNodeKind(tab.type) && tab.type !== "terminal") {
    return false;
  }
  if (terminalControl === null || terminalControl.mode === "legacy") {
    return true;
  }
  return terminalControl.mode === "capable" && terminalControl.canMutate;
}

function useTabDragDisabled(): boolean {
  const presentation = useContext(EpicSessionPresentationContext);
  return (
    useDragSourceDisabled() ||
    (presentation !== null && presentation.kind !== "ready")
  );
}

function useTabDropDisabled(isDragging: boolean): boolean {
  const presentation = useContext(EpicSessionPresentationContext);
  return isDragging || (presentation !== null && presentation.kind !== "ready");
}

function useTabItemResolvedState(args: {
  readonly tabId: string;
  readonly groupId: string;
  readonly instanceId: string;
  readonly dropIndex: number;
  readonly mergedSelected: boolean | null;
  readonly showDropIndicatorBefore: boolean;
}) {
  const {
    tabId,
    groupId,
    instanceId,
    dropIndex,
    mergedSelected,
    showDropIndicatorBefore,
  } = args;
  const activation = useTabActivation(tabId, groupId, instanceId);
  const activePaneFlag = useIsActivePane(tabId, groupId);
  const mergedDropIndex = useTabStripDropIndex(groupId);
  if (mergedSelected !== null) {
    return {
      isActive: mergedSelected,
      isPreview: activation.isPreview,
      isGloballyActive: mergedSelected,
      isActivePane: true,
      showDropBefore: mergedDropIndex === dropIndex,
    };
  }
  return {
    isActive: activation.isActive,
    isPreview: activation.isPreview,
    isGloballyActive: activation.isGloballyActive,
    isActivePane: activePaneFlag,
    showDropBefore: showDropIndicatorBefore,
  };
}

interface TabItemBodyProps extends TabItemProps {
  readonly terminalControl: TerminalTabControl | null;
  readonly browserPresentation: BrowserTabPresentation | null;
}

// Keep the drag context here. Crossing another drop target wakes every
// registered tab, even when its listeners, position and appearance are unchanged.
function TabItemBody(props: TabItemBodyProps) {
  const {
    tab,
    epicId,
    tabId,
    groupId,
    dropIndex,
    mergedSelected,
    showDropIndicatorBefore,
    setTabRef,
  } = props;
  const state = useTabItemResolvedState({
    tabId,
    groupId,
    instanceId: tab.instanceId,
    dropIndex,
    mergedSelected,
    showDropIndicatorBefore,
  });
  const { isPreview } = state;
  const dragData = useMemo<EpicCanvasArtifactTabDragData>(
    () => ({
      kind: ARTIFACT_TAB_DND_TYPE,
      epicId,
      viewTabId: tabId,
      sourceGroupId: groupId,
      tabId: tab.instanceId,
      isPreview,
    }),
    [epicId, groupId, isPreview, tab.instanceId, tabId],
  );
  const dragDisabled = useTabDragDisabled();
  const {
    listeners,
    setNodeRef: dragRef,
    isDragging,
  } = useDraggable({
    id: getArtifactTabDragId(groupId, tab.instanceId),
    data: dragData,
    disabled: dragDisabled,
  });
  const dropData = useMemo<EpicCanvasDropTargetData>(
    () => ({
      kind: "artifact-tab",
      viewTabId: tabId,
      groupId,
      tabId: tab.instanceId,
      index: dropIndex,
    }),
    [dropIndex, groupId, tab.instanceId, tabId],
  );
  const dropDisabled = useTabDropDisabled(isDragging);
  const { setNodeRef: dropRef } = useDroppable({
    id: getArtifactTabDropId(groupId, tab.instanceId),
    data: dropData,
    // Keep the dimmed source frame as layout space, never as a drop target.
    // Otherwise provisional reordering can slide it beneath the pointer and
    // mask the adjacent tab that should drive the next insertion boundary.
    disabled: dropDisabled,
  });
  const setRef = useMemo(
    () => mergeRefs<HTMLElement>(setTabRef(tab.instanceId), dragRef, dropRef),
    [setTabRef, tab.instanceId, dragRef, dropRef],
  );

  return (
    <TabItemView
      {...props}
      {...state}
      setRef={setRef}
      listeners={listeners}
      isDragging={isDragging}
    />
  );
}

interface TabItemViewProps extends TabItemBodyProps {
  readonly setRef: (node: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
  readonly isActive: boolean;
  readonly isPreview: boolean;
  readonly isGloballyActive: boolean;
  readonly isActivePane: boolean;
  readonly showDropBefore: boolean;
}

const TabItemView = memo(function TabItemView(props: TabItemViewProps) {
  const {
    tab,
    epicId,
    tabId,
    groupId,
    index,
    onSelect,
    onClose,
    onPromotePreview,
    canRenameTabs,
    taskPane,
    menuHandlers,
    canCloseRight,
    setRef,
    listeners,
    isDragging,
    isActive,
    isPreview,
    isGloballyActive,
    isActivePane,
    showDropBefore,
  } = props;
  const stateMark = useChatTabMarkKind(tab);
  const leaderModifier = useCanvasTabLeaderModifierForIndex(
    index,
    isActivePane,
  );
  const { onRename } = menuHandlers;
  const { displayTitle, browserPresentation, canRename, rename, onEditTitle } =
    useTabRenameControl({
      tab,
      epicId,
      viewTabId: tabId,
      canRenameTabs,
      terminalControl: props.terminalControl,
      browserPresentation: props.browserPresentation,
      onRename,
    });
  const isArchived = useRegisteredEpicNodeArchived(epicId, tab.id);
  const titleGenerationPending = useEpicLiveArtifactTitleGenerating(
    tab.type === "chat" ? tab.id : null,
    epicId,
    tabHostId(tab),
  );

  const { copy } = useClipboardCopy({
    resetMs: 1500,
    onSuccess: null,
    onError: null,
  });
  const absoluteFilePath =
    tab.type === "workspace-file"
      ? resolveAbsolutePath(tab.workspacePath, tab.filePath)
      : null;
  const handleCopyFilePath = useCallback(() => {
    if (absoluteFilePath !== null) copy(absoluteFilePath);
  }, [absoluteFilePath, copy]);

  const onOpenUsage = useChatUsageMenuHandler(epicId, tab, displayTitle);
  const consumeNotificationEntity = useContext(NotificationConsumptionContext);

  const selectTab = useCallback(() => {
    if (rename.isEditing) return;
    onSelect(groupId, tab.instanceId);
    if (
      consumeNotificationEntity !== null &&
      (tab.type === "chat" || tab.type === "terminal")
    ) {
      consumeNotificationEntity({
        originHostId: tab.hostId,
        entity: { epicId, chatId: tab.id },
      });
    }
  }, [
    consumeNotificationEntity,
    epicId,
    groupId,
    onSelect,
    rename.isEditing,
    tab,
  ]);

  const handleDoubleClick = useCallback(() => {
    if (rename.isEditing) return;
    if (isPreview) onPromotePreview(groupId);
  }, [groupId, isPreview, onPromotePreview, rename.isEditing]);

  const handleClose = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onClose(groupId, tab.instanceId);
  };

  const handleAuxClick = (event: MouseEvent<HTMLDivElement>) => {
    // Middle-click closes.
    if (event.button === 1) {
      event.preventDefault();
      onClose(groupId, tab.instanceId);
    }
  };

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (rename.isEditing || event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectTab();
      }
    },
    [rename.isEditing, selectTab],
  );
  const leaderBadge =
    leaderModifier === null
      ? null
      : {
          modifier: leaderModifier,
          hint: leaderHint(
            leaderDigitFor(index),
            leaderModifier,
            "to switch to",
            displayTitle,
          ),
        };
  const tooltipContent = tabTooltipContent(
    tab,
    displayTitle,
    browserPresentation,
  );

  return (
    // `modal={false}` is load-bearing for Edit Title. A modal menu keeps a
    // TRAPPED focus scope while it closes: the rename input mounts and focuses
    // inside the trigger (outside that scope), the scope pulls focus back, the
    // input blurs, and `useInlineRename` blur-commits and unmounts it before a
    // keystroke lands. Un-trapped, the input keeps the focus it takes on mount.
    <ContextMenu modal={false}>
      <TabItemMotionFrame
        isDragging={isDragging}
        tileItemId={tab.instanceId}
        offsetX={props.offsetX}
      >
        <ContextMenuTrigger asChild>
          <div
            ref={setRef}
            {...listeners}
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            data-testid={`tab-item-${tab.instanceId}`}
            data-tab-id={tab.instanceId}
            data-active={isActive ? "true" : "false"}
            data-preview={isPreview ? "true" : "false"}
            data-globally-active={isGloballyActive ? "true" : "false"}
            onClick={selectTab}
            onDoubleClick={handleDoubleClick}
            onKeyDown={handleKeyDown}
            onAuxClick={handleAuxClick}
            // No fixed height: the tab stretches to the scroller's row, which
            // is the strip's height less its border-b (35px in an ordinary
            // pane, 39px in a task's). A tab as tall as the strip overflowed
            // that row by 1px, and because an overflow-x scroller computes
            // overflow-y to auto, the wheel scrolled the whole strip up and
            // down by that pixel. `pt-px` keeps the icon and title on the
            // strip's full-height centre line.
            className={tabItemClass(isActive)}
          >
            <TabStripDropIndicator visible={showDropBefore} />
            {isGloballyActive ? (
              <DropLine
                orientation="horizontal"
                glow={false}
                className="absolute inset-x-0 top-0 origin-left"
                testId="tab-active-accent"
              />
            ) : null}
            <TabItemIcon
              epicId={epicId}
              tab={tab}
              titleGenerationPending={titleGenerationPending}
              browserPresentation={browserPresentation}
            />
            <TabItemLabelSlot
              displayTitle={displayTitle}
              isArchived={isArchived}
              tooltipContent={tooltipContent}
              inputProps={rename.inputProps}
              isActive={isActive}
              isEditing={rename.isEditing}
              isPreview={isPreview}
              leaderBadge={leaderBadge}
              pinClose={isActive}
              taskPane={taskPane}
              bot={
                stateMark === "bot"
                  ? { epicId, chatId: tab.id, hostId: tab.hostId }
                  : null
              }
              onClose={handleClose}
              tabInstanceId={tab.instanceId}
              tabIndex={index}
              stateDot={
                tab.type !== "chat" ? null : (
                  <TabItemStateDot epicId={epicId} tab={tab} kind={stateMark} />
                )
              }
            />
          </div>
        </ContextMenuTrigger>
      </TabItemMotionFrame>
      <TabStripContextMenu
        groupId={groupId}
        tab={tab}
        canCloseRight={canCloseRight}
        {...menuHandlers}
        canRename={canRename}
        revealRow={revealedPanelRowOf(tab)}
        onCopyFilePath={absoluteFilePath === null ? null : handleCopyFilePath}
        onEditTitle={onEditTitle}
        onOpenUsage={onOpenUsage}
        chatRouting={
          tab.type === "chat"
            ? { epicId, chatId: tab.id, hostId: tab.hostId }
            : null
        }
      />
    </ContextMenu>
  );
});

interface CanvasLeaderBadge {
  readonly modifier: "mod";
  readonly hint: string;
}

interface TabBot {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string | null;
}

interface TabItemLabelSlotProps {
  readonly displayTitle: string;
  readonly isArchived: boolean;
  readonly tooltipContent: ReactNode;
  readonly inputProps: InlineRenameInputProps | null;
  readonly isActive: boolean;
  readonly isEditing: boolean;
  readonly isPreview: boolean;
  readonly leaderBadge: CanvasLeaderBadge | null;
  /** A tile's front tab keeps its close button visible. */
  readonly pinClose: boolean;
  /**
   * A task pane's tabs keep room for the close button beside the title, so
   * the button never cuts the title, and take a longer title before cutting.
   */
  readonly taskPane: boolean;
  /** The bot whose name the title is; `null` for a tab that is no bot's. */
  readonly bot: TabBot | "saved" | null;
  readonly onClose: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly tabInstanceId: string;
  readonly tabIndex: number;
  /**
   * A bot's, thread's or agent's state dot, drawn in a slot the title keeps
   * at rest too, so a state coming or going never moves the strip; `null`
   * for a tab that holds none.
   */
  readonly stateDot: ReactNode | null;
}

/**
 * The title's box with a state slot, its padding the slot: 6px of gap, the
 * 8px dot, then the close button's 12px. Its limits are the plain title's
 * own (`min-w-[7ch]`, then `max-w-60` with `pr-5` in a task pane, else
 * `max-w-40` with no padding) plus the width the padding adds, so a tab with
 * a slot is one fixed width wider than without, whatever its title's length:
 * 6px in a task pane, 26px in any other.
 */
const STATE_SLOT_TITLE_CLASS = {
  taskPane: "pr-[26px] min-w-[calc(7ch+6px)] max-w-[calc(15rem+6px)]",
  other: "pr-[26px] min-w-[calc(7ch+26px)] max-w-[calc(10rem+26px)]",
} as const;

function TabItemLabelSlot(props: TabItemLabelSlotProps) {
  const {
    displayTitle,
    isArchived,
    tooltipContent,
    inputProps,
    isActive,
    isEditing,
    isPreview,
    leaderBadge,
    pinClose,
    taskPane,
    bot,
    onClose,
    tabInstanceId,
    tabIndex,
    stateDot,
  } = props;
  const stateSlot = stateDot !== null;
  const titleWeight = isActive ? "font-medium" : "font-normal";

  if (isEditing) {
    return (
      <>
        <input
          {...inputProps}
          aria-label="Edit tab title"
          data-testid={`tab-title-input-${tabInstanceId}`}
          className="h-6 min-w-[7ch] max-w-40 rounded-sm border border-border bg-background px-1 text-ui-sm text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        {stateSlot ? (
          // After the field, with the close button's room on its right.
          <span
            data-testid={`tab-state-slot-${tabInstanceId}`}
            className="flex w-2 shrink-0 items-center me-3"
          >
            {stateDot}
          </span>
        ) : null}
      </>
    );
  }

  return (
    <>
      {/* The title keeps the tab width stable; hints share its overlay.
          On release, restore the title and close control together without an exit fade. */}
      <span
        className={cn("relative", stateSlotTitleClass(stateSlot, taskPane))}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              data-testid={`tab-title-${tabInstanceId}`}
              className={cn(
                "inline-flex max-w-full min-w-0 items-center gap-1 pr-1 align-bottom group-focus-within:opacity-0 group-hover:opacity-0",
                (leaderBadge !== null || pinClose) && "opacity-0",
                isPreview && "italic",
                titleWeight,
              )}
            >
              <TabDisplayTitle
                displayTitle={displayTitle}
                isArchived={isArchived}
                bot={bot}
                keepsBoldWidth
              />
            </span>
          </TooltipTrigger>
          <TooltipContent>{tooltipContent}</TooltipContent>
        </Tooltip>
        <span
          className={cn(
            "pointer-events-none absolute inset-y-0 left-0 flex min-w-0 items-center gap-1 pr-1",
            shortenedTitleClass(pinClose, leaderBadge, stateSlot),
            isPreview && "italic",
            titleWeight,
          )}
        >
          <span
            aria-hidden="true"
            className="flex min-w-0 flex-1 items-center gap-1"
          >
            <TabDisplayTitle
              displayTitle={displayTitle}
              isArchived={isArchived}
              bot={bot}
              keepsBoldWidth={false}
            />
          </span>
          {leaderBadge !== null ? (
            <span className="shrink-0">
              <LeaderDigitBadge
                digit={leaderDigitFor(tabIndex)}
                modifier={leaderBadge.modifier}
                ariaLabel={leaderBadge.hint}
                testId={`canvas-tab-digit-${leaderDigitFor(tabIndex)}`}
                className={undefined}
              />
            </span>
          ) : null}
        </span>
        {stateSlot ? (
          <span
            data-testid={`tab-state-slot-${tabInstanceId}`}
            className="absolute top-1/2 right-3 flex w-2 -translate-y-1/2 items-center"
          >
            {stateDot}
          </span>
        ) : null}
      </span>
      {leaderBadge === null ? (
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${displayTitle}`}
          data-tab-close=""
          data-testid={`tab-close-${tabInstanceId}`}
          className={cn(
            "pointer-events-none absolute right-2 inline-flex size-4 items-center justify-center rounded-sm opacity-0 transition-[background-color,color,opacity] focus-visible:opacity-100",
            "hover:bg-foreground/5",
            "group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
            pinClose && "pointer-events-auto opacity-100",
          )}
        >
          <X className="size-3" />
        </button>
      ) : null}
    </>
  );
}

function TabDisplayTitle(props: {
  readonly displayTitle: string;
  readonly isArchived: boolean;
  readonly bot: TabBot | "saved" | null;
  /** A bot's title is as wide as in bold, so its weight never moves the strip. */
  readonly keepsBoldWidth: boolean;
}): ReactNode {
  return (
    <>
      {props.isArchived ? (
        <>
          <span className="shrink-0 font-semibold text-muted-foreground">
            Archived
          </span>
          <span aria-hidden="true" className="shrink-0 text-muted-foreground">
            ·
          </span>
        </>
      ) : null}
      {props.bot === null ? (
        <span className="min-w-0 flex-1 truncate">{props.displayTitle}</span>
      ) : null}
      {props.bot === "saved" ? (
        <BotTitleText
          displayTitle={props.displayTitle}
          keepsBoldWidth={props.keepsBoldWidth}
          unread={false}
        />
      ) : null}
      {props.bot !== null && props.bot !== "saved" && (
        <BotTabTitle
          displayTitle={props.displayTitle}
          bot={props.bot}
          keepsBoldWidth={props.keepsBoldWidth}
        />
      )}
    </>
  );
}

/**
 * A bot's name in its tab, bold while the bot has a message for the person
 * that they have not read. It reads that itself, so a message draws the name
 * again and no tab.
 */
function BotTabTitle(props: {
  readonly displayTitle: string;
  readonly bot: TabBot;
  readonly keepsBoldWidth: boolean;
}): ReactNode {
  const { epicId, chatId, hostId } = props.bot;
  const unread = useUnreadReply({ epicId, chatId }, hostId);
  return (
    <BotTitleText
      displayTitle={props.displayTitle}
      keepsBoldWidth={props.keepsBoldWidth}
      unread={unread}
    />
  );
}
function BotTitleText(props: {
  readonly displayTitle: string;
  readonly keepsBoldWidth: boolean;
  readonly unread: boolean;
}) {
  const { unread } = props;
  return (
    <span
      data-title={props.displayTitle}
      className={cn(
        "min-w-0 flex-1 truncate",
        unread && UNREAD_NAME_CLASS,
        props.keepsBoldWidth &&
          "before:invisible before:block before:h-0 before:overflow-hidden before:font-bold before:content-[attr(data-title)]",
      )}
    >
      {props.displayTitle}
    </span>
  );
}

function tabTooltipContent(
  tab: EpicCanvasTileRef,
  displayTitle: string,
  browserPresentation: BrowserTabPresentation | null,
): ReactNode {
  if (browserPresentation !== null) {
    return (
      <div className="flex min-w-0 flex-col gap-0.5 text-left">
        <div className="truncate font-medium">{displayTitle}</div>
        <div className="truncate text-ui-xs text-muted-foreground">
          {browserPresentation.url}
        </div>
      </div>
    );
  }
  if (!isGitDiffTileRef(tab)) return displayTitle;
  const context = tab.repositoryContext;
  const repositoryLabel =
    context?.repositoryLabel ?? getBasename(tab.diff.runningDir);
  const scopeLabel =
    tab.diff.kind === "bundle"
      ? gitBundleGroupLabel(tab.diff.bundleGroup)
      : gitStageLabel(tab.diff.stage);
  const heading =
    context === null ? repositoryLabel : gitDiffRepositoryContextLabel(context);
  return (
    <div
      className="flex w-[min(80vw,24rem)] min-w-0 flex-col gap-1 text-left"
      data-testid={`git-diff-tab-tooltip-${tab.instanceId}`}
    >
      <div className="truncate font-medium">{heading}</div>
      {context === null ? null : (
        <GitDiffTooltipSummaryRow
          label="Folder"
          value={context.workspaceLabel}
          testId="git-diff-tooltip-workspace"
          wrap={false}
        />
      )}
      <GitDiffTooltipSummaryRow
        label="Repository"
        value={repositoryLabel}
        testId="git-diff-tooltip-repository"
        wrap={false}
      />
      <GitDiffTooltipSummaryRow
        label="Diff"
        value={scopeLabel}
        testId="git-diff-tooltip-scope"
        wrap={false}
      />
      {tab.diff.kind === "file" ? (
        <GitDiffTooltipSummaryRow
          label="File"
          value={tab.diff.filePath}
          testId="git-diff-tooltip-file"
          wrap
        />
      ) : null}
      <div className="mt-0.5 border-t border-background/15 pt-1">
        <GitDiffTooltipSummaryRow
          label="Path"
          value={tab.diff.runningDir}
          testId="git-diff-tooltip-path"
          wrap
        />
      </div>
    </div>
  );
}

function GitDiffTooltipSummaryRow(props: {
  readonly label: string;
  readonly value: string;
  readonly testId: string;
  readonly wrap: boolean;
}): ReactNode {
  return (
    <div
      className="flex min-w-0 items-start justify-between gap-3"
      data-testid={props.testId}
    >
      <span className="shrink-0 text-background/70">{props.label}</span>
      <span
        className={cn(
          "min-w-0 text-right font-medium",
          props.wrap ? "break-all" : "truncate",
        )}
      >
        {props.value}
      </span>
    </div>
  );
}

/**
 * Tile frames are displaced by an EXPLICIT x transform driven from the drag
 * model - deliberately not `layout="position"` + CSS `order`, which is what the
 * header still uses.
 *
 * That pairing strands a `translateX` when the item set changes under an
 * in-flight layout projection: closing two tabs ~40ms apart leaves tiles
 * rendered hundreds of px from their layout position until the next drag clears
 * it. Binding x to state instead means the target is always explicitly stated
 * and is 0 whenever no drag is active, so a stranded transform is not
 * representable rather than merely unlikely.
 */
function TabItemMotionFrame(props: {
  readonly isDragging: boolean;
  readonly tileItemId: string;
  readonly offsetX: number;
  readonly children: ReactNode;
}) {
  const transition = useTileDisplacementTransition();
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const x = useTileTabDisplacement({
    nodeRef,
    offsetX: props.offsetX,
    transition,
  });
  return (
    <m.div
      ref={nodeRef}
      initial={false}
      animate={{
        opacity: props.isDragging ? 0.36 : 1,
        scale: props.isDragging ? 0.97 : 1,
      }}
      style={{ x }}
      transition={transition}
      data-tile-item-id={props.tileItemId}
      className="relative flex shrink-0 items-stretch"
    >
      {props.children}
    </m.div>
  );
}

/**
 * Displacement transition for tile frames. Matches the header's short,
 * monotone reorder tween so a quick one-slot drag visibly completes instead of
 * leaving the neighbour chasing a spring after pointer-up. Under reduced
 * motion the order still changes but nothing travels.
 */
function useTileDisplacementTransition(): Transition {
  const reduceMotion = useReducedMotion() === true;
  return reduceMotion
    ? { duration: 0 }
    : { ...EPIC_TAB_REORDER_TRANSITION, opacity: { duration: 0 } };
}

function TabStripDropIndicator(props: { readonly visible: boolean }) {
  // No AnimatePresence: its exit animation keeps the OLD indicator mounted
  // while the new one enters, so the strip shows two landing positions at once
  // for the length of the exit (~110ms measured). A drop indicator states one
  // destination, so it unmounts immediately and only its entry animates.
  if (!props.visible) return null;
  // `bottom-0.75`, not `bottom-1`: the tab fills the strip's row, which ends
  // 1px above the strip's edge at its border-b, so the 3px inset keeps the
  // line 4px from the strip's top and bottom edges.
  return (
    <m.span
      aria-hidden
      initial={{ opacity: 0, scaleY: 0.45 }}
      animate={{ opacity: 1, scaleY: 1 }}
      transition={EPIC_TAB_DROP_INDICATOR_TRANSITION}
      className="absolute top-1 bottom-0.75 left-0 z-20 -translate-x-0.5 origin-center"
    >
      <DropLine
        orientation="vertical"
        glow={false}
        className="h-full"
        testId="tab-strip-drop-indicator"
      />
    </m.span>
  );
}

function TabStripEndDropIndicator(props: { readonly visible: boolean }) {
  // Same reason as TabStripDropIndicator: an exit animation would keep this
  // mounted alongside the indicator that replaced it.
  if (!props.visible) return null;
  return (
    <m.div
      initial={{ opacity: 0, scaleY: 0.45 }}
      animate={{ opacity: 1, scaleY: 1 }}
      transition={EPIC_TAB_DROP_INDICATOR_TRANSITION}
      className="my-1 origin-center self-stretch"
    >
      <DropLine
        orientation="vertical"
        glow={false}
        className="h-full"
        testId="tab-strip-drop-indicator"
      />
    </m.div>
  );
}

function renderFixedTabIcon(
  tab: EpicCanvasTileRef,
  managedCommandMonitoring: boolean,
): ReactNode {
  switch (tab.type) {
    case "git-diff":
    case "snapshot-diff":
    case "pr-diff":
      return <FileDiff className="size-3.5 shrink-0 text-muted-foreground" />;
    case "pr-detail":
      return (
        <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
      );
    case "chat-draft":
      return <ChatDraftMark draftId={tab.id} />;
    case "chat-opening":
      // The mark its chat's own tab will wear.
      return <BotMascot chatId={tab.id} appearance={null} taskId={null} />;
    case "blank":
      return <FilePlus className="size-3.5 shrink-0 text-muted-foreground" />;
    case "managed-command-output":
      return (
        <ManagedCommandMonitorIcon
          monitoring={managedCommandMonitoring}
          decorative
          className="size-3.5"
        />
      );
    case "comm-graph":
      return <CommGraphTileIcon className="size-3.5" />;
    case "bots-depth":
      return (
        <BotMessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
      );
    case "published-chat":
      return <Lock className="size-3.5 shrink-0 text-muted-foreground" />;
    case "dashboard":
      return (
        <LayoutDashboard className="size-3.5 shrink-0 text-muted-foreground" />
      );
    case "deleted-artifacts":
      return <Trash2 className="size-3.5 shrink-0 text-muted-foreground" />;
    case "agent-conversation":
      return (
        <ArrowLeftRight className="size-3.5 shrink-0 text-muted-foreground" />
      );
    case "simulator":
      return <Smartphone className="size-3.5 shrink-0 text-muted-foreground" />;
    default:
      return null;
  }
}

/**
 * Live tile icon (chat progress spinner / harness brand / static kind glyph,
 * with diff + blank fallbacks). Exported so the mobile current-tile bar
 * (`epic-canvas/mobile/mobile-current-tile-bar.tsx`) renders the identical icon
 * as the desktop tab strip instead of duplicating the dispatch.
 */
export function TabIcon(props: {
  readonly epicId: string;
  readonly tab: EpicCanvasTileRef;
  readonly titleGenerationPending: boolean;
  readonly browserPresentation: BrowserTabPresentation | null;
}): ReactNode {
  return (
    <TabIconBody
      {...props}
      chatRestingIcon={undefined}
      chatRollup={null}
      chatLiveStatusAllowed
    />
  );
}

/**
 * A chat tab's icon in the canvas strip, for any chat but a bot: its mark (the
 * chat glyph when `mark` is `undefined`), or what
 * replaces it at rest ({@link TabIcon}'s read-only lock, title spinner or
 * unreachable-host lock), never its live status, which the strip draws as
 * {@link TabItemStateDot}.
 */
function ChatTabRestingIcon(props: {
  readonly epicId: string;
  readonly tab: EpicCanvasTileRef;
  readonly titleGenerationPending: boolean;
  readonly mark: ReactNode;
}): ReactNode {
  return (
    <TabIconBody
      epicId={props.epicId}
      tab={props.tab}
      titleGenerationPending={props.titleGenerationPending}
      browserPresentation={null}
      chatRestingIcon={props.mark}
      chatRollup={null}
      chatLiveStatusAllowed={false}
    />
  );
}

const NO_CHAT_IDENTITY = { chatId: "", ownerUserId: null, hostId: null };

/**
 * The mark a chat tab wears, which decides where its state is read from: a
 * bot, a thread or an agent; `null` for a chat the task does not place and
 * for any other tab.
 */
function useChatTabMarkKind(tab: EpicCanvasTileRef): TaskChatMarkKind | null {
  const handle = useMaybeOpenEpicHandle();
  const mark = useResolvedTaskChatMark(
    handle,
    tab.type === "chat"
      ? { chatId: tab.id, ownerUserId: null, hostId: tab.hostId }
      : NO_CHAT_IDENTITY,
  );
  return tab.type === "chat" ? (mark?.kind ?? null) : null;
}

/**
 * A chat tab's state as a dot after its title, as the sidebar marks a task:
 * a bot's from its row's marks and its unread reply ({@link BotTabStateDot});
 * any other chat's from its live status, a thread's with its workers rolled
 * in. Nothing at rest.
 */
function TabItemStateDot(props: {
  readonly epicId: string;
  readonly tab: EpicArtifactRef;
  readonly kind: TaskChatMarkKind | null;
}): ReactNode {
  switch (props.kind) {
    case "bot":
      return <BotTabStateDot tile={props.tab} />;
    case "thread":
      return <ThreadTabStateDot epicId={props.epicId} tab={props.tab} />;
    case "agent":
    case null:
      return (
        <LiveChatStateDot
          epicId={props.epicId}
          tab={props.tab}
          rollup={null}
          liveStatusAllowed
        />
      );
  }
}

/**
 * A thread's dot, with its child workers rolled in, withheld when the
 * live-chat ownership, powers, session-access, remote-deletion or
 * reachability guards fail.
 */
function ThreadTabStateDot(props: {
  readonly epicId: string;
  readonly tab: EpicArtifactRef;
}): ReactNode {
  const { showsLiveStatus, rollup } = useThreadTabStatus(
    props.epicId,
    props.tab,
  );
  return (
    <LiveChatStateDot
      epicId={props.epicId}
      tab={props.tab}
      rollup={rollup}
      liveStatusAllowed={showsLiveStatus}
    />
  );
}

/** A live chat's status as a dot; none while its bound host is out of reach. */
function LiveChatStateDot(props: {
  readonly epicId: string;
  readonly tab: EpicArtifactRef;
  readonly rollup: ChatProgressRollup | null;
  readonly liveStatusAllowed: boolean;
}): ReactNode {
  const reachability = useHostReachability(props.tab.hostId);
  if (reachability.status === "unreachable") return null;
  return (
    <ChatProgressIcon
      epicId={props.epicId}
      chatId={props.tab.id}
      hostId={props.tab.hostId}
      className={undefined}
      mutedClassName="text-muted-foreground"
      testId="chat-tab-state"
      defaultIcon={null}
      rollup={props.rollup}
      liveStatusAllowed={props.liveStatusAllowed}
      presentation="dot"
    />
  );
}

/**
 * An agent's chat tab icon: the chat's live status as {@link TabIcon} draws
 * it, with the worker mark in place of the chat glyph while it is at rest.
 */
export function WorkerTabIcon(props: {
  readonly epicId: string;
  readonly tab: EpicCanvasTileRef;
  readonly titleGenerationPending: boolean;
}): ReactNode {
  return (
    <TabIconBody
      epicId={props.epicId}
      tab={props.tab}
      titleGenerationPending={props.titleGenerationPending}
      browserPresentation={null}
      chatRestingIcon={<WorkerMark className="size-3.5" />}
      chatRollup={null}
      chatLiveStatusAllowed
    />
  );
}

/**
 * A tile's icon where every chat kind shows its live status (the phone's last
 * open tile): a working, needs-you or read-only chat shows that, and at rest a
 * chat wears its mark, a bot its mascot and a thread or an agent its mark;
 * any other tile its tab's icon.
 */
export function TileStatusIcon(props: {
  readonly epicId: string;
  readonly tab: EpicCanvasTileRef;
  readonly titleGenerationPending: boolean;
}): ReactNode {
  const chat = tileChatIdentity(props.tab);
  return (
    <TabIconBody
      epicId={props.epicId}
      tab={props.tab}
      titleGenerationPending={props.titleGenerationPending}
      browserPresentation={null}
      chatRestingIcon={
        chat === null ? undefined : (
          <TaskChatMark
            chat={chat}
            tile={props.tab}
            className="size-3.5"
            fallback={<StaticEpicNodeIcon type="chat" className="size-3.5" />}
          />
        )
      }
      chatRollup={null}
      chatLiveStatusAllowed
    />
  );
}

function TabIconBody(props: {
  readonly epicId: string;
  readonly tab: EpicCanvasTileRef;
  readonly titleGenerationPending: boolean;
  readonly browserPresentation: BrowserTabPresentation | null;
  /** A chat tab's icon at rest; `undefined` is the chat glyph. */
  readonly chatRestingIcon: ReactNode | undefined;
  /** Optional rolled-up status from child workers of a live chat tab. */
  readonly chatRollup: ChatProgressRollup | null;
  /** Whether live running and notification indicators may render on chat tabs. */
  readonly chatLiveStatusAllowed: boolean;
}): ReactNode {
  // Unconditional so hook order holds across tab kinds; the placeholder
  // answers "reachable", which keeps every non-chat tab on its normal glyph.
  const boundHostReachability = useHostReachability(
    props.tab.type === "chat" ? props.tab.hostId : UNKNOWN_HOST_PLACEHOLDER,
  );
  // Same live lookup the title already runs (`useEpicTabDisplayTitle`), so the
  // glyph and the name in one tab can never disagree about whether the shell is
  // watching. Unconditional for hook order; an empty id resolves to null.
  const managedCommand = useManagedCommandOnHost({
    epicId: props.epicId,
    // Scoped to the tab's own bound host: a clone's tab must never wear the
    // source host's shell (same rule the card's presence follows).
    hostId: isManagedCommandOutputTileRef(props.tab) ? props.tab.hostId : "",
    commandId: isManagedCommandOutputTileRef(props.tab) ? props.tab.id : "",
  });
  if (props.tab.type === "browser-session") {
    return (
      <BrowserTabAttentionIcon
        epicId={props.epicId}
        tab={props.tab}
        presentation={props.browserPresentation}
      />
    );
  }
  const fixedIcon = renderFixedTabIcon(
    props.tab,
    managedCommand?.monitoring === true,
  );
  if (fixedIcon !== null) return fixedIcon;
  if (!isEpicNodeTileRef(props.tab)) return null;
  // A live chat tab whose bound host is unreachable renders the published
  // copy (see tab-group-view's fallback), so its strip icon must say the same
  // thing the surface does: locked, not steerable, exactly like a copy tab.
  // Flips back to the chat glyph reactively when the host returns.
  if (
    props.tab.type === "chat" &&
    boundHostReachability.status === "unreachable"
  ) {
    return (
      <Lock
        className="size-3.5 shrink-0 text-muted-foreground"
        data-testid={`tab-live-chat-lock-${props.tab.instanceId}`}
      />
    );
  }
  // Title generation is the idle default for chat tabs only - threaded into
  // ChatProgressIcon so running / notification / read-only semantics win
  // (mirrors global TabLeadingIcon). Non-chat tabs never subscribe to the
  // indicator store from this component.
  const defaultIcon =
    props.tab.type === "chat" && props.titleGenerationPending ? (
      <AgentSpinningDots
        className="size-3.5"
        testId={`tab-title-generating-${props.tab.instanceId}`}
        variant="dots2"
        tone="muted"
      />
    ) : (
      props.chatRestingIcon
    );
  return (
    <EpicNodeTabIcon
      node={props.tab}
      epicId={props.epicId}
      variant="live"
      className="size-3.5 shrink-0"
      defaultIcon={defaultIcon}
      chatRollup={props.chatRollup}
      chatLiveStatusAllowed={props.chatLiveStatusAllowed}
    />
  );
}

function BrowserTabAttentionIcon(props: {
  readonly epicId: string;
  readonly tab: Extract<EpicCanvasTileRef, { type: "browser-session" }>;
  readonly presentation: BrowserTabPresentation | null;
}): ReactNode {
  const attention = useBrowserAttention({
    epicId: props.epicId,
    hostId: props.tab.hostId,
    sessionId: props.tab.sessionId,
    tabId: props.tab.tabId,
  });
  if (attention) {
    const tone = NOTIFICATION_STATUS_TONES.browser;
    return (
      <TooltipWrapper
        label={tone.title}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <tone.Icon
          className={cn("size-3.5", tone.className)}
          aria-label={tone.title}
          data-testid="browser-tab-attention"
        />
      </TooltipWrapper>
    );
  }
  return (
    <BrowserFavicon
      isolated={props.presentation?.isolated ?? false}
      className="size-3.5"
    />
  );
}

function tabItemClass(isActive: boolean) {
  return cn(
    "group relative flex shrink-0 cursor-pointer items-center gap-1.5 border-r border-canvas-border/70 px-3 pt-px text-ui-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    "transition-[background-color,color] duration-300 ease-spring",
    "active:scale-97",
    // Foreground alphas, as the task list's rows: a task's ground is
    // the card tone, which a token fill can equal in a palette.
    isActive && "bg-foreground/8 text-canvas-foreground",
    !isActive &&
      "text-muted-foreground hover:bg-foreground/5 hover:text-foreground/90",
  );
}

function stripClass(taskPane: boolean) {
  return cn(
    "relative flex shrink-0 items-stretch border-b border-canvas-border/70 bg-canvas",
    taskPane ? "h-10" : "h-9",
  );
}

// Both versions of the strip lay out before paint. On a handoff the user
// may have scrolled away from the selection or focused a different tab.
function useStripPosition(
  root: { readonly current: HTMLDivElement | null },
  id: string,
  active: string | null,
  element: (key: string) => HTMLElement | undefined,
) {
  const strips = useContext(ScopeContext)?.strips;
  useLayoutEffect(() => {
    const strip = root.current;
    const row = strip?.querySelector('[data-testid="tab-strip-end"]');
    if (!strip || !row) return;
    const saved = strips?.get(id);
    if (saved?.active === active) {
      row.scrollLeft = saved.offset;
      if (saved.focused && document.activeElement === document.body) {
        const tab = element(saved.focused);
        const control = saved.close
          ? tab?.querySelector<HTMLButtonElement>("[data-tab-close]")
          : tab;
        control?.focus({ preventScroll: true });
      }
    } else if (active)
      element(active)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return () => {
      const focused = strip.contains(document.activeElement)
        ? document.activeElement
            ?.closest("[data-tab-id]")
            ?.getAttribute("data-tab-id")
        : null;
      strips?.set(id, {
        offset: row.scrollLeft,
        active,
        focused: focused ?? null,
        close: document.activeElement?.hasAttribute("data-tab-close") === true,
      });
    };
  }, [strips, id, active, element, root]);
}

interface SavedStripProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly groupId: string;
  readonly taskPane: boolean;
  readonly active: string | null;
  readonly engaged: boolean;
  readonly preview: string | null;
  readonly tabs: readonly EpicCanvasTileRef[];
  readonly onSelect: (id: string) => void;
  readonly onClose: (id: string) => void;
  readonly onSplit: TabStripProps["onSplit"];
  readonly onCloseGroup: TabStripProps["onCloseGroup"];
  readonly onOpenTaskPanel: (() => void) | null | undefined;
}

function SavedTab(props: {
  readonly strip: SavedStripProps;
  readonly tab: EpicCanvasTileRef;
  readonly index: number;
  readonly setTabRef: (id: string) => (el: HTMLElement | null) => void;
}) {
  const { strip, tab, index } = props;
  const { icon, title, bot } = useSavedTileLabel(strip.epicId, tab);
  const active = strip.active === tab.instanceId;
  const select = () => strip.onSelect(tab.instanceId);
  const close = () => strip.onClose(tab.instanceId);
  return (
    <div
      ref={props.setTabRef(tab.instanceId)}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-testid={`tab-item-${tab.instanceId}`}
      data-tab-id={tab.instanceId}
      data-active={active}
      data-saved-tab=""
      className={tabItemClass(active)}
      onClick={select}
      onKeyDown={(event) => {
        if (
          event.target === event.currentTarget &&
          (event.key === "Enter" || event.key === " ")
        ) {
          event.preventDefault();
          select();
        }
      }}
      onAuxClick={(event) => {
        if (event.button === 1) close();
      }}
    >
      {active && strip.engaged ? (
        <DropLine
          orientation="horizontal"
          glow={false}
          className="absolute inset-x-0 top-0 origin-left"
          testId="tab-active-accent"
        />
      ) : null}
      {icon ?? renderFixedTabIcon(tab, false)}
      <TabItemLabelSlot
        displayTitle={title}
        isArchived={false}
        tooltipContent={title}
        inputProps={null}
        isActive={active}
        isEditing={false}
        isPreview={strip.preview === tab.instanceId}
        leaderBadge={null}
        pinClose={active}
        taskPane={strip.taskPane}
        bot={bot ? "saved" : null}
        onClose={(event) => {
          event.stopPropagation();
          close();
        }}
        tabInstanceId={tab.instanceId}
        tabIndex={index}
        stateDot={tab.type === "chat" ? <span /> : null}
      />
    </div>
  );
}

/** A saved tab has no session, title writer or drag registrations. */
export function SavedTabStrip(props: SavedStripProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { setTabRef, getTabElement } = useTabElementRegistry();
  useStripPosition(ref, props.groupId, props.active, getTabElement);
  const wheel = useHorizontalWheelScroll();
  return (
    <div
      ref={ref}
      className={stripClass(props.taskPane)}
      data-testid="tab-strip"
      data-group-id={props.groupId}
      data-view-tab-id={props.tabId}
    >
      <div className="relative flex min-w-0 flex-1 items-stretch">
        <div
          data-testid="tab-strip-end"
          onWheel={wheel}
          className="no-scrollbar flex min-w-0 flex-1 touch-pan-x items-stretch overflow-x-auto overscroll-x-contain"
        >
          {props.tabs.map((tab, index) => (
            <div
              key={tab.instanceId}
              className="relative flex shrink-0 items-stretch"
            >
              <SavedTab
                tab={tab}
                index={index}
                strip={props}
                setTabRef={setTabRef}
              />
            </div>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5 bg-canvas px-1">
        <TabStripTools
          groupId={props.groupId}
          onSplit={props.onSplit}
          onCloseGroup={props.onCloseGroup}
          onOpenTaskPanel={props.onOpenTaskPanel}
        />
      </div>
    </div>
  );
}
