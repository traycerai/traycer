import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useSidebarReparentBlocked } from "@/components/epic-canvas/dnd/sidebar-agent-reparent-route";
import { useNavigatorResourceMetrics } from "@/hooks/resources/use-navigator-resource-metrics";
import { useSidebarCopyIdMenuEntry } from "@/components/epic-canvas/sidebar/use-sidebar-copy-id-menu-entry";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";
/**
 * Chat tree body for the sidebar. Renders the tree of chat nodes
 * with expansion, rename, delete, and drag-drop behaviors.
 */
import { useDraggable, type DraggableSyntheticListeners } from "@dnd-kit/core";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import type { RoleClaim } from "@traycer/protocol/persistence/epic/role-claims";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { v4 as uuidv4 } from "uuid";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import {
  SharedTaskCollaboratorsContext,
  SharedTaskHostsContext,
  type SharedTaskCollaborators,
  type SharedTaskHosts,
} from "@/hooks/epic/task-shared-reads-context";
import {
  HostDirectoryReadingContext,
  useHostDirectoryReading,
} from "@/hooks/host/use-host-directory-reading";
import {
  AgentRolesEnabledContext,
  useAgentRolesEnabled,
} from "@/hooks/runner/use-runner-feature-settings-query";
import {
  TaskHostReachContext,
  useOwnerHostNotReachable,
} from "@/hooks/epic/use-task-host-reach";
import { AgentPowersMark } from "@/components/epic-canvas/sidebar/agent-powers-mark";
import { useAgentPowersMark } from "@/components/epic-canvas/sidebar/use-agent-powers-mark";
import {
  AgentReachHoverLine,
  AgentReachRowMark,
} from "@/components/epic-canvas/sidebar/agent-reach-mark";
import {
  otherPrincipalHostIds,
  TASK_HOST_UNREACHABLE_LINE,
} from "@/components/epic-canvas/sidebar/task-host-groups-model";
import { useHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { useOwnerSandboxOpensLive } from "@/hooks/chats/use-owner-sandbox-opens-live";
import {
  TaskHostsViewContext,
  useChatSandboxRowLine,
} from "@/hooks/sandboxes/use-chat-sandbox-row-line";
import { prepareAgentDelete } from "@/lib/epics/prepare-agent-delete";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { chatOpensPublishedCopy } from "@/lib/chats/chat-open-tile-ref";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import {
  useEpicArchiveChat,
  useEpicDeleteChat,
  useEpicRenameChat,
} from "@/hooks/epic/use-epic-chat-mutations";
import {
  useChatArchiveSupported,
  SET_CHAT_ARCHIVED_METHOD,
} from "@/hooks/epic/use-chat-archive-support";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { useChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { useBotRowDeleteReason } from "@/hooks/epic/use-bot-delete-refusal";
import { botDeleteBlock } from "@/lib/task-bots/bot-delete-guard";
import { beginBotsDelete, settleBotDelete } from "@/lib/task-bots/bot-leaving";
import { leavingBotIds } from "@/stores/task-bots/bot-leaving-store";
import {
  CHAT_NOT_ADOPTED_COPY,
  type ChatWriteRoute,
} from "@/stores/epics/open-epic/chat-write-routing";
import {
  useCloudChatVisibilitySupport,
  type CloudChatVisibilitySupport,
} from "@/hooks/epic/use-chat-sharing-support";
import { useEpicSetCloudChatVisibility } from "@/hooks/epic/use-epic-chat-visibility-mutations";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useChatSharingInFlight } from "@/lib/chats/chat-sharing-inflight";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import {
  EPIC_NODE_ICONS,
  EPIC_NODE_SENTENCE_NOUNS,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";
import {
  describeTreeDeleteDisclosure,
  selectNestedAgentsKnown,
  type TreeDeleteDisclosure,
} from "@/lib/epic-tree-cascade";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { cn } from "@/lib/utils";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { NavigatorResourceHotspotChip } from "@/components/resources/resource-usage-chip";
import type { ResourceOwnerKindWire } from "@traycer/protocol/host/resources/subscribe";
import { ChatProgressIcon } from "@/components/chat/chat-progress-icon";
import { ChatIndicatorScopesProvider } from "@/components/notifications/chat-indicator-host-scopes";
import { useChatIndicatorHostScopes } from "@/components/notifications/use-chat-indicator-host-scopes";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import {
  useNotificationIndicatorsSelector,
  useSurfaceNotificationIndicatorState,
} from "@/components/notifications/notification-indicator-context";
import {
  APPROVAL_TONE,
  attentionTone,
  DONE_TONE,
  FAILURE_TONE,
  FORK_TONE,
  INTERVIEW_TONE,
  terminalFailureTone,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import {
  notificationIndicatorStateOf,
  selectUnreadLocalFailures,
  type UnreadLocalFailures,
  type NotificationIndicatorState,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import type {
  EpicTreeNodeType,
  TreeSlice,
} from "@/stores/epics/open-epic/types";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { AgentDeleteConfirmDialog } from "@/components/epic-canvas/sidebar/agent-delete-confirm-dialog";
import { ContextMenuContent } from "@/components/ui/context-menu";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
} from "@/components/ui/sidebar";
import { LazySidebarTooltipWrapper } from "@/components/epic-canvas/sidebar/lazy-sidebar-hover";
import { CHAT_PENDING_MOVE_LINE } from "@/lib/chats/chat-pending-move-copy";
import { isChatPendingMove } from "@/stores/epics/open-epic/projection-helpers";
import { TreeChevronSpacer } from "@/components/ui/tree-chevron";
import { NodeChevron } from "@/components/epic-canvas/sidebar/tree-node-chevron";
import {
  CHAT_ARCHIVE_VISIBILITY,
  EMPTY_CHAT_FILTER,
  isChatFilterActive,
  matchesChatOwnershipFilter,
  useAcknowledgedRootCreatePending,
  useActiveLeftPanelId,
  useChatArchiveVisibility,
  useChatFilter,
  useChatSort,
  useLocalRootCreatePending,
  type ChatArchiveVisibility,
  type ChatFilter,
  type RootCreatePanelId,
} from "@/stores/epics/left-panel-store";
import {
  DEFAULT_SORT_MODE,
  isDefaultSort,
  makeNodeComparator,
  sortNodeIdsWithClock,
  type NodeComparator,
  type NodeSortClock,
  type SortableNode,
} from "@/lib/epic-sort";
import {
  useActiveEpicArtifactId,
  useEpicCanvasStore,
  useIsActiveEpicArtifact,
} from "@/stores/epics/canvas/store";
import {
  isOpenableEpicNodeKind,
  type OpenableEpicNodeKind,
} from "@/stores/epics/canvas/types";
import {
  useEpicSidebarEffectiveExpanded,
  useEpicSidebarExpansionStore,
} from "@/stores/epics/epic-sidebar-expansion-store";
import { useSidebarNodeRevealRequest } from "@/stores/epics/sidebar-node-reveal-store";
import {
  useAncestorIds,
  useEpicAgentRoleClaims,
  useEpicAgentActivityTiers,
  type AgentActivityTier,
  useEpicChatIds,
  useEpicChatRecordListAuthoritative,
  useEpicChatPublicationRedirectRevision,
  useEpicChatPublicationRedirectRevisionSupported,
  useEpicChatRecordListFailed,
  useEpicChatIdsNamedByCloudRows,
  useEpicChatPendingMove,
  useEpicConnectionStatus,
  useEpicNodeArchived,
  useEpicNodeUpdatedAt,
  useEpicChatHarnessId,
  useEpicNodeHostId,
  useEpicNodeHostIds,
  useEpicNodeOwnerUserId,
  useEpicNodeOwnerKind,
  useEpicPermissionRole,
  useEpicTreeIndex,
} from "@/lib/epic-selectors";
import { EpicSidebarCloudChatRow } from "@/components/epic-canvas/sidebar/epic-sidebar-cloud-chat-row";
import {
  isCloudChatListSettled,
  useCloudChatList,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  publicationTargetMap,
  useChatPublicationTargets,
} from "@/hooks/chats/use-chat-publication-targets";
import {
  chatListLastActiveAtByKey,
  chatRowLastActiveAt,
  indexOwnCloudChatsByLocalId,
  localChatLastActiveAtById,
  mergeChatListEntries,
  selectUnfoldedCloudChats,
  cloudChatBranchKeys,
  cloudChatSortable,
  nestCloudChats,
  type UnifiedCloudChatEntry,
} from "@/lib/chats/unified-chat-list";
import {
  decideChatSharingMenuEntry,
  shouldShowSharedWithTaskIndicator,
  SHARED_WITH_TASK_TOOLTIP,
  taskHasCollaborators,
  type ChatSharingMenuDecision,
} from "@/lib/chats/chat-sharing-ux";
import { AgentRoleBadges } from "./agent-role-badges";
import { AgentHoverTooltip } from "@/components/epic-canvas/sidebar/agent-hover-tooltip";
import { ChatRowStartedBy } from "@/components/epic-canvas/sidebar/chat-row-started-by";
import { useTeamChatRowStarter } from "@/hooks/chats/use-team-chat-row-starter";
import {
  HOVER_CARD_OPEN_DELAY_MS,
  HoverCardGroup,
} from "@/components/ui/hover-card";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  Archive,
  ArchiveRestore,
  Check,
  MessagesSquare,
  Lock,
  Pencil,
  Plus,
  SearchX,
  Trash2,
  Users,
} from "lucide-react";
import {
  createContext,
  memo,
  use,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { shallow } from "zustand/shallow";
import {
  BASE_PAD_LEFT,
  EMPTY_PENDING_LIST,
  EMPTY_PRE_ACK_LIST,
  ARCHIVED_ROW_CLASS,
  INDENT_PX,
  SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
  chatRowClassName,
  rowControlSize,
  rowSecondControlClass,
  useNodeIconDisplay,
  useTreeRowMotion,
} from "./epic-sidebar-tree-shared";
import { ChatRowLeadingIconSlot, ChatRowView } from "./chat-row-view";
import {
  applyVisibleFilter,
  isFilteredTreeEmpty,
  isTypeToFilterEditableTarget,
  isTypeToFilterKey,
  mergeForcedExpanded,
  SidebarFilterVisibilityContext,
  SidebarSortClockContext,
  SidebarSortContext,
  useSidebarVisibleIds,
} from "./epic-sidebar-filter";
import {
  type ChatTreeChildPlacement,
  type ChatTreePendingRootInput,
  type ChatTreeRow,
  flattenBotsTreeRows,
  flattenChatTreeRows,
  PENDING_ACKNOWLEDGED_ROOT_KEY,
  PENDING_LOCAL_ROOT_KEY,
  pendingCreateRowKey,
  pendingPreAckRowKey,
  placeCloudEntries,
} from "./chat-tree-rows";
import { useStableChatTreeRowModel } from "./use-chat-tree-row-model";
import {
  ChatTreeBotsLayoutContext,
  ChatTreeFailedIdsContext,
  type ChatTreeBotsLayout,
} from "./chat-tree-bots-layout";
import { SideTabFailedChip } from "@/components/layout/tabs/side-strip/side-tab-failed-chip";
import {
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { PROVIDER_ICON_CONFIG } from "@/components/home/data/harness-icon-map";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { ChatTreeVirtualList } from "./chat-tree-virtual-list";
import { useVirtualRowPin } from "./virtual-row-pins";
import {
  CHATS_TREE_FILTER,
  collectVisibleSidebarTreeIds,
  combineSidebarVisibleIds,
  revealArchiveHiddenIds,
  sidebarTreeRootIds,
  useMaybeSidebarBulkSelection,
} from "./epic-sidebar-selection";
import {
  chatDescendantKind,
  chatDescendantStatusRollup,
  chatStatusRollupWords,
  useChatArchiveHiddenIds,
  type ChatDescendantStatusKind,
  type ChatDescendantStatusRollup,
} from "./use-chat-archive-hidden-ids";
import {
  CHAT_FILTER_EMPTY_DESCRIPTION,
  chatSearchEmptyStateDescription,
  FILTERED_EMPTY_TITLE,
  useChatFilterMatchIds,
} from "./epic-sidebar-panel-filters";
import {
  getSidebarNodeDragId,
  getPaneScopedDndId,
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { SidebarReparentRowDropWrapper } from "@/components/epic-canvas/sidebar/sidebar-reparent-row-drop-wrapper";
import { SidebarPanelEmptyState } from "@/components/epic-canvas/sidebar/sidebar-panel-empty-state";
import { ChatSearchHeaderInput } from "@/components/epic-canvas/sidebar/epic-sidebar-chat-search";
import type { ChatTreeMessageHits } from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits-state";
import {
  chatSearchMatchIds,
  expandMatchesToVisibleIds,
  filterCloudChatsBySearch,
  intersectMatchIds,
} from "@/components/epic-canvas/sidebar/chat-search-fuzzy";
import {
  usePanelHeaderSearchOpen,
  usePanelHeaderSearchQuery,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicChatRecordHead } from "@/hooks/chats/use-epic-chat-record-head";
import type { ChatRecordHeadStamp } from "@traycer/protocol/host/epic/chat-records";
import {
  SidebarContextMenuItems,
  type SidebarRowMenuEntry,
} from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { SidebarRowMoreMenu } from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { chatActivityIndicator } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { IndicatorRunningKind } from "@/components/notifications/notification-indicator-icon";
import { useEpicStore } from "@/hooks/use-epic-store";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  type ChatTreeSurface,
  useChatTreeSurface,
  useRevealRowControls,
} from "@/components/epic-canvas/sidebar/chat-tree-surface";
import { useChatRowOpenRef } from "@/components/epic-canvas/sidebar/use-chat-row-open-ref";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  chatTitleKindIn,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import { statedChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { displayTitle } from "@/lib/display-title";
import { useActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import {
  useChatTreeView,
  useChatTreeViewStore,
} from "@/stores/epics/chat-tree-view-store";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import {
  chatIsWorking,
  chatTreeBots,
  chatTreeFrontOf,
  shownTreeBot,
} from "./chat-tree-bot-scope";
import { ChatTreeFilterBar } from "./chat-tree-filter-bar";

interface ChatTreePanelBodyProps {
  readonly epicId: string;
  readonly tabId: string;
  /**
   * The message-hit section that follows this tree, built by the mount point
   * and placed here so it lands inside the tree's own scroll container, right
   * under the rows rather than pinned to the bottom of the panel. It stays a
   * SIBLING of `role="tree"` - a hit is not a row of this tree.
   *
   * Its `state` is also the one thing the tree needs from it: whether the
   * search matched anything down there, which decides what this panel's empty
   * state may still claim. Passed rather than read here so the request is made
   * once - see `useEpicSidebarMessageHits`.
   */
  readonly messageHits: ChatTreeMessageHits;
}

interface SidebarChatSharingValue {
  readonly visibilitySupport: CloudChatVisibilitySupport;
  readonly ownCloudChatByLocalId: ReadonlyMap<string, CloudChatSummary>;
  readonly hasCollaborators: boolean;
}

const EMPTY_OWN_CLOUD_CHATS: ReadonlyMap<string, CloudChatSummary> = new Map();

/**
 * Per-chat sharing facts that are identical for every row (capability, the
 * fold of local ids onto cloud rows, whether this task has an audience).
 * Resolved once in `ChatTreePanelBody` and read by the rows.
 */
const SidebarChatSharingContext = createContext<SidebarChatSharingValue>({
  visibilitySupport: "hidden",
  ownCloudChatByLocalId: EMPTY_OWN_CLOUD_CHATS,
  hasCollaborators: false,
});

/** Frozen so an absent cloud list does not re-run the fold every render. */
const EMPTY_CLOUD_CHATS: readonly CloudChatSummary[] = [];

const EMPTY_SELECTED_IDS: ReadonlySet<string> = new Set<string>();
const noopToggleSelection = (_id: string): void => undefined;
const noopRowAction = (): void => undefined;

function archiveEmptyStateCopy(
  visibility: ChatArchiveVisibility,
  canArchive: boolean,
): { readonly title: string; readonly description: string | null } {
  if (visibility === CHAT_ARCHIVE_VISIBILITY.Archived) {
    return {
      title: "No archived workers match this view.",
      description: canArchive
        ? 'Choose "Unarchived only" or "All workers" under Show.'
        : null,
    };
  }
  return {
    title: "Every worker here is archived.",
    description: canArchive
      ? 'Choose "Archived only" or "All workers" under Show.'
      : null,
  };
}

/**
 * One shared urgency ladder for a collapsed parent's icon slot: the parent's
 * own status tier and the hidden descendants' highest tier are ranked on it,
 * and the higher one owns the slot (ties go to the parent, so solid always
 * beats muted). Mirrors the order `NotificationIndicatorIcon` resolves a
 * single chat's simultaneous states.
 *
 * `running` (an agent turn) outranks `background` (a `run_in_background` task
 * / subagent / Monitor / scheduled wakeup keeping a session non-idle while the
 * agent itself is idle), matching the turn-over-background precedence the
 * per-chat indicator already uses. Both still outrank `done`, so any live work
 * beats a finished-but-unread one. A terminal failure is deliberately the
 * lowest notable tier: Done remains the stronger task-level signal.
 */
const CHAT_STATUS_RANKS: Record<ChatDescendantStatusKind, number> = {
  failure: 8,
  fork: 7,
  interview: 6,
  approval: 5,
  running: 4,
  background: 3,
  done: 2,
  "terminal-failure": 1,
};

const EMPTY_CHAT_DESCENDANT_IDS: ReadonlyArray<string> = [];

/**
 * Collects the chat descendants of `nodeId` so a collapsed
 * parent can roll their statuses up without mounting the child rows. Mirrors
 * the artifact tree's `collectDescendantArtifactEntries`: filter-hidden
 * subtrees are skipped along with their children (the rollup must never point
 * at a row the user cannot reach by expanding) and the walk is cycle-guarded
 * via `visited`.
 */
function collectDescendantChatIds(
  nodeId: string,
  tree: TreeSlice,
  visibleIds: ReadonlySet<string> | null,
): ReadonlyArray<string> {
  const rootChildren = Object.hasOwn(tree.childrenByParent, nodeId)
    ? tree.childrenByParent[nodeId]
    : null;
  if (rootChildren === null || rootChildren.length === 0) {
    return EMPTY_CHAT_DESCENDANT_IDS;
  }
  const descendantIds: string[] = [];
  const visited = new Set<string>([nodeId]);
  const stack = [...rootChildren];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || visited.has(id)) continue;
    visited.add(id);
    if (visibleIds !== null && !visibleIds.has(id)) continue;
    if (!Object.hasOwn(tree.nodeById, id)) continue;
    const node = tree.nodeById[id];
    if (CHATS_TREE_FILTER(node.type)) descendantIds.push(id);
    if (Object.hasOwn(tree.childrenByParent, id)) {
      for (const childId of tree.childrenByParent[id]) stack.push(childId);
    }
  }
  if (descendantIds.length === 0) {
    return EMPTY_CHAT_DESCENDANT_IDS;
  }
  return descendantIds;
}

/**
 * Rollup over a collapsed parent's hidden chat descendants, or `null` when
 * there are none or none has a notable status. Each descendant is classified
 * once, under its own highest tier - the per-chat attention precedence goes
 * through the shared `attentionTone`, so failure > interview > approval lives
 * in exactly one place. Only
 * mounted inside `ChatRowLeadingIconWithNestedRollup` (rendered solely for
 * collapsed parents), so leaves and expanded rows carry none of these
 * subscriptions; the shallow-compared flat result lets Zustand bail re-renders
 * whose rollup did not change.
 */
function useChatDescendantStatus(args: {
  readonly epicId: string;
  readonly nodeId: string;
}): ChatDescendantStatusRollup | null {
  const { epicId, nodeId } = args;
  const visibleIds = useSidebarVisibleIds();
  // Subscribed to this row's descendant IDS, not to the whole `tree` slice.
  // The slice re-mints on any record change (the host stamps `updatedAt` per
  // body write and `TreeNode` carries it), and this hook runs once per chat
  // row, so reading the slice re-rendered every row on every stamp. The ids are
  // strings, so a shallow compare bails exactly when this row's descendant set
  // is unchanged - which a stamp never alters.
  //
  // `useShallow` is required, not decorative: a deriving selector returns a
  // fresh array each call, so without it `useSyncExternalStore` sees a change
  // on every notification and loops. See `epic-sidebar-filter.ts`.
  const descendants = useEpicStore(
    useShallow((state: OpenEpicState) =>
      collectDescendantChatIds(nodeId, state.tree, visibleIds),
    ),
  );
  const descendantHostIds = useEpicNodeHostIds(descendants);
  const activityTiers = useEpicAgentActivityTiers();
  // The descendants' unread app-local failures alone, each answer a shared
  // object, so the shallow compare holds unless one of them changes.
  const localFailures = useAppLocalNotificationsStore(
    useShallow((state): ReadonlyArray<UnreadLocalFailures> =>
      descendants.map((chatId, index) =>
        selectUnreadLocalFailures(
          state,
          { epicId, chatId },
          descendantHostIds[index] ?? null,
        ),
      ),
    ),
  );
  const selectRollup = useCallback(
    (
      indicators: SurfaceNotificationIndicators,
    ): ChatDescendantStatusRollup | null => {
      if (descendants === EMPTY_CHAT_DESCENDANT_IDS) return null;
      return chatDescendantStatusRollup(
        descendants.map((chatId, index) =>
          chatDescendantKind(
            notificationIndicatorStateOf(
              localFailures[index],
              { epicId, chatId },
              descendantHostIds[index] ?? null,
              indicators,
            ),
            activityTiers.get(chatId),
          ),
        ),
      );
    },
    [activityTiers, descendantHostIds, descendants, epicId, localFailures],
  );
  return useNotificationIndicatorsSelector(selectRollup, shallow);
}

function usePanelRootIds(
  panelId: RootCreatePanelId,
  comparator: NodeComparator | null,
): ReadonlyArray<string> {
  const tree = useEpicTreeIndex();
  return useMemo(() => {
    if (panelId === "artifacts") {
      return [];
    }
    // Roots = chats that have no parent in the rendered tree, read off the
    // projector's `rootIds` so they follow the chosen sort key - consistent
    // with how nested children render off `childrenByParent`. Child
    // agents (spawned via `agent.create`, which sets the new agent's
    // `parentId` to its sender) are nested through `useChildIds` off
    // `childrenByParent` and are absent from `rootIds`, so they correctly
    // never appear here.
    // No clock HERE, deliberately, and not an oversight: these roots are not
    // the rendered order. `mergeChatListEntries` re-orders them downstream
    // against `chatListLastActiveAtByKey` - the same clock re-keyed for the
    // interleave with the cloud-only rows - so the panel's rows already
    // follow a publication, and clocking here would only move where that is
    // decided. The picker, which has no interleave to run, clocks its own
    // roots instead.
    //
    // The one other consumer, the `selectableIds` walk below, re-sorts these
    // roots with the clock itself before traversing, so the bulk-selection
    // order follows a publication the same way the rendered rows do.
    return sidebarTreeRootIds({
      tree,
      treeFilter: CHATS_TREE_FILTER,
      comparator,
      clock: null,
    });
  }, [panelId, tree, comparator]);
}

/**
 * Whether a cloud row survives the archive filter.
 *
 * The row carries its own `isArchived`, so this is the same question the local
 * tree answers from `archiveHiddenIds` - just asked of a row that is not in the
 * tree to be hidden from.
 */
function cloudRowMatchesArchiveVisibility(
  chat: CloudChatSummary,
  visibility: ChatArchiveVisibility,
): boolean {
  if (visibility === CHAT_ARCHIVE_VISIBILITY.All) return true;
  return visibility === CHAT_ARCHIVE_VISIBILITY.Archived
    ? chat.isArchived
    : !chat.isArchived;
}

function cloudRowMatchesOwnershipFilter(
  chat: CloudChatSummary,
  filter: ChatFilter,
): boolean {
  return matchesChatOwnershipFilter(chat.isOwnedByViewer, filter.ownership);
}

export function ChatTreePanelBody(props: ChatTreePanelBodyProps) {
  const tree = useEpicTreeIndex();
  const botsLayout = use(ChatTreeBotsLayoutContext);
  // The Bots panel offers no ownership filter: its workers sit under their
  // bots, teammates' under teammates' bots.
  const storedFilterMatchIds = useChatFilterMatchIds(props.epicId);
  const filterMatchIds = botsLayout === null ? storedFilterMatchIds : null;
  const filterVisibleIds = useMemo(
    () => expandMatchesToVisibleIds(filterMatchIds, tree.nodeById),
    [filterMatchIds, tree],
  );
  // Include archived chats so their indicators can reveal them.
  const indicatorChatIds = useMemo(
    () =>
      Object.keys(tree.nodeById)
        .filter(
          (id) =>
            CHATS_TREE_FILTER(tree.nodeById[id].type) &&
            (filterVisibleIds === null || filterVisibleIds.has(id)),
        )
        .sort(),
    [tree, filterVisibleIds],
  );
  // Mixed-mode requests need each chat's owning epic for the local partition.
  const chatEpicIds = useMemo(
    () =>
      Object.fromEntries(
        indicatorChatIds.map((chatId) => [chatId, props.epicId]),
      ),
    [indicatorChatIds, props.epicId],
  );
  const epicSessionHostId = useEpicSessionHostId();
  const hostIds = useEpicNodeHostIds(indicatorChatIds);
  const scopes = useMemo(
    () =>
      chatIndicatorHostScopes(
        indicatorChatIds.map((chatId, index) => ({
          chatId,
          hostId:
            hostIds[index] ?? epicSessionHostId ?? UNKNOWN_HOST_PLACEHOLDER,
        })),
      ),
    [indicatorChatIds, hostIds, epicSessionHostId],
  );
  const value = useChatIndicatorHostScopes({
    freshnessMode: "base",
    scopes,
    chatEpicIds,
  });
  // The body reads only lit flags, so a count-only change stops here.
  const selectedLitChats = useMemo(
    () => selectLitChats(value.indicators),
    [value.indicators],
  );
  const litChats = useStableValue(selectedLitChats, sameLitChats);
  // The chats "Working" keeps, from the same two sources each row's status
  // icon reads; compared by value, so a count-only change stops here.
  const activityTiers = useEpicAgentActivityTiers();
  const selectedWorkingIds = useMemo(
    () =>
      new Set(
        indicatorChatIds.filter((chatId, index) =>
          chatIsWorking(
            notificationIndicatorStateOf(
              NO_LOCAL_FAILURES,
              { epicId: props.epicId, chatId },
              hostIds[index] ?? null,
              value.indicators,
            ),
            activityTiers.get(chatId),
          ),
        ),
      ),
    [activityTiers, hostIds, indicatorChatIds, props.epicId, value.indicators],
  );
  const workingIds = useStableValue(selectedWorkingIds, sameIdSet);
  return (
    <ChatIndicatorScopesProvider value={value}>
      <MemoChatTreePanelBody
        {...props}
        indicatorChatIds={indicatorChatIds}
        epicSessionHostId={epicSessionHostId}
        litChats={litChats}
        workingIds={workingIds}
        filterMatchIds={filterMatchIds}
        filterVisibleIds={filterVisibleIds}
      />
    </ChatIndicatorScopesProvider>
  );
}

// Panel body composes sort/filter/expansion/selection/pending-create hooks in
// a stable order; child row complexity is isolated below.
// eslint-disable-next-line complexity
const MemoChatTreePanelBody = memo(function ChatTreePanelBodyContent(
  props: ChatTreePanelBodyProps & {
    readonly indicatorChatIds: readonly string[];
    readonly epicSessionHostId: string | null;
    readonly litChats: ChatIndicatorRecords;
    /** The chats that work or wait on the person. */
    readonly workingIds: ReadonlySet<string>;
    readonly filterMatchIds: ReadonlySet<string> | null;
    readonly filterVisibleIds: ReadonlySet<string> | null;
  },
) {
  const { epicId, messageHits, tabId, indicatorChatIds, epicSessionHostId } =
    props;
  // The section found something, or is still looking: either way the search
  // has not come up empty yet, whatever the tree's own rows say.
  const messageHitsMatched =
    messageHits.state === "hits" || messageHits.state === "loading";
  const shouldReduceMotion = useReducedMotion() === true;
  const panelId: RootCreatePanelId = "chats";
  const botsLayout = use(ChatTreeBotsLayoutContext);
  const sort = useChatSort(epicId);
  const comparator = useMemo<NodeComparator | null>(() => {
    // The Bots panel has no sort: workers by last activity, newest first.
    if (botsLayout !== null) return BOTS_LAYOUT_COMPARATOR;
    return isDefaultSort(sort) ? null : makeNodeComparator(sort);
  }, [botsLayout, sort]);
  const allRootIds = usePanelRootIds(panelId, comparator);
  const { filterMatchIds, filterVisibleIds } = props;
  const tree = useEpicTreeIndex();
  const pendingReveal = useSidebarNodeRevealRequest(tabId);
  const activePanel = useActiveLeftPanelId(tabId);
  const revealPanel = botsLayout === null ? "chats" : "bots";
  const revealRequest =
    activePanel === revealPanel &&
    (pendingReveal?.destination === undefined ||
      pendingReveal.destination === revealPanel)
      ? pendingReveal
      : null;
  const ancestorIdsOfReveal = useAncestorIds(revealRequest?.nodeId ?? null);
  // Bulk selection owns the header outright (`LeftPanelSectionHeader` returns
  // the selection actions before it ever considers the search row), so while
  // selection mode is on there is no search input to type into, to read a query
  // back from, or to press Escape in. Treating search as INACTIVE for that whole
  // window is what keeps an already-open query from silently narrowing the very
  // rows the user is trying to select, with no visible control to undo it.
  const bulkSelection = useMaybeSidebarBulkSelection();
  const selectionMode = bulkSelection?.selectionMode === true;
  // Fuzzy title search is a SECOND narrowing layered on the filters, not a
  // replacement for the tree. Reading the query as "" while search is closed
  // keeps a half-typed query from narrowing a tree with no visible search box.
  const searchOpen = usePanelHeaderSearchOpen(tabId, panelId);
  const rawSearchQuery = usePanelHeaderSearchQuery(tabId, panelId);
  // A mounting surface may own the query instead - see `ChatTreeSurface`. It
  // then owns the input too, so this panel's open/closed state says nothing
  // about whether a query is live and must not gate it.
  // So does the Bots panel, whose search replaces this list while it has a
  // query: the tree here narrows by none.
  const surfaceSearchQuery =
    useChatTreeSurface()?.searchQuery ?? (botsLayout === null ? null : "");
  const panelSearchQuery = searchOpen && !selectionMode ? rawSearchQuery : "";
  const searchQuery = surfaceSearchQuery ?? panelSearchQuery;
  const searchActive = searchQuery.trim().length > 0;
  const searchMatchIds = useMemo(
    () =>
      chatSearchMatchIds({
        query: searchQuery,
        nodeById: tree.nodeById,
        treeFilter: CHATS_TREE_FILTER,
      }),
    [searchQuery, tree],
  );
  // Intersect the two narrowings as MATCHES, then expand ancestors once. Doing
  // it the other way round lets a path-only ancestor of one narrowing satisfy
  // the other's predicate - see `intersectMatchIds`.
  const narrowedMatchIds = useMemo(
    () => intersectMatchIds(filterMatchIds, searchMatchIds),
    [filterMatchIds, searchMatchIds],
  );
  const narrowedVisibleIds = useMemo(
    () =>
      searchMatchIds === null
        ? filterVisibleIds
        : expandMatchesToVisibleIds(narrowedMatchIds, tree.nodeById),
    [searchMatchIds, filterVisibleIds, narrowedMatchIds, tree],
  );
  // Reveal is a transient visibility exception. It must be able to surface the
  // requested local row through the user's current narrowing without mutating
  // their search or filter state; once the row scrolls into view, the request
  // is consumed and the usual projection resumes.
  const revealVisibleIds = useMemo(() => {
    if (
      revealRequest === null ||
      !Object.hasOwn(tree.nodeById, revealRequest.nodeId)
    ) {
      return narrowedVisibleIds;
    }
    if (narrowedVisibleIds === null) return null;
    const revealPathIds = expandMatchesToVisibleIds(
      new Set([revealRequest.nodeId]),
      tree.nodeById,
    );
    if (revealPathIds === null) return narrowedVisibleIds;
    return new Set([...narrowedVisibleIds, ...revealPathIds]);
  }, [narrowedVisibleIds, revealRequest, tree]);
  // Type-to-filter: a bare printable key anywhere in the focused tree enters
  // search mode seeded with that character, so the keystroke that started the
  // search is not swallowed by the focus handoff to the header input.
  //
  // Subscribed imperatively rather than via `onKeyDown` for the same reason the
  // artifact panel does it: a JSX key handler on this region would oblige it to
  // claim an interactive role it does not have (the tree inside owns
  // `role="tree"`).
  const openSearch = usePanelHeaderSearchStore((s) => s.openSearch);
  const treeRegionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const region = treeRegionRef.current;
    if (region === null) return;
    // Selection mode: the keystroke would open a search whose input the header
    // has no room to render.
    if (searchOpen || selectionMode) return;
    // A surface owning the query owns the input too, and this writes the PANEL
    // store - which that surface never renders. Installing it there would
    // swallow the keystroke and file it somewhere invisible, leaving stale
    // state for the desktop panel to open with later.
    if (surfaceSearchQuery !== null) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (isTypeToFilterEditableTarget(event.target)) return;
      if (!isTypeToFilterKey(event)) return;
      event.preventDefault();
      openSearch(tabId, panelId, event.key);
    };
    region.addEventListener("keydown", onKeyDown);
    return () => region.removeEventListener("keydown", onKeyDown);
  }, [
    tabId,
    panelId,
    searchOpen,
    selectionMode,
    openSearch,
    surfaceSearchQuery,
  ]);
  const storedArchiveVisibility = useChatArchiveVisibility(epicId);
  // The Bots panel's archive view is a switch, archived hidden or all, so the
  // Workers panel's "Archived only" reads as all there and never hides a live
  // worker, a failed one above all. The saved choice is left as it is.
  const archiveVisibility =
    botsLayout !== null &&
    storedArchiveVisibility === CHAT_ARCHIVE_VISIBILITY.Archived
      ? CHAT_ARCHIVE_VISIBILITY.All
      : storedArchiveVisibility;
  // The filter's own value, for the cloud rows. The local tree consumes it as
  // the id set `useChatVisibleIds` expands it into; a cloud row is not in the
  // tree, so it answers both axes directly.
  const storedChatFilter = useChatFilter(epicId);
  const chatFilter = botsLayout === null ? storedChatFilter : EMPTY_CHAT_FILTER;
  const canArchive = useChatArchiveSupported();
  const visibilitySupport = useCloudChatVisibilitySupport();
  // Epic-session-bound like every other sharing fact in this tree: the
  // shared-with-task glyph must reflect the tab's owning host, not whichever
  // host the app is active on.
  const sessionHostClient = useEpicSessionHostClient();
  // `epic.listCollaborators` is a cloud read, so it waits on a verdict. The
  // glyph this feeds degrades to HIDDEN, not to a "not shared" claim:
  // `taskHasCollaborators` already reads `undefined` as solo so the indicator
  // cannot flash during load, and `shouldShowSharedWithTaskIndicator` only ever
  // ADDS a glyph - an unauthorized session shows one fewer badge and asserts
  // nothing about who has access. "Hidden" holds after a DEMOTION too: the
  // hook withholds `data` while `enabled` is false, whatever TanStack still
  // caches, so a glyph loaded under a verdict goes away with it.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const collaboratorsQuery = useEpicCollaboratorsQuery(epicId, {
    client: sessionHostClient,
    enabled: cloudAuthorized,
    poll: undefined,
    staleTime: undefined,
  });
  const hasCollaborators = taskHasCollaborators(collaboratorsQuery.data);
  const filterRootIds = useMemo(
    () => applyVisibleFilter(allRootIds, revealVisibleIds),
    [allRootIds, revealVisibleIds],
  );

  const { litChats } = props;
  const notificationIndicators = useMemo(
    () => ({ epics: {}, chats: litChats }),
    [litChats],
  );
  const baseArchiveHiddenIds = useChatArchiveHiddenIds({
    epicId,
    tabId,
    chatIds: indicatorChatIds,
    notificationIndicators,
  });
  const archiveHiddenIds = useMemo(() => {
    if (archiveVisibility === CHAT_ARCHIVE_VISIBILITY.All) return EMPTY_ID_SET;
    if (revealRequest === null) return baseArchiveHiddenIds;
    return revealArchiveHiddenIds(
      baseArchiveHiddenIds,
      [revealRequest.nodeId],
      tree,
    );
  }, [archiveVisibility, baseArchiveHiddenIds, revealRequest, tree]);
  // Resolved once here and threaded down, matching how this body already
  // handles every other epic-level fact.
  const localChatIds = useEpicChatIds();
  const recordListStore = useOpenEpicHandle().store;
  const publicationRedirectRevision = useEpicChatPublicationRedirectRevision();
  const publicationRedirectRevisionSupported =
    useEpicChatPublicationRedirectRevisionSupported();
  const chatIdsAuthoritative = useEpicChatRecordListAuthoritative();
  const chatRecordListFailed = useEpicChatRecordListFailed();
  // The task's chats on hosts this device cannot reach, folded against the
  // local tree by PUBLICATION identity and interleaved into one recency-sorted
  // list. There is no "other devices" section: a chat's host is a property of
  // the chat, and a lock on the row says what its state is. The cloud read is
  // a byte pipe any reachable host can serve, so it rides the Epic SESSION's
  // client - the one host known to be serving this tree - rather than the
  // app-wide one, which for the whole of a re-point in flight names a machine
  // that may not be answering. (Every reader of this list in the canvas -
  // `tab-group-view`, the route sync, the chat tile's dead-tile banner -
  // resolves the same client, so the TanStack cache is shared, not split.)
  const cloudChats = useCloudChatList({
    client: sessionHostClient,
    taskId: epicId,
    enabled: epicId.length > 0,
  });
  const publicationTargets = useChatPublicationTargets({
    client: sessionHostClient,
    epicId,
    chatIds: localChatIds,
    publicationRedirectRevision,
    publicationRedirectRevisionSupported,
    recordListStore,
    chatIdsAuthoritative,
    chatRecordListFailed,
    enabled: epicId.length > 0,
  });
  const unfoldedCloudChats = useMemo(
    () =>
      selectUnfoldedCloudChats({
        chats: cloudChats.data?.chats ?? EMPTY_CLOUD_CHATS,
        localChatIds,
        publicationChatIdByChatId: publicationTargetMap(
          publicationTargets.data,
        ),
      }),
    [cloudChats.data, localChatIds, publicationTargets.data],
  );
  // The sharing/activity fold uses the same session-host reads as the rendered
  // cloud list above. The redirect map is host-local (only the epic's host
  // knows C1→C2), so one shared pair of observers is both sufficient and the
  // only identity-safe source for local-row cloud facts.
  const ownCloudChatByLocalId = useMemo(
    () =>
      indexOwnCloudChatsByLocalId({
        chats: cloudChats.data?.chats ?? EMPTY_CLOUD_CHATS,
        localChatIds,
        publicationChatIdByChatId: publicationTargetMap(
          publicationTargets.data,
        ),
      }),
    [cloudChats.data, localChatIds, publicationTargets.data],
  );
  const chatSharingValue = useMemo<SidebarChatSharingValue>(
    () => ({
      visibilitySupport,
      ownCloudChatByLocalId,
      hasCollaborators,
    }),
    [hasCollaborators, ownCloudChatByLocalId, visibilitySupport],
  );
  // The sidebar's own filters apply to cloud rows too. They were reaching only
  // the local tree, so an "Unarchived only" list still drew archived remote
  // chats (and "Archived only" drew unarchived ones) - each row carries the
  // fact the filter asks about, so showing it anyway is the list contradicting
  // its own filter chips.
  //
  // No attention-reveal exception, unlike the local side's `alwaysVisibleIds`:
  // that exists so a row whose activity THIS device tracks cannot be archived
  // into invisibility, and a cloud row's indicators belong to its owner.
  //
  // Search narrows them for the same reason: a cloud row is an agent in this
  // task's list, so a query that hides every local non-match while leaving
  // remote rows in place would be the list contradicting its own search box.
  const filterMatchingCloudChats = useMemo(
    () =>
      filterCloudChatsBySearch(
        unfoldedCloudChats.filter((chat) =>
          cloudRowMatchesOwnershipFilter(chat, chatFilter),
        ),
        searchQuery,
      ),
    [unfoldedCloudChats, chatFilter, searchQuery],
  );
  const visibleCloudChats = useMemo(() => {
    const visible = filterMatchingCloudChats.filter((chat) =>
      cloudRowMatchesArchiveVisibility(chat, archiveVisibility),
    );
    if (revealRequest === null || revealRequest.localChat) return visible;
    const revealedCloudChat = unfoldedCloudChats.find(
      (chat) => chat.identity.chatId === revealRequest.nodeId,
    );
    return revealedCloudChat === undefined ||
      visible.includes(revealedCloudChat)
      ? visible
      : [...visible, revealedCloudChat];
  }, [
    archiveVisibility,
    filterMatchingCloudChats,
    revealRequest,
    unfoldedCloudChats,
  ]);
  // A team host's chat is held as its creator's untitled stand-in until it
  // first publishes, while the environment arm already serves it, titled, as
  // a cloud row. Once that row is among the cloud rows this list renders it
  // is the chat's one row - the list this tree shows anyway once the stand-in
  // retires - so the stand-in is left out beside the archive-hidden rows
  // rather than drawn as a second agent. Until then the stand-in stays.
  const armStandInIds = useEpicChatIdsNamedByCloudRows(visibleCloudChats);
  const hiddenIds = useMemo(
    () =>
      armStandInIds.length === 0
        ? archiveHiddenIds
        : new Set([...archiveHiddenIds, ...armStandInIds]),
    [archiveHiddenIds, armStandInIds],
  );

  // Two independent narrowings, kept separate on purpose. `filterRootIds` is
  // the interface/ownership filter result and feeds the "no matches" empty
  // state and forced expansion; `rootIds` additionally drops archived roots
  // and is what actually renders. Collapsing them would make an all-archived
  // tree show the filter-empty state instead of the archived one, blaming a
  // filter that is not hiding anything.
  const unscopedRootIds = useMemo(
    () =>
      hiddenIds.size === 0
        ? filterRootIds
        : filterRootIds.filter((id) => !hiddenIds.has(id)),
    [filterRootIds, hiddenIds],
  );
  const unscopedVisibleIds = useMemo(
    () => combineSidebarVisibleIds(revealVisibleIds, hiddenIds, tree),
    [revealVisibleIds, hiddenIds, tree],
  );

  // The bot picker and the "Working" switch, under the header wherever the
  // panel draws its own (the desktop column, the phone drawer); a surface
  // that owns a query brings its own chrome. Which bot the tree shows is
  // derived here, at each render, from what the person picked and the chat in
  // front. A control that is not shown filters nothing: while a search runs
  // both step aside, and what the person chose comes back when it clears.
  const ownsFilterBar = surfaceSearchQuery === null;
  const treeView = useChatTreeView(tabId);
  const pickBot = useChatTreeViewStore((state) => state.pickBot);
  const setWorking = useChatTreeViewStore((state) => state.setWorking);
  const chatKindState = useEpicStore(
    useShallow((state: OpenEpicState) => ({
      chats: state.chats,
      artifacts: state.artifacts,
      deletedArtifacts: state.deletedArtifacts,
      chatMigration: state.chatMigration,
    })),
  );
  const bots = useMemo(
    () =>
      chatTreeBots({
        tree,
        rootIds: allRootIds,
        visibleIds: filterVisibleIds,
        cloudChats: visibleCloudChats,
        kindOf: (id) => chatTitleKindIn(chatKindState, id),
        appearanceOf: (id) =>
          chatRow(chatKindState.chats.byId, id)?.appearance ?? null,
        hiddenIds,
        labelOf: (title) => displayTitle(title, "bot"),
      }),
    [
      allRootIds,
      chatKindState,
      filterVisibleIds,
      hiddenIds,
      tree,
      visibleCloudChats,
    ],
  );
  const front = chatTreeFrontOf(
    useActiveTileRef(tabId),
    (chatId) => chatRow(chatKindState.chats.byId, chatId)?.userId,
  );
  const frontBot = bots.botOfFront(front);
  const filterBarShown = ownsFilterBar && !searchActive && bots.keys.size > 0;
  // The picker follows the bot in front until the person picks; with one bot
  // listed there is nothing to pick and the tree shows it whole.
  const shownBot =
    filterBarShown && bots.keys.size > 1
      ? shownTreeBot({ pick: treeView.pick, frontBot, botKeys: bots.keys })
      : null;
  // One bot shown: the rows under it, down to the next bot. Its children
  // are the top of the tree, and the bot itself draws no row - the picker
  // names it.
  const scopeIds = shownBot === null ? null : bots.localRowsOf(shownBot);
  // "Working": the chats that work or wait on the person, within the bot
  // shown, with the rows above them.
  //
  // In the Bots panel the same narrowing serves its filter: with workers
  // hidden, the failed ones; with "Working only", the working and the failed
  // ones; each with the rows between it and its bot.
  const botsPaths = useMemo(
    () =>
      botsLayout === null
        ? null
        : botsLayoutPaths({
            layout: botsLayout,
            workingIds: props.workingIds,
            visibleIds: unscopedVisibleIds,
            tree,
            listedBotIds: botsLayoutListedIds(botsLayout),
          }),
    [botsLayout, props.workingIds, tree, unscopedVisibleIds],
  );
  const workingVisibleIds = useMemo(() => {
    if (botsPaths !== null) return botsPaths.visibleIds;
    return filterBarShown && treeView.working
      ? workingRowsIn(props.workingIds, scopeIds, tree)
      : null;
  }, [
    botsPaths,
    filterBarShown,
    props.workingIds,
    scopeIds,
    tree,
    treeView.working,
  ]);
  const rootIds = useMemo(() => {
    let roots = unscopedRootIds;
    if (shownBot !== null) {
      roots = [...(scopeIds ?? EMPTY_ID_SET)].filter(
        (id) =>
          tree.nodeById[id].parentId === shownBot &&
          (revealVisibleIds === null || revealVisibleIds.has(id)),
      );
    }
    if (workingVisibleIds !== null) {
      roots = roots.filter((id) => workingVisibleIds.has(id));
    }
    return roots;
  }, [
    revealVisibleIds,
    scopeIds,
    shownBot,
    tree,
    unscopedRootIds,
    workingVisibleIds,
  ]);
  const visibleIds = useMemo(
    () =>
      intersectVisibleIds(
        intersectVisibleIds(unscopedVisibleIds, scopeIds),
        workingVisibleIds,
      ),
    [scopeIds, unscopedVisibleIds, workingVisibleIds],
  );
  // A shown bot's cloud rows (a cloud bot's), none of another's; none while
  // "Working" is on, since whether one works is for its own computer to say.
  const drawnCloudChats = useMemo(() => {
    if (workingVisibleIds !== null) return EMPTY_CLOUD_CHATS;
    if (shownBot === null) return visibleCloudChats;
    const scoped = new Set(
      bots.cloudRowsOf(shownBot).map((chat) => cloudChatRowKey(chat.identity)),
    );
    return visibleCloudChats.filter((chat) =>
      scoped.has(cloudChatRowKey(chat.identity)),
    );
  }, [bots, shownBot, visibleCloudChats, workingVisibleIds]);
  const activeArtifactId = useActiveEpicArtifactId(tabId);
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const isDisconnected = connectionStatus === "closed";
  const canEdit = isEditableRole(permissionRole);
  const canMutate = canEdit && !isDisconnected;
  const taskHostsView = useTaskHostsView(epicId);
  // Held here for every row: a row mounting as the window moves reads these
  // rather than observing them, so a refused read is not asked again per row.
  const sharedTaskHosts = useMemo<SharedTaskHosts>(
    () => ({ epicId, view: taskHostsView }),
    [epicId, taskHostsView],
  );
  const sharedCollaborators = useMemo<SharedTaskCollaborators>(
    () => ({ epicId, collaborators: collaboratorsQuery.data }),
    [epicId, collaboratorsQuery.data],
  );
  // Read once here for every row under the tree: a row's owner-host
  // reachability and its role claims otherwise each subscribe to a query per
  // row, and a branch of forty rows expanding is forty observers joining,
  // forty directory refetches and one notification fan-out across all of
  // them, inside the expand animation.
  const directoryReading = useHostDirectoryReading(true);
  const agentRolesEnabled = useAgentRolesEnabled();
  // The hosts whose agents get the reach mark, computed once here and read by
  // each row from context. From `reach` alone; no rows, no marks.
  const taskHosts = taskHostsView.kind === "hosts" ? taskHostsView.hosts : null;
  const unreachableHostIds = useMemo(
    () => otherPrincipalHostIds(taskHosts ?? []),
    [taskHosts],
  );
  const localRootPending = useLocalRootCreatePending(epicId, panelId);
  const acknowledgedRootPending = useAcknowledgedRootCreatePending(
    epicId,
    panelId,
  );
  const pendingRootCreates = useEpicCanvasStore(
    (s) => s.pendingRootCreatesByEpic[epicId] ?? EMPTY_PENDING_LIST,
  );
  const preAckRootCreates = useEpicCanvasStore(
    (s) => s.preAckRootCreatesByEpic[epicId] ?? EMPTY_PRE_ACK_LIST,
  );
  const visiblePendingRootCreates = useMemo(
    () => pendingRootCreates.filter((entry) => !rootIds.includes(entry.id)),
    [pendingRootCreates, rootIds],
  );
  // A chat being created is a new bot: it waits for every bot to be shown.
  const showPendingRootRows =
    shownBot === null &&
    workingVisibleIds === null &&
    archiveVisibility !== CHAT_ARCHIVE_VISIBILITY.Archived &&
    matchesChatOwnershipFilter(true, chatFilter.ownership);
  const renderedLocalRootPending = showPendingRootRows
    ? localRootPending
    : null;
  const renderedAcknowledgedRootPending = showPendingRootRows
    ? acknowledgedRootPending
    : null;
  const renderedPreAckRootCreates = showPendingRootRows
    ? preAckRootCreates
    : EMPTY_PRE_ACK_LIST;
  const renderedPendingRootCreates = showPendingRootRows
    ? visiblePendingRootCreates
    : EMPTY_PENDING_LIST;

  const ancestorIdsOfActive = useAncestorIds(activeArtifactId);
  // Filter-, search-, and reveal-only: see `combineSidebarVisibleIds`. Archive
  // hiding must never reach here. A nested target forces its parent open for the
  // same reason a filter match does.
  // The Bots panel keeps the rows above its matches open after the stored
  // folds instead (`botsPaths.openIds`, below).
  const forcedExpandedIds = useMemo(
    () =>
      mergeForcedExpanded(
        mergeForcedExpanded(
          mergeForcedExpanded(ancestorIdsOfActive, ancestorIdsOfReveal),
          revealVisibleIds,
        ),
        botsPaths === null ? workingVisibleIds : null,
      ),
    [
      ancestorIdsOfActive,
      ancestorIdsOfReveal,
      botsPaths,
      revealVisibleIds,
      workingVisibleIds,
    ],
  );
  // A shared orchestrator's subagents nest under it (`nestCloudChats`), and
  // the branch opens by default exactly as a local root does: its row key
  // joins the implicit-root set, and a collapse is remembered in the same
  // per-panel store. Only rows that HAVE children are entered, so a leaf
  // arriving or leaving does not re-mint the expanded set.
  const cloudBranchKeys = useMemo(
    () => cloudChatBranchKeys(nestCloudChats(drawnCloudChats)),
    [drawnCloudChats],
  );
  // Under the Bots panel's bots, the top rows of each bot's workers open by
  // default, as the tree's roots do.
  const childPlacement = useMemo(
    () =>
      botsLayoutChildPlacement(chatKindState, botsLayoutListedIds(botsLayout)),
    [botsLayout, chatKindState],
  );
  const botsTopIds = useMemo(
    () => (botsLayout === null ? null : botsLayoutTopIds(tree, chatKindState)),
    [botsLayout, chatKindState, tree],
  );
  const implicitExpandedIds = useMemo(() => {
    const tops = botsTopIds ?? rootIds;
    return cloudBranchKeys.length === 0 ? tops : [...tops, ...cloudBranchKeys];
  }, [botsTopIds, rootIds, cloudBranchKeys]);
  const storedExpandedIds = useEpicSidebarEffectiveExpanded(
    tabId,
    panelId,
    implicitExpandedIds,
    forcedExpandedIds,
  );
  // In the Bots panel a fold the person made gives way to a match under it,
  // a failure above all, which a forced ancestor alone does not: the stored
  // fold is applied after those. The fold itself is kept for when the match
  // clears, and a match's own fold is its own.
  const expandedIds = useMemo(
    () =>
      botsPaths === null || botsPaths.openIds.size === 0
        ? storedExpandedIds
        : new Set([...storedExpandedIds, ...botsPaths.openIds]),
    [botsPaths, storedExpandedIds],
  );
  const expandAction = useEpicSidebarExpansionStore((s) => s.expand);
  const collapseAction = useEpicSidebarExpansionStore((s) => s.collapse);
  // Read when a chevron is clicked rather than closed over, so the toggle's
  // identity does not follow the set: every row takes it as a prop, and a new
  // one would re-render all of them on each toggle.
  const expandedIdsRef = useRef(expandedIds);
  useLayoutEffect(() => {
    expandedIdsRef.current = expandedIds;
  }, [expandedIds]);
  const toggleExpanded = useCallback(
    (id: string) => {
      if (expandedIdsRef.current.has(id)) collapseAction(tabId, panelId, id);
      else expandAction(tabId, panelId, id);
    },
    [tabId, panelId, expandAction, collapseAction],
  );
  // A reveal opens the row's ancestors here; the list scrolls to the row,
  // flashes it and clears the request (`useChatTreeReveal`).
  useLayoutEffect(() => {
    if (revealRequest === null) return;
    for (const ancestorId of ancestorIdsOfReveal) {
      expandAction(tabId, panelId, ancestorId);
    }
  }, [
    ancestorIdsOfReveal,
    expandAction,
    expandedIds,
    panelId,
    revealRequest,
    tabId,
    tree,
    visibleCloudChats,
  ]);

  // The content clock each LOCAL chat sorts by - the same value its idle-time
  // chip renders, so the order and the chip cannot disagree (see
  // `localChatLastActiveAtById`). Computed once for the whole projection,
  // nested children included, and published through `SidebarSortClockContext`
  // so every child list sorts by it; the root list and the selection walk
  // below read it directly. The record heads are the epic session's
  // `chatRecordHeads`, pushed as owners publish.
  //
  // Subscribed to the DERIVED clock, not to `chats.byId`. The projector
  // re-mints that map on every record change (`projectTreeSlice` stamps each
  // node's `updatedAt`), so a raw subscription re-renders this panel - and
  // through the context value's identity, every row that sorts children - on
  // activity nothing here displays. That is the exact churn class
  // `sidebar-chat-row-node-churn.test.tsx` pins. `useShallow` compares the
  // clock entry by entry and hands back the PREVIOUS object when they agree,
  // so a stamp that moves no chat's content time publishes nothing.
  // The raw head table, for the cloud-only rows below. Safe to subscribe to
  // directly, unlike `chats.byId`: it changes identity only when a
  // publication actually advances, never on a projection stamp.
  const recordHeads = useEpicStore((s) => s.chatRecordHeads);
  const sortClock = useEpicStore(
    useShallow((state: OpenEpicState): NodeSortClock =>
      localChatLastActiveAtById({
        chatsById: state.chats.byId,
        recordHeads: state.chatRecordHeads,
        sessionHostId: epicSessionHostId,
        ownCloudChatByLocalId,
      }),
    ),
  );
  // Same hygiene fix as the artifact panel: `tree` is a direct input, so this
  // recomputed per record change and handed the effect below a fresh array.
  // The store write was already a no-op (`setSelectableSidebarIds` guards with
  // `sameStringArray`), so nothing re-rendered - the effect just fired for
  // nothing. Comparing the answer stops it firing.
  const selectableIds = useEpicStore(
    useShallow((state: OpenEpicState): readonly string[] =>
      collectVisibleSidebarTreeIds({
        // `rootIds` come from `useChatRootIds` unclocked (see its note); the
        // traversal visits roots in the order given, so a foreign root whose
        // head advanced would otherwise render ahead while bulk selection
        // kept the projection order. Sorting here keeps the two in step.
        rootIds: sortNodeIdsWithClock(
          rootIds,
          state.tree.nodeById,
          comparator,
          sortClock,
        ),
        expandedIds,
        tree: state.tree,
        treeFilter: CHATS_TREE_FILTER,
        visibleIds,
        comparator,
        clock: sortClock,
      })
        // A pending row takes no action, so bulk selection cannot reach it.
        .filter((id) => !isChatPendingMove(state.chats, id)),
    ),
  );
  const setSelectableIds = bulkSelection?.setSelectableIds ?? null;
  useEffect(() => {
    setSelectableIds?.(selectableIds);
  }, [setSelectableIds, selectableIds]);
  const resetSelection = bulkSelection?.resetSelection ?? null;
  useEffect(
    () => () => {
      resetSelection?.();
    },
    [resetSelection],
  );
  const selectedIds = bulkSelection?.selectedIds ?? EMPTY_SELECTED_IDS;
  const toggleSelection = bulkSelection?.toggleSelection ?? noopToggleSelection;
  const hasPendingRootRows =
    renderedLocalRootPending !== null ||
    renderedAcknowledgedRootPending !== null ||
    renderedPreAckRootCreates.length > 0 ||
    renderedPendingRootCreates.length > 0;
  // Local-tree emptiness AND no cloud row surviving the interface/ownership
  // filters. Asking the local tree alone would announce "no matches" over a
  // matching remote row still rendered on screen.
  const filteredTreeEmpty =
    isFilteredTreeEmpty({
      visibleIds: narrowedVisibleIds,
      rootIds: filterRootIds,
      localRootPending: renderedLocalRootPending,
      acknowledgedRootPending: renderedAcknowledgedRootPending,
      preAckRootCreates: renderedPreAckRootCreates,
      visiblePendingRootCreates: renderedPendingRootCreates,
    }) && filterMatchingCloudChats.length === 0;
  // The same clock re-keyed for the interleaved root list, plus the cloud-only
  // rows' record heads (see `chatListLastActiveAtByKey`).
  const lastActiveAtByKey = useMemo(
    () =>
      chatListLastActiveAtByKey({
        localLastActiveAtById: sortClock,
        recordHeads,
        cloudChats: visibleCloudChats,
      }),
    [recordHeads, sortClock, visibleCloudChats],
  );
  // One list: local roots and cloud-only rows, interleaved. Only ROOTS take
  // part in the interleave: a nested local child is listed under its parent
  // by the row model, and a collaborator's subagent under its orchestrator
  // from the cloud row's own `children`.
  const listEntries = useMemo(
    () =>
      mergeChatListEntries({
        localRootIds: rootIds,
        nodeById: tree.nodeById,
        cloudChats: drawnCloudChats,
        comparator,
        lastActiveAtByKey,
      }),
    [rootIds, tree.nodeById, drawnCloudChats, comparator, lastActiveAtByKey],
  );
  // The "being created" rows, after every agent, in the order they render.
  const pendingRoots = useMemo(() => {
    const pending: ChatTreePendingRootInput[] = [];
    if (renderedLocalRootPending !== null) {
      pending.push({
        key: PENDING_LOCAL_ROOT_KEY,
        name: renderedLocalRootPending.name,
      });
    }
    if (renderedAcknowledgedRootPending !== null) {
      pending.push({
        key: PENDING_ACKNOWLEDGED_ROOT_KEY,
        name: renderedAcknowledgedRootPending.name,
      });
    }
    for (const entry of renderedPreAckRootCreates) {
      pending.push({
        key: pendingPreAckRowKey(entry.tempId),
        name: entry.name,
      });
    }
    for (const entry of renderedPendingRootCreates) {
      pending.push({ key: pendingCreateRowKey(entry.id), name: entry.name });
    }
    return pending;
  }, [
    renderedLocalRootPending,
    renderedAcknowledgedRootPending,
    renderedPreAckRootCreates,
    renderedPendingRootCreates,
  ]);
  // Every row the tree draws, flat and in order: the list renders a window of
  // these. Built from the same tree, visibility, expansion, sort and clock the
  // rows were drawn from when each rendered its own children.
  const botsCloud = useMemo(
    () =>
      botsLayout === null
        ? null
        : botsLayoutCloudRows({
            layout: botsLayout,
            cloudChats: drawnCloudChats,
            nodeById: tree.nodeById,
            comparator: comparator ?? BOTS_LAYOUT_COMPARATOR,
            lastActiveAtByKey,
          }),
    [botsLayout, comparator, drawnCloudChats, lastActiveAtByKey, tree],
  );
  const freshRows = useMemo(
    () =>
      botsLayout === null || botsCloud === null
        ? flattenChatTreeRows({
            listEntries,
            pendingRoots,
            tree,
            expandedIds,
            visibleIds,
            treeFilter: CHATS_TREE_FILTER,
            comparator,
            clock: sortClock,
          })
        : flattenBotsTreeRows({
            tree,
            expandedIds,
            visibleIds,
            treeFilter: CHATS_TREE_FILTER,
            comparator,
            clock: sortClock,
            childPlacement,
            bots: botsLayout.bots,
            cloudChildrenOf: botsCloud.childrenOf,
            withoutBotRootIds: rootIds,
            withoutBotCloud: botsCloud.withoutBot,
            cloudSortable: botsCloud.sortable,
            archivedBots: botsLayout.archivedBots,
            showArchivedBots: botsLayout.showArchivedBots,
          }),
    [
      botsCloud,
      botsLayout,
      childPlacement,
      comparator,
      expandedIds,
      listEntries,
      pendingRoots,
      rootIds,
      sortClock,
      tree,
      visibleIds,
    ],
  );
  const rowModel = useStableChatTreeRowModel(freshRows);
  // State, not a ref: the list needs the scroller in its first layout pass.
  // See `ChatTreeVirtualListProps.scrollElement`.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(
    null,
  );
  // A local row whose node left the task goes at once: its row drew nothing
  // from the moment the node was gone. Pending rows were never in a group.
  const isRowGone = useCallback(
    (row: ChatTreeRow): boolean =>
      row.kind === "pending" ||
      (row.kind === "local" && !Object.hasOwn(tree.nodeById, row.nodeId)),
    [tree],
  );
  const renderRow = useCallback(
    (row: ChatTreeRow): ReactNode => {
      switch (row.kind) {
        case "bot":
          return botsLayout?.renderBot(row.bot) ?? null;
        case "heading":
          return botsLayout?.renderHeading(row.heading, row.count) ?? null;
        case "local":
          return (
            <ChatNode
              epicId={epicId}
              tabId={tabId}
              rowKey={row.key}
              nodeId={row.nodeId}
              depth={row.depth}
              hasChildren={row.hasChildren}
              expanded={row.expanded}
              onToggleExpanded={toggleExpanded}
              canMutate={canMutate}
              selectionMode={selectionMode}
              selectedIds={selectedIds}
              onToggleSelection={toggleSelection}
            />
          );
        case "cloud":
          return (
            <EpicSidebarCloudChatRow
              chat={row.chat}
              hasChildren={row.hasChildren}
              expanded={row.expanded}
              expansionId={row.expansionId}
              onToggleExpanded={toggleExpanded}
              tabId={tabId}
              depth={row.depth}
              selectionMode={selectionMode}
            />
          );
        case "pending":
          return <PendingCreateRow depth={row.depth} name={row.name} />;
      }
    },
    [
      botsLayout,
      epicId,
      tabId,
      toggleExpanded,
      canMutate,
      selectionMode,
      selectedIds,
      toggleSelection,
    ],
  );
  // What the live region announces. Counted from the MATCHES, not `listEntries`:
  // that list holds only local roots (nested matches are listed beneath them,
  // so two siblings under one parent would announce as one) and it counts
  // path-only ancestors that matched nothing. Archive-hidden matches are
  // excluded because they are not on screen to be counted.
  const searchResultCount = useMemo(() => {
    if (narrowedMatchIds === null) return 0;
    let localMatches = 0;
    for (const id of narrowedMatchIds) {
      if (!hiddenIds.has(id)) localMatches += 1;
    }
    return localMatches + visibleCloudChats.length;
  }, [narrowedMatchIds, hiddenIds, visibleCloudChats]);
  // "No agents yet" is now a statement about the TASK rather than this device,
  // so a task whose only agents live on an unreachable host is not empty - it
  // is a list of locked rows. That is the whole restoration.
  //
  // Gated on the list having ANSWERED as well: an in-flight list looks exactly
  // like a task with no remote agents, so without this the panel claims "No
  // agents yet." for a moment and then fills with rows - see
  // `isCloudChatListSettled` for why the query's own predicate is the one to
  // ask. Pre-filter on purpose: this arm means the task HAS nothing, so a row
  // the user's own filter is hiding still counts as something.
  const showEmptyState =
    filterVisibleIds === null &&
    allRootIds.length === 0 &&
    unfoldedCloudChats.length === 0 &&
    isCloudChatListSettled(cloudChats, cloudAuthorized) &&
    !hasPendingRootRows;
  // The unauthorized TWIN of the arm above, and it is a separate state rather
  // than a suppression of that one. "No agents yet." is a claim about the TASK,
  // and an unverified session has no basis for it: the cloud list was never
  // asked, so a task whose agents all live on other devices looks identical to
  // an empty one. Going silent instead would be the other failure - this panel
  // is where a user starts their first agent, and the onboarding line is the
  // only thing telling them how.
  const showCloudUncheckedEmptyState =
    filterVisibleIds === null &&
    allRootIds.length === 0 &&
    unfoldedCloudChats.length === 0 &&
    !cloudAuthorized &&
    !hasPendingRootRows;
  // Rows exist and survive the interface/ownership filters, yet archiving hid
  // every one of them. Distinct from both other arms: the tree is neither empty
  // nor filtered down to nothing, and the user needs to be told where the rows
  // went. Cloud rows count on both sides of that sentence, or an all-archived
  // remote list would fall through to "No agents yet."
  const archiveHidEverything =
    !hasPendingRootRows &&
    rootIds.length === 0 &&
    visibleCloudChats.length === 0 &&
    (filterRootIds.length > 0 || filterMatchingCloudChats.length > 0);
  const archiveEmptyState = archiveEmptyStateCopy(
    archiveVisibility,
    canArchive,
  );

  const scopedTreeEmpty =
    rootIds.length === 0 && drawnCloudChats.length === 0 && !hasPendingRootRows;
  const filterBar = filterBarShown ? (
    <ChatTreeFilterBar
      options={bots.keys.size > 1 ? bots.options : null}
      bot={shownBot}
      working={workingVisibleIds !== null}
      onPickBot={(bot) => {
        pickBot(tabId, bot);
      }}
      onWorkingChange={(working) => {
        setWorking(tabId, working);
      }}
    />
  ) : null;

  let panelContent: ReactNode;
  if (botsLayout !== null) {
    // The Bots panel says what its list holds, in its own words.
    panelContent = (
      <ChatTreeVirtualList
        model={rowModel}
        tabId={tabId}
        scrollElement={botsLayout.scrollElement}
        regionRef={treeRegionRef}
        renderRow={renderRow}
        isRowGone={isRowGone}
        revealPanelId="bots"
      />
    );
  } else if (showEmptyState) {
    panelContent = (
      <SidebarPanelEmptyState
        icon={MessagesSquare}
        title="No workers yet."
        description="Add an agent to start a conversation."
        action={null}
        testId="epic-chat-sidebar-empty"
      />
    );
  } else if (showCloudUncheckedEmptyState) {
    panelContent = (
      <SidebarPanelEmptyState
        icon={MessagesSquare}
        title="No workers on this device."
        description="Workers on your other devices can't be checked until your sign-in is confirmed. Add an agent to start a conversation here."
        action={null}
        testId="epic-chat-sidebar-cloud-unchecked-empty"
      />
    );
  } else if (filteredTreeEmpty && searchActive) {
    // Search is the narrowing the user is actively driving, so it owns the
    // empty state even when a filter is also on - blaming the filter chips for
    // a query that matches nothing would send them to the wrong control.
    //
    // Unless the message hits below have something, or are still fetching it:
    // the search DID match then, and "No workers match your search." is simply
    // false. The section is the content in that case, so this renders nothing
    // rather than falling through to the filter's empty state.
    panelContent = messageHitsMatched ? null : (
      <SidebarPanelEmptyState
        icon={SearchX}
        title="No workers match your search."
        description={chatSearchEmptyStateDescription(
          isChatFilterActive(chatFilter),
          messageHits.state === "empty",
        )}
        action={null}
        testId="epic-chat-sidebar-search-empty"
      />
    );
  } else if (scopedTreeEmpty && workingVisibleIds !== null) {
    panelContent = (
      <SidebarPanelEmptyState
        icon={MessagesSquare}
        title="No workers are working."
        description={null}
        action={null}
        testId="epic-chat-sidebar-working-empty"
      />
    );
  } else if (scopedTreeEmpty && shownBot !== null) {
    panelContent = (
      <SidebarPanelEmptyState
        icon={MessagesSquare}
        title="This bot has no workers yet."
        description={null}
        action={null}
        testId="epic-chat-sidebar-bot-empty"
      />
    );
  } else if (filteredTreeEmpty) {
    panelContent = (
      <SidebarPanelEmptyState
        icon={MessagesSquare}
        title={FILTERED_EMPTY_TITLE}
        description={CHAT_FILTER_EMPTY_DESCRIPTION}
        action={null}
        testId="epic-chat-sidebar-filter-empty"
      />
    );
  } else {
    panelContent = (
      <AnimatePresence initial={false} mode="wait">
        {archiveHidEverything ? (
          <m.div
            key="archived-empty"
            className="flex min-h-0 flex-1 flex-col"
            initial={shouldReduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.16 }}
          >
            <SidebarPanelEmptyState
              icon={Archive}
              title={archiveEmptyState.title}
              description={archiveEmptyState.description}
              action={null}
              testId="epic-chat-sidebar-archived-empty"
            />
          </m.div>
        ) : (
          <m.div
            key="tree"
            // The tree fills the panel, which is what puts its empty space
            // below the rows where a drop un-nests to root. With the message
            // hits following it that space would fall BETWEEN the rows and the
            // hits, so the rows shrink to their own height and the hits sit
            // directly under them.
            className={cn(
              "flex min-h-0 flex-col",
              messageHits.node === null ? "flex-1" : "shrink-0",
            )}
            exit={shouldReduceMotion ? undefined : { opacity: 0, x: -8 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.16 }}
          >
            {/* Rows come from the UNIFIED list (chat-sync-v2): local tree
              nodes and cloud-only rows interleave under one comparator. */}
            <ChatTreeVirtualList
              model={rowModel}
              tabId={tabId}
              scrollElement={scrollElement}
              regionRef={treeRegionRef}
              renderRow={renderRow}
              isRowGone={isRowGone}
              revealPanelId={panelId}
            />
          </m.div>
        )}
      </AnimatePresence>
    );
  }

  return (
    <SidebarChatSharingContext.Provider value={chatSharingValue}>
      <TaskHostReachContext value={unreachableHostIds}>
        <TaskHostsViewContext value={taskHostsView}>
          <SharedTaskHostsContext value={sharedTaskHosts}>
            <SharedTaskCollaboratorsContext value={sharedCollaborators}>
              <HostDirectoryReadingContext value={directoryReading}>
                <AgentRolesEnabledContext value={agentRolesEnabled}>
                  <SidebarSortContext.Provider value={comparator}>
                    <SidebarSortClockContext.Provider value={sortClock}>
                      <SidebarFilterVisibilityContext.Provider
                        value={visibleIds}
                      >
                        {searchOpen &&
                        !selectionMode &&
                        surfaceSearchQuery === null ? (
                          <ChatSearchHeaderInput
                            tabId={tabId}
                            resultCount={searchResultCount}
                          />
                        ) : null}
                        {filterBar}
                        {/* One clock for the tree's rows, owner cards and name labels
                        alike: the first waits, the next row's opens at once. */}
                        <HoverCardGroup openDelayMs={HOVER_CARD_OPEN_DELAY_MS}>
                          {botsLayout === null ? (
                            <SidebarContent ref={setScrollElement}>
                              <SidebarGroup className="min-h-0 flex-1">
                                <SidebarGroupContent
                                  ref={treeRegionRef}
                                  className="flex min-h-0 flex-1 flex-col"
                                  data-testid="epic-chat-tree-region"
                                >
                                  {panelContent}
                                  {messageHits.node}
                                </SidebarGroupContent>
                              </SidebarGroup>
                            </SidebarContent>
                          ) : (
                            // In the Bots panel's own scroller, under its
                            // search box.
                            <ChatTreeFailedIdsContext
                              value={botsLayout.failedIds}
                            >
                              <div
                                ref={treeRegionRef}
                                className="flex flex-col"
                                data-testid="task-panel-bots-tree"
                              >
                                {panelContent}
                              </div>
                            </ChatTreeFailedIdsContext>
                          )}
                        </HoverCardGroup>
                      </SidebarFilterVisibilityContext.Provider>
                    </SidebarSortClockContext.Provider>
                  </SidebarSortContext.Provider>
                </AgentRolesEnabledContext>
              </HostDirectoryReadingContext>
            </SharedTaskCollaboratorsContext>
          </SharedTaskHostsContext>
        </TaskHostsViewContext>
      </TaskHostReachContext>
    </SidebarChatSharingContext.Provider>
  );
});

type ChatIndicatorRecords = SurfaceNotificationIndicators["chats"];

const EMPTY_ID_SET: ReadonlySet<string> = new Set<string>();

const NO_LOCAL_FAILURES: UnreadLocalFailures = {
  terminal: false,
  nonTerminal: false,
};

function sameIdSet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
}

/**
 * The rows "Working" keeps: the chats that work or wait on the person, within
 * `scopeIds` when a bot is shown, with the rows above them.
 */
function workingRowsIn(
  workingIds: ReadonlySet<string>,
  scopeIds: ReadonlySet<string> | null,
  tree: TreeSlice,
): ReadonlySet<string> | null {
  const matches =
    scopeIds === null
      ? workingIds
      : new Set([...workingIds].filter((id) => scopeIds.has(id)));
  return expandMatchesToVisibleIds(matches, tree.nodeById);
}

/** The Bots panel's order for workers: last activity, newest first. */
const BOTS_LAYOUT_COMPARATOR: NodeComparator =
  makeNodeComparator(DEFAULT_SORT_MODE);

/** What the Bots panel's filter keeps, and what it holds open. */
interface BotsLayoutPaths {
  /**
   * The matches - the failed workers, and while workers show with "Working
   * only", the ones that work or wait on the person too - each with the rows
   * between it and its bot; `null` keeps every row.
   */
  readonly visibleIds: ReadonlySet<string> | null;
  /** The rows above a match, up to its bot, open whatever was folded. */
  readonly openIds: ReadonlySet<string>;
}

/**
 * The Bots panel's matches and the rows above each, up to the nearest bot the
 * panel lists: a bot it does not list draws no block, so the walk goes on
 * through it. Only rows the tree shows count, so a worker the archive view
 * hides keeps no row above it.
 */
function botsLayoutPaths(input: {
  readonly layout: ChatTreeBotsLayout;
  readonly workingIds: ReadonlySet<string>;
  readonly visibleIds: ReadonlySet<string> | null;
  readonly tree: TreeSlice;
  readonly listedBotIds: ReadonlySet<string>;
}): BotsLayoutPaths {
  const { layout, tree, visibleIds, listedBotIds } = input;
  const shown = (id: string): boolean =>
    Object.hasOwn(tree.nodeById, id) &&
    (visibleIds === null || visibleIds.has(id));
  const matches = new Set<string>();
  for (const id of layout.failedIds) {
    if (shown(id)) matches.add(id);
  }
  if (layout.showWorkers && layout.workingOnly) {
    for (const id of input.workingIds) {
      if (shown(id)) matches.add(id);
    }
  }
  const above = new Set<string>();
  for (const id of matches) {
    const seen = new Set([id]);
    let parentId = tree.nodeById[id].parentId;
    while (
      parentId !== null &&
      !seen.has(parentId) &&
      !listedBotIds.has(parentId) &&
      Object.hasOwn(tree.nodeById, parentId)
    ) {
      seen.add(parentId);
      above.add(parentId);
      parentId = tree.nodeById[parentId].parentId;
    }
  }
  const narrows = !layout.showWorkers || layout.workingOnly;
  return {
    visibleIds: narrows ? new Set([...matches, ...above]) : null,
    openIds: above,
  };
}

/**
 * How the Bots panel draws a chat under a bot: a thread draws no row and its
 * workers take its place; a bot the panel lists draws its own block, not a
 * row here, and one it does not list (an untitled archived bot) draws none,
 * its workers taking its place too.
 */
function botsLayoutChildPlacement(
  state: TaskChatCensusState,
  listedBotIds: ReadonlySet<string>,
): (nodeId: string) => ChatTreeChildPlacement {
  return (nodeId) => {
    const kind = chatTitleKindIn(state, nodeId);
    if (kind === "bot") return listedBotIds.has(nodeId) ? "skip" : "lift";
    return kind === "thread" ? "lift" : "row";
  };
}

/**
 * The task's own bots the Bots panel draws as blocks: the live ones, then the
 * archived ones. A teammate's bot is another owner's chat, whose id may be one
 * of the task's own, so it never counts here; its cloud rows go by their
 * owner-qualified key.
 */
function botsLayoutListedIds(
  layout: ChatTreeBotsLayout | null,
): ReadonlySet<string> {
  if (layout === null) return EMPTY_ID_SET;
  return new Set([
    ...layout.bots
      .filter((bot) => bot.ref.kind === "own")
      .map((bot) => bot.nodeId),
    ...layout.archivedBots,
  ]);
}

/**
 * The chats at the top of a group in the Bots panel: under a bot, directly
 * or through its threads, or under no chat at all.
 */
function botsLayoutTopIds(
  tree: TreeSlice,
  state: TaskChatCensusState,
): readonly string[] {
  const tops: string[] = [];
  for (const id of Object.keys(tree.nodeById)) {
    let parentId = tree.nodeById[id].parentId;
    const seen = new Set([id]);
    while (
      parentId !== null &&
      !seen.has(parentId) &&
      Object.hasOwn(tree.nodeById, parentId) &&
      chatTitleKindIn(state, parentId) === "thread"
    ) {
      seen.add(parentId);
      parentId = tree.nodeById[parentId].parentId;
    }
    if (
      parentId === null ||
      !Object.hasOwn(tree.nodeById, parentId) ||
      chatTitleKindIn(state, parentId) === "bot"
    ) {
      tops.push(id);
    }
  }
  return tops;
}

/**
 * The cloud rows the Bots panel draws: each teammate's bot's rows, by its
 * key, wherever the bot sits in the cloud list, and the rows under no listed
 * bot. A thread's rows take its place, and so do a cloud bot's that the panel
 * lists no block for; a listed bot is drawn only as its own block.
 */
function botsLayoutCloudRows(input: {
  readonly layout: ChatTreeBotsLayout;
  readonly cloudChats: readonly CloudChatSummary[];
  readonly nodeById: TreeSlice["nodeById"];
  readonly comparator: NodeComparator;
  readonly lastActiveAtByKey: ReadonlyMap<string, number>;
}): {
  readonly childrenOf: (botKey: string) => readonly UnifiedCloudChatEntry[];
  readonly withoutBot: readonly UnifiedCloudChatEntry[];
  readonly sortable: (entry: UnifiedCloudChatEntry) => SortableNode;
} {
  const entries = mergeChatListEntries({
    localRootIds: [],
    nodeById: input.nodeById,
    cloudChats: input.cloudChats,
    comparator: input.comparator,
    lastActiveAtByKey: input.lastActiveAtByKey,
  }).flatMap((entry) => (entry.kind === "cloud" ? [entry] : []));
  const sortable = (entry: UnifiedCloudChatEntry): SortableNode => {
    const own = cloudChatSortable(entry.chat);
    const lastActiveAt = input.lastActiveAtByKey.get(entry.key);
    return lastActiveAt === undefined
      ? own
      : { ...own, updatedAt: lastActiveAt };
  };
  const teammateKeys = new Set(
    input.layout.bots
      .filter((bot) => bot.ref.kind === "teammate")
      .map((bot) => bot.ref.key),
  );
  const place = (list: readonly UnifiedCloudChatEntry[]) =>
    placeCloudEntries(
      list,
      (entry) => {
        // A listed teammate's bot is its own block, whatever kind its row
        // states: one its computer has not labelled is listed by position.
        if (teammateKeys.has(entry.key)) return "skip";
        const kind = statedChatTitleKind(entry.chat);
        if (kind === "bot") return "lift";
        return kind === "thread" ? "lift" : "row";
      },
      (a, b) => input.comparator(sortable(a), sortable(b)),
    );
  const byKey = new Map<string, UnifiedCloudChatEntry>();
  const index = (list: readonly UnifiedCloudChatEntry[]): void => {
    for (const entry of list) {
      if (byKey.has(entry.key)) continue;
      byKey.set(entry.key, entry);
      index(entry.children);
    }
  };
  index(entries);
  return {
    childrenOf: (botKey) => {
      const bot = byKey.get(botKey);
      return bot === undefined ? NO_CLOUD_ENTRIES : place(bot.children);
    },
    withoutBot: place(entries),
    sortable,
  };
}

const NO_CLOUD_ENTRIES: readonly UnifiedCloudChatEntry[] = [];

/** Rows both sets let through; `null` lets every row through. */
function intersectVisibleIds(
  left: ReadonlySet<string> | null,
  right: ReadonlySet<string> | null,
): ReadonlySet<string> | null {
  if (right === null) return left;
  if (left === null) return right;
  return new Set([...right].filter((id) => left.has(id)));
}

function selectLitChats(
  indicators: SurfaceNotificationIndicators,
): ChatIndicatorRecords {
  return Object.fromEntries(
    Object.entries(indicators.chats).filter(([, state]) => hasLitFlag(state)),
  );
}

function hasLitFlag(state: ChatIndicatorRecords[string]): boolean {
  return (
    state.pendingFork ||
    state.pendingApproval ||
    state.pendingInterview ||
    state.unreadFailure ||
    state.unreadDone
  );
}

function sameLitChats(
  left: ChatIndicatorRecords,
  right: ChatIndicatorRecords,
): boolean {
  const leftIds = Object.keys(left);
  if (leftIds.length !== Object.keys(right).length) return false;
  return leftIds.every((chatId) => {
    if (!Object.hasOwn(right, chatId)) return false;
    const before = left[chatId];
    const after = right[chatId];
    return (
      before.pendingFork === after.pendingFork &&
      before.pendingApproval === after.pendingApproval &&
      before.pendingInterview === after.pendingInterview &&
      before.unreadFailure === after.unreadFailure &&
      before.unreadDone === after.unreadDone
    );
  });
}

function PendingCreateRow({ depth, name }: { depth: number; name: string }) {
  return (
    <div data-testid="epic-sidebar-pending-create">
      <div
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-ui-sm text-muted-foreground"
        style={{ paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px` }}
      >
        <TreeChevronSpacer />
        <AgentSpinningDots
          className="shrink-0"
          testId="epic-sidebar-pending-create-spinner"
          variant={undefined}
          tone="muted"
        />
        <span>{name}</span>
      </div>
    </div>
  );
}

/**
 * A chat row the host is still converting from a terminal agent. It shows the
 * title and nothing opens, drags, selects or acts on it; the host's next row
 * for the same id ends the conversion and the ordinary row takes its place.
 */
function PendingMoveRow(props: {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly onToggle: (event: React.MouseEvent<HTMLSpanElement>) => void;
}) {
  const { nodeId, nodeName, depth, hasChildren, expanded, onToggle } = props;
  return (
    <LazySidebarTooltipWrapper
      label={CHAT_PENDING_MOVE_LINE}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        aria-disabled="true"
        // The tooltip hangs off this button, which a screen reader names by
        // this label alone, so the label carries the same sentence.
        aria-label={`${nodeName}, ${CHAT_PENDING_MOVE_LINE}`}
        data-testid={`epic-sidebar-pending-move-${nodeId}`}
        data-sidebar-node-id={nodeId}
        data-artifact-type="chat"
        className="flex min-h-7 w-full min-w-0 cursor-default items-center gap-1.5 rounded-md py-1 pr-2 text-left text-ui-sm font-normal text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        style={{ paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px` }}
      >
        <ChatRowView
          chevron={
            <NodeChevron
              hasChildren={hasChildren}
              expanded={expanded}
              onToggle={onToggle}
            />
          }
          selection={null}
          leadingIcon={
            <AgentSpinningDots
              className="shrink-0"
              testId={`epic-sidebar-pending-move-spinner-${nodeId}`}
              variant={undefined}
              tone="muted"
            />
          }
          nodeName={nodeName}
          isArchived={false}
          badges={null}
        />
      </button>
    </LazySidebarTooltipWrapper>
  );
}

interface ChatNodeProps {
  epicId: string;
  tabId: string;
  /** The row's key in the tree's row model: what keeps it mounted while its delete confirmation is open. */
  rowKey: string;
  nodeId: string;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  onToggleExpanded: (id: string) => void;
  canMutate: boolean;
  selectionMode: boolean;
  selectedIds: ReadonlySet<string>;
  onToggleSelection: (id: string) => void;
}

/**
 * The parts of a chat row's tree node that the row RENDERS.
 *
 * Same narrowing as the artifact row, and in the same class for the same
 * reason - which is an ARM behaviour, not a code shape. `CHAT_TREE_KEYS` omits
 * `updatedAt`, so on the doc arm's incremental path a chat's activity never
 * rebuilds the tree and the whole-node read costs nothing. On every FULL
 * projection - which is what the lane arm runs on its record-update paths -
 * `projectTreeSlice` takes each node's `updatedAt` from the record, so activity
 * DOES re-mint this node, and reading the whole thing re-renders the row (and
 * its unmemoized chrome) for a field it does not display.
 *
 * The displayed last-activity time is NOT this: it comes from
 * `useEpicNodeUpdatedAt`, a per-node scalar off the records projection, and it
 * re-renders the row exactly when the time it shows changes. That is correct
 * and stays.
 */
interface ChatRowNodeFacts {
  readonly type: EpicTreeNodeType;
  readonly title: string;
}

function useChatRowNode(nodeId: string): ChatRowNodeFacts | null {
  return useEpicStore(
    useShallow((state: OpenEpicState): ChatRowNodeFacts | null => {
      if (!Object.hasOwn(state.tree.nodeById, nodeId)) return null;
      const node = state.tree.nodeById[nodeId];
      return { type: node.type, title: node.title };
    }),
  );
}

function localTreeNodeLastActiveAt(input: {
  readonly isChat: boolean;
  readonly recordUpdatedAt: number;
  readonly ownerHostId: string | null;
  readonly sessionHostId: string | null;
  readonly cloudChat: CloudChatSummary | null;
  readonly recordHead: ChatRecordHeadStamp | null;
}): number {
  if (!input.isChat) return input.recordUpdatedAt;
  return chatRowLastActiveAt({
    recordUpdatedAt: input.recordUpdatedAt,
    ownerHostId: input.ownerHostId,
    sessionHostId: input.sessionHostId,
    cloudChat: input.cloudChat,
    recordHeadPublishedAt: input.recordHead?.publishedAt ?? null,
  });
}

const ChatNode = memo(function ChatNode(props: ChatNodeProps) {
  const {
    epicId,
    tabId,
    rowKey,
    nodeId,
    depth,
    hasChildren,
    expanded,
    onToggleExpanded,
    canMutate: treeCanMutate,
    selectionMode,
    selectedIds,
    onToggleSelection,
  } = props;
  const node = useChatRowNode(nodeId);
  // A row held from the session this one replaced: shown and openable, never
  // written through until this session's own list answers for it.
  const provisional = useEpicStore((s) => isProvisionalRecordRow(s, nodeId));
  const canMutate = treeCanMutate && !provisional;
  const { openTile } = useEpicTileNavigation();
  // Non-null only where this tree is mounted on a surface that cannot express
  // the desktop open gestures - see `ChatTreeSurface`.
  const surface = useChatTreeSurface();
  const epicHandle = useOpenEpicHandle();

  const deleteChat = useEpicDeleteChat();
  const renameChat = useEpicRenameChat();
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);

  // What this row's default delete dialog says about agents nested under it (they
  // are kept and move to the top level), subscribed to its ANSWER rather than
  // to the record list it is computed from.
  //
  // `useEpicArtifactRecords()` hands back an array whose identity moves whenever
  // ANY record in the epic changes - a body write, a chat token, a timestamp
  // stamp - so every one of these rows re-rendered on every one of those, for a
  // sentence that almost never moves. Measured on the field's shape (40 rows, 12
  // bursted): 40 of 40 re-rendered per burst, bystanders included. `memo` is no
  // defence, because this is the row's OWN subscription rather than a prop.
  //
  // `childrenByParent` and `nodeById` are the normalised structure this sidebar
  // already renders, so the sentence agrees with what the user sees.
  //
  // `useShallow` is required, not decorative: the selector mints a fresh
  // object each call, so without it `useSyncExternalStore` sees a change on
  // every notification and loops. Its fields are a string, a string-or-null
  // and a string, so a shallow compare settles.
  const deleteDisclosure = useEpicStore(
    useShallow((state: OpenEpicState) =>
      describeTreeDeleteDisclosure({
        tree: state.tree,
        kind: "agent",
        includeNestedAgents: false,
        nodeIds: [nodeId],
        nestedAgentsKnown: selectNestedAgentsKnown(state),
      }),
    ),
  );

  const artifactType = node?.type ?? "chat";
  const nodeName = node?.title ?? "";
  // Trailing slot content at rest: a muted relative last-activity time, which
  // the archive/menu controls replace on hover. Read from the PROJECTION, not
  // `node.updatedAt` - the tree node is a lagging copy (see the selector's
  // doc), and using it made this row disagree with the hover card.
  const recordUpdatedAt = useEpicNodeUpdatedAt(nodeId);
  const sharing = useContext(SidebarChatSharingContext);
  const cloudChat = sharing.ownCloudChatByLocalId.get(nodeId) ?? null;
  const pendingMove = useEpicChatPendingMove(nodeId);
  const openableType: OpenableEpicNodeKind | null =
    !pendingMove && isOpenableEpicNodeKind(artifactType) ? artifactType : null;
  // Per-node boolean subscription: re-renders this node only when ITS active
  // state flips, not on every selection.
  const isActive = useIsActiveEpicArtifact(tabId, nodeId);

  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  // The confirmation is this row's own state, so the row stays mounted while
  // it is open, wherever the list scrolls. A rename needs no pin of its own:
  // its input holds focus until a blur commits it, and the focused row stays
  // mounted.
  useVirtualRowPin(rowKey, confirmDeleteOpen);
  const deletePending = deleteChat.isPending;

  const ownerHostId = useEpicNodeHostId(nodeId);
  const sessionHostId = useEpicSessionHostId();
  const mutationHostId = ownerHostId ?? sessionHostId;
  // Gated on the host the archive will be SENT to: a live stand-in when the
  // owner is down, whose manifest this renderer has, rather than an owner that
  // may never have handshaken with it.
  const archiveServingHostId = useRecordWriteServingHostId(
    mutationHostId,
    "epic.setChatArchived",
  );
  const archiveSupported = useHostSupportsMethod(
    archiveServingHostId,
    SET_CHAT_ARCHIVED_METHOD,
  );
  const isArchived = useEpicNodeArchived(nodeId);
  const archiveChat = useEpicArchiveChat();
  const toggleArchive = useCallback(() => {
    if (!canMutate || !archiveSupported) return;
    archiveChat.mutate({
      epicId,
      chatId: nodeId,
      hostId: mutationHostId,
      archived: !isArchived,
    });
  }, [
    archiveChat,
    archiveSupported,
    canMutate,
    epicId,
    isArchived,
    nodeId,
    mutationHostId,
  ]);
  const archivePending = archiveChat.isPending;
  const archiveRow = useMemo<ChatRowArchiveInputs>(
    () => ({
      supported: archiveSupported,
      isArchived,
      pending: archivePending,
      onToggle: toggleArchive,
    }),
    [archiveSupported, isArchived, archivePending, toggleArchive],
  );

  // Declared HERE rather than beside `openRef` below, which is the only other
  // thing that reads it: the record-head lookup is keyed on the record
  // identity `(ownerUserId, chatId)`, and the content clock beneath it needs
  // the head.
  const ownerUserId = useEpicNodeOwnerUserId(nodeId);
  // The record row's publication head, pushed as the owner publishes. For a
  // foreign row it is the freshest content clock there is - fresher than the
  // polled cloud list's `publishedAt` by up to that list's stale window.
  const recordHead = useEpicChatRecordHead(epicId, ownerUserId, nodeId);
  // Own-host rows read the chat store's real activity timestamp. A row owned
  // elsewhere is a metadata replica, so its publication clock - the record
  // head first, then the matching cloud row - supplies the content clock
  // instead.
  const updatedAt = localTreeNodeLastActiveAt({
    isChat: artifactType === "chat",
    recordUpdatedAt,
    ownerHostId,
    sessionHostId,
    cloudChat,
    recordHead,
  });
  const openRef = useChatRowOpenRef({
    epicId,
    nodeId,
    nodeName,
    ownerHostId,
    ownerUserId,
    sessionHostId,
  });

  const selectChatNode = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (isRenaming) return;
      if (openableType === null) return;
      openTile(
        {
          node: openRef(),
          target: { tabId },
          gesture: "single",
          modifiers: modifiersFromMouseEvent(event),
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
      // The opening itself is the tree's, on every surface. A mounting surface
      // only gets to append - the switcher sheet closes here.
      if (surface !== null) surface.onRowActivated();
    },
    // No `nodeId` / `nodeName`: the tile ref is built inside `openRef`, which
    // closes over both and is itself a dependency.
    [openRef, isRenaming, openableType, openTile, surface, tabId],
  );

  const handleDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (isRenaming) return;
      if (openableType === null) return;
      // Host-aware dedupe: a cross-host clone holds one tab per host for the
      // same copied chat id, and `openRef` means this row's own.
      openTile(
        {
          node: { ...openRef(), instanceId: uuidv4() },
          target: { tabId },
          gesture: "double",
          modifiers: modifiersFromMouseEvent(event),
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
    },
    [openRef, isRenaming, openableType, openTile, tabId],
  );

  const handleToggle = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>) => {
      event.stopPropagation();
      onToggleExpanded(nodeId);
    },
    [nodeId, onToggleExpanded],
  );

  // Chat rows only - the hook returns `"registry-rpc"` for every other kind.
  // Read HERE rather than in the shell body because `startRename` needs it:
  // a chat whose rename cannot be sent must never become editable at all.
  const isChat = artifactType === "chat";
  const renameRoute = useChatWriteRoute(isChat, nodeId, "epic.renameChat");
  const archiveRoute = useChatWriteRoute(
    isChat,
    nodeId,
    "epic.setChatArchived",
  );
  const deleteRoute = useChatWriteRoute(isChat, nodeId, "epic.deleteChat");
  // A bot the task cannot lose is not deleted from here either.
  const botDeleteReason = useBotRowDeleteReason(epicId, nodeId);
  const writeRoutes = useMemo<ChatRowWriteRoutes>(
    () => ({ rename: renameRoute, archive: archiveRoute, delete: deleteRoute }),
    [archiveRoute, deleteRoute, renameRoute],
  );
  const startRename = useCallback(() => {
    if (!canMutate) return;
    // The menu entry that calls this is already disabled, so this is the
    // keyboard and double-click path. Refusing to ENTER edit mode is the
    // point: the user is told before they type, not after - a commit-time
    // refusal would silently discard what they wrote.
    if (renameRoute !== "registry-rpc") return;
    setRenameValue(nodeName);
    setIsRenaming(true);
    setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
  }, [canMutate, nodeName, renameRoute, setIsRenaming, setRenameValue]);

  // ASYNC: the doc write's verdict and the rename-stamp check are both round
  // trips now. Callers fire-and-forget it, and a function returning
  // `Promise<void>` is assignable to one returning `void`.
  const commitRename = useCallback(async () => {
    const trimmed = renameValue.trim();
    if (trimmed.length === 0) {
      setIsRenaming(false);
      return;
    }
    if (trimmed === nodeName) {
      setIsRenaming(false);
      return;
    }
    // Settle the editor on COMMIT, not on the ack — same contract as the
    // artifact tree and as `useInlineRename`, which both tab strips rename
    // through. The overlay below is the feedback; a failure toasts and rolls
    // back. This also closes a real hole in the arms that follow: the
    // no-RPC-arm `else` retired the stamp and left the input open forever,
    // because the only `setIsRenaming(false)` lived in the success callback.
    setIsRenaming(false);
    if (isProvisionalRecordRow(epicHandle.store.getState(), nodeId)) return;
    // The optimistic overlay, in place of the `renameArtifact` doc write this
    // used to do. That write no-opped for every registry-backed row — which
    // post chats-off-YJS is most of this tree — so these renames had no local
    // feedback at all. Rationale and the promise-carried retire contract live
    // in `use-rename-canvas-tab.ts`, which this mirrors.
    const requestId = await epicHandle.store
      .getState()
      .beginRenameMutation(nodeId, trimmed);
    const retire = async (outcome: "landed" | "failed"): Promise<void> => {
      if (requestId === null) return;
      await epicHandle.store
        .getState()
        .retirePendingMutation(requestId, outcome);
    };
    const landed = async (): Promise<void> => {
      await retire("landed");
      // The tab snapshot only on settlement - it is a persisted fallback with
      // no rollback path, so a speculative write would preserve a rejected
      // title across restarts - and only while this is still the LATEST
      // stamped rename for the node: settles are unordered, and an older ack
      // landing last must not overwrite the newer snapshot. See
      // `use-rename-canvas-tab.ts`.
      if (
        requestId === null ||
        (await epicHandle.store
          .getState()
          .isLatestRenameStamp(nodeId, requestId))
      ) {
        renameArtifactInTab(tabId, nodeId, trimmed, mutationHostId);
      }
    };
    const failed = async (): Promise<void> => {
      await retire("failed");
    };
    if (artifactType === "chat") {
      settleDetachedEpicMutation(
        renameChat
          .mutateAsync({
            epicId,
            chatId: nodeId,
            title: trimmed,
            hostId: mutationHostId,
          })
          .then(landed, failed),
        "sidebar tree",
        "chat rename settlement",
      );
    } else {
      // No RPC arm for this kind - nothing can ack it, so a lingering stamp
      // would never land; drop it outright. Detached because the retire is a
      // round trip now and there is nothing here that waits on it - which is
      // also why its rejection needs a terminal handler of its own.
      settleDetachedEpicMutation(
        retire("failed"),
        "sidebar tree",
        "retire without an acking RPC",
      );
    }
  }, [
    artifactType,
    epicHandle,
    epicId,
    nodeName,
    nodeId,
    renameArtifactInTab,
    renameChat,
    renameValue,
    mutationHostId,
    setIsRenaming,
    tabId,
  ]);

  const handleRenameKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        // Detached: committing is a round trip now, and a key handler returns
        // synchronously, so nothing on this stack can await the rejection.
        settleDetachedEpicMutation(
          commitRename(),
          "sidebar tree",
          "rename commit",
        );
      } else if (event.key === "Escape") {
        event.preventDefault();
        setIsRenaming(false);
      }
    },
    [commitRename, setIsRenaming],
  );

  const performDelete = () => {
    if (!canMutate || botDeleteReason !== null) return;
    setConfirmDeleteOpen(true);
  };

  const confirmDelete = () => {
    if (artifactType !== "chat") return;
    const now = epicHandle.store.getState();
    if (isProvisionalRecordRow(now, nodeId)) return;
    // A bot this deletes is leaving from here on, so no other bot's archive
    // or delete counts on it.
    const leavingBots = beginBotsDelete(epicId, now, [nodeId]);
    if (leavingBots === null) return;
    const settleBots = (deleted: boolean): void => {
      for (const botId of leavingBots) {
        settleBotDelete(epicId, botId, epicHandle.store, deleted);
      }
    };
    if (botDeleteBlock(now, [nodeId], leavingBotIds(epicId)) !== null) {
      settleBots(false);
      return;
    }
    const rollback = prepareAgentDelete(nodeId);
    const deletion = deleteChat.mutateAsync({
      epicId,
      chatId: nodeId,
      hostId: mutationHostId,
    });
    settleDetachedEpicMutation(
      deletion.then(
        ({ deleted }) => {
          settleBots(deleted);
          if (!deleted) rollback();
          setConfirmDeleteOpen(false);
        },
        () => {
          settleBots(false);
          rollback();
        },
      ),
      "sidebar tree",
      "delete settlement",
    );
  };

  if (node === null) return null;
  if (pendingMove) {
    return (
      <PendingMoveRow
        nodeId={nodeId}
        nodeName={nodeName}
        depth={depth}
        hasChildren={hasChildren}
        expanded={expanded}
        onToggle={handleToggle}
      />
    );
  }

  const rowClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (selectionMode || event.ctrlKey || event.metaKey) {
      event.preventDefault();
      onToggleSelection(nodeId);
      return;
    }
    selectChatNode(event);
  };
  const rowDoubleClick = selectionMode ? noopRowAction : handleDoubleClick;

  return (
    <ChatNodeShell
      epicId={epicId}
      tabId={tabId}
      nodeId={nodeId}
      ownerHostId={ownerHostId}
      nodeName={nodeName}
      artifactType={artifactType}
      depth={depth}
      hasChildren={hasChildren}
      expanded={expanded}
      isActive={isActive}
      canMutate={canMutate}
      updatedAt={updatedAt}
      openableType={openableType}
      isRenaming={isRenaming}
      renameInputRef={renameInputRef}
      renameValue={renameValue}
      onRenameValueChange={setRenameValue}
      // Wrapped rather than passed through: the prop is declared void-returning
      // and `commitRename` is a round trip now. Detaching states that nothing
      // here waits on it, which is what the caller already assumed; settling it
      // is what keeps a failure off the unhandled channel.
      onCommitRename={() => {
        settleDetachedEpicMutation(
          commitRename(),
          "sidebar tree",
          "rename commit",
        );
      }}
      onRenameKeyDown={handleRenameKeyDown}
      onToggle={handleToggle}
      onClick={rowClick}
      onDoubleClick={rowDoubleClick}
      writeRoutes={writeRoutes}
      botDeleteReason={botDeleteReason}
      onStartRename={startRename}
      onPerformDelete={performDelete}
      confirmDeleteOpen={confirmDeleteOpen}
      onConfirmDeleteOpenChange={setConfirmDeleteOpen}
      deleteDisclosure={deleteDisclosure}
      deletePending={deletePending}
      onConfirmDelete={confirmDelete}
      archive={archiveRow}
      selectionMode={selectionMode}
      isSelected={selectedIds.has(nodeId)}
      onToggleSelection={onToggleSelection}
    />
  );
});

interface ChatNodeShellProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly nodeId: string;
  /** Resolved once in the row and threaded down, so the menu entries, the
   *  archive hover button and `startRename` cannot disagree about whether this
   *  row's registry-backed mutations may be sent. */
  readonly writeRoutes: ChatRowWriteRoutes;
  /** Why Delete would take a bot the task cannot lose; `null` when it would not. */
  readonly botDeleteReason: string | null;
  /** The row's OWN owner host, resolved once in `ChatNode` and threaded down
   *  so the leading icon and the archive affordances read the same session. */
  readonly ownerHostId: string | null;
  readonly nodeName: string;
  readonly artifactType: EpicNodeKind;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly isActive: boolean;
  readonly canMutate: boolean;
  readonly updatedAt: number;
  readonly openableType: OpenableEpicNodeKind | null;
  readonly isRenaming: boolean;
  readonly renameInputRef: React.RefObject<HTMLInputElement | null>;
  readonly renameValue: string;
  readonly onRenameValueChange: (value: string) => void;
  readonly onCommitRename: () => void;
  readonly onRenameKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onToggle: (event: React.MouseEvent<HTMLSpanElement>) => void;
  readonly onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onDoubleClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onStartRename: () => void;
  readonly onPerformDelete: () => void;
  readonly confirmDeleteOpen: boolean;
  readonly onConfirmDeleteOpenChange: (open: boolean) => void;
  readonly deleteDisclosure: TreeDeleteDisclosure;
  readonly deletePending: boolean;
  readonly onConfirmDelete: () => void;
  readonly archive: ChatRowArchiveInputs;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
}

/**
 * Archive state for a row whose host does not support the method. A frozen
 * module constant so the non-archivable branch allocates nothing per row.
 */
const CHAT_ROW_ARCHIVE_ABSENT: ChatRowArchiveDecision = Object.freeze({
  entry: null,
  showButton: false,
});

/**
 * Hookless dispatcher. Its only job is to keep `useChatRowOwnStatusKind` -
 * which costs an indicator read, an awareness read, a session-handle lookup and
 * two store subscriptions PER ROW - off every row whose host cannot archive
 * anyway. Hooks cannot be called conditionally, so the condition has to be a
 * component boundary.
 *
 * This matters most exactly when the feature is newest: until the host RPC
 * ships, NO host advertises the method, so without this split every row in
 * every sidebar would pay for a status resolution that is then discarded. It
 * also preserves the constraint that the open-chat session read is "paid by
 * those few rows rather than by every row".
 */
function ChatNodeShell(props: ChatNodeShellProps) {
  if (props.archive.supported) return <ChatNodeShellArchivable {...props} />;
  return <ChatNodeShellBody {...props} decision={CHAT_ROW_ARCHIVE_ABSENT} />;
}

/** The archive-capable arm: resolves the row's status kind, then renders. */
function ChatNodeShellArchivable(props: ChatNodeShellProps) {
  // Resolved once per row and used by both archive affordances, so the hover
  // button and the menu entry can never disagree about whether this row is
  // busy. Same lattice the leading status icon renders from.
  const status = useChatRowOwnStatusKind({
    epicId: props.epicId,
    nodeId: props.nodeId,
    ownerHostId: props.ownerHostId,
    artifactType: props.artifactType,
  });
  const chatKind = useChatTitleKind(props.nodeId);
  return (
    <ChatNodeShellBody
      {...props}
      decision={chatRowArchiveState({
        chatKind,
        canMutate: props.canMutate,
        isArchived: props.archive.isArchived,
        archivePending: props.archive.pending,
        status,
        selectionMode: props.selectionMode,
        isRenaming: props.isRenaming,
        hasChildren: props.hasChildren,
        expanded: props.expanded,
      })}
    />
  );
}

function ChatNodeShellBody(
  props: ChatNodeShellProps & { readonly decision: ChatRowArchiveDecision },
) {
  const motion = useTreeRowMotion();
  const {
    epicId,
    tabId,
    nodeId,
    ownerHostId,
    nodeName,
    artifactType,
    depth,
    hasChildren,
    expanded,
    isActive,
    canMutate,
    updatedAt,
    isRenaming,
    renameInputRef,
    renameValue,
    onRenameValueChange,
    onCommitRename,
    onRenameKeyDown,
    onToggle,
    onClick,
    onDoubleClick,
    onStartRename,
    onPerformDelete,
    confirmDeleteOpen,
    onConfirmDeleteOpenChange,
    deleteDisclosure,
    deletePending,
    onConfirmDelete,
    archive: archiveRow,
    selectionMode,
    isSelected,
    onToggleSelection,
  } = props;

  // "New child agent" opens the shared New Conversation modal seeded with this
  // row as the parent - the same action the standalone hover "+" used to
  // trigger, now consolidated into the row menu (right-click + ⋯) so there is a
  // single hover affordance. It preserves the modal's remembered interface,
  // matching the top-level new-agent trigger.
  const openNewConversationModal = useNewConversationModalOpenStore(
    (state) => state.open,
  );
  const childCreateSurface = useChatTreeSurface();
  const handleNewChildAgent = useCallback(() => {
    if (!canMutate) return;
    // The surface (the phone sheet) creates the agent itself, exactly as its
    // root "+" does - root and child create must answer identically.
    if (childCreateSurface !== null) {
      childCreateSurface.startNewChat(nodeId);
      return;
    }
    openNewConversationModal({
      epicId,
      tabId,
      placement: null,
      parentId: nodeId,
      // Names no host, exactly like the panel's own `+`: the modal resolves
      // this Epic's placement memory (last created chat's host, else the
      // session's host) with the picker live. The PARENT row's owner host is
      // deliberately not passed - naming it would freeze the picker and
      // a child is not required to live on its parent's machine.
      hostId: null,
    });
  }, [
    canMutate,
    childCreateSurface,
    epicId,
    nodeId,
    openNewConversationModal,
    tabId,
  ]);
  const sharing = useChatRowSharing(epicId, nodeId, artifactType, canMutate);
  const { writeRoutes } = props;
  // The hover button is the SECOND dispatcher of `epic.setChatArchived`, so
  // gating only the menu entry would leave a one-click path to an RPC that
  // cannot be sent. It is withdrawn rather than disabled, which is this
  // file's existing rule for it - see `chatRowArchiveState`: the button is a
  // pointer shortcut that may only appear on an otherwise-quiet row, and "the
  // entry, not the button, carries the explanation".
  const decision: ChatRowArchiveDecision =
    writeRoutes.archive !== "registry-rpc" && props.decision.showButton
      ? { ...props.decision, showButton: false }
      : props.decision;
  const copyIdEntry = useSidebarCopyIdMenuEntry(nodeId);
  const showRowMenu = !isRenaming && !selectionMode;
  const rowMenuEntries = chatRowMenuEntries({
    copyIdEntry,
    nodeId,
    canMutate,
    writeRoutes,
    botDeleteReason: props.botDeleteReason,
    childCreateSurface,
    archiveEntry: decision.entry,
    sharingEntry: sharing.entry,
    onNewChildAgent: handleNewChildAgent,
    onStartRename,
    onToggleArchive: archiveRow.onToggle,
    onToggleSharing: sharing.onToggle,
    onPerformDelete,
  });

  return (
    <m.div
      layout={motion.layout}
      exit={motion.exit}
      transition={motion.transition}
    >
      <SidebarReparentRowDropWrapper
        epicId={epicId}
        viewTabId={tabId}
        nodeId={nodeId}
        panelId="chats"
        contextMenu={
          showRowMenu ? (
            <ContextMenuContent>
              <SidebarContextMenuItems entries={rowMenuEntries} />
            </ContextMenuContent>
          ) : null
        }
      >
        {isRenaming ? (
          <ChatRenameRow
            epicId={epicId}
            depth={depth}
            ownerHostId={ownerHostId}
            artifactType={artifactType}
            renameInputRef={renameInputRef}
            renameValue={renameValue}
            onRenameValueChange={onRenameValueChange}
            onBlur={onCommitRename}
            onKeyDown={onRenameKeyDown}
            nodeName={nodeName}
            nodeId={nodeId}
            isArchived={archiveRow.isArchived}
          />
        ) : (
          <ChatRowButton
            epicId={epicId}
            viewTabId={tabId}
            nodeId={nodeId}
            nodeName={nodeName}
            artifactType={artifactType}
            depth={depth}
            isActive={isActive}
            updatedAt={updatedAt}
            hasChildren={hasChildren}
            expanded={expanded}
            onToggle={onToggle}
            onClick={onClick}
            onDoubleClick={onDoubleClick}
            selectionMode={selectionMode}
            isSelected={isSelected}
            onToggleSelection={onToggleSelection}
            isArchived={archiveRow.isArchived}
            reserveArchiveSlot={decision.showButton || archiveRow.pending}
            showSharedIndicator={sharing.showIndicator}
          />
        )}

        {decision.showButton || archiveRow.pending ? (
          <ChatRowArchiveButton
            nodeId={nodeId}
            nodeName={nodeName}
            isArchived={archiveRow.isArchived}
            pending={archiveRow.pending}
            onToggle={archiveRow.onToggle}
          />
        ) : null}

        {showRowMenu ? (
          <ChatMoreMenu
            nodeId={nodeId}
            nodeName={nodeName}
            entries={rowMenuEntries}
          />
        ) : null}
      </SidebarReparentRowDropWrapper>
      <AgentDeleteConfirmDialog
        nodeId={nodeId}
        blockedReason={props.botDeleteReason}
        open={confirmDeleteOpen}
        onOpenChange={onConfirmDeleteOpenChange}
        title={`Delete ${EPIC_NODE_SENTENCE_NOUNS[artifactType]} "${nodeName}"?`}
        description={deleteDisclosure.description}
        cascadeSummary={deleteDisclosure.cascadeSummary}
        cascadeNestedUnder={deleteDisclosure.cascadeNestedUnder}
        actionLabel="Delete"
        isPending={deletePending}
        onConfirm={onConfirmDelete}
      />
    </m.div>
  );
}

function SidebarRowCheckbox(props: {
  readonly inputId: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
}) {
  const { inputId, nodeId, nodeName, isSelected, onToggleSelection } = props;
  return (
    <span className="relative flex size-4 shrink-0">
      <input
        id={inputId}
        type="checkbox"
        checked={isSelected}
        aria-label={`Select ${nodeName}`}
        data-testid={`epic-sidebar-select-${nodeId}`}
        className="peer absolute inset-0 m-0 size-4 cursor-pointer opacity-0"
        onChange={() => {
          onToggleSelection(nodeId);
        }}
      />
      <span
        aria-hidden
        className={cn(
          "pointer-events-none flex size-4 items-center justify-center rounded-sm border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50",
          isSelected
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border bg-background text-transparent peer-hover:border-foreground",
        )}
      >
        <Check className="size-3" />
      </span>
    </span>
  );
}

/**
 * Leading icon for a sidebar row - the row's single status surface now that no
 * trailing chip exists. A COLLAPSED PARENT resolves its hidden descendants'
 * rollup here too: that rollup used to live in the trailing slot, and dropping
 * the slot without rehoming it would leave a failure inside a collapsed subtree
 * with nowhere to surface.
 */
function ChatRowLeadingIcon(props: {
  readonly epicId: string;
  readonly nodeId: string;
  /** The row's OWN owner host, off its projection row - see
   *  {@link ChatRowOwnLeadingIcon}. */
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}) {
  // In the Bots panel a worker's leading mark says what runs it; its state
  // sits at the row's end (`BotsWorkerStateMark`).
  const inBotsLayout = use(ChatTreeBotsLayoutContext) !== null;
  if (inBotsLayout && props.artifactType === "chat") {
    return <BotsWorkerIcon nodeId={props.nodeId} />;
  }
  if (props.hasChildren && !props.expanded) {
    return (
      <ChatRowLeadingIconWithNestedRollup
        epicId={props.epicId}
        nodeId={props.nodeId}
        ownerHostId={props.ownerHostId}
        artifactType={props.artifactType}
      />
    );
  }
  return (
    <ChatRowOwnLeadingIcon
      epicId={props.epicId}
      nodeId={props.nodeId}
      ownerHostId={props.ownerHostId}
      artifactType={props.artifactType}
    />
  );
}

/**
 * Leading slot for a collapsed parent. Merges the parent's own status with the
 * hidden descendants' rollup on the shared ladder: the more urgent one owns the
 * slot, ties go to the parent - so a hidden failure can never sit invisible
 * behind a parent that is merely running. When the parent's own status wins it
 * renders the same icon a leaf row shows. Mounted only for collapsed parents,
 * so rows without a rollup carry none of these subscriptions.
 */
const ChatRowLeadingIconWithNestedRollup = memo(
  function ChatRowLeadingIconWithNestedRollup(props: {
    readonly epicId: string;
    readonly nodeId: string;
    readonly ownerHostId: string | null;
    readonly artifactType: EpicNodeKind;
  }) {
    const rollup = useChatDescendantStatus({
      epicId: props.epicId,
      nodeId: props.nodeId,
    });
    const activityTiers = useEpicAgentActivityTiers();
    const selfIndicator = useSurfaceNotificationIndicatorState(
      { epicId: props.epicId, chatId: props.nodeId },
      props.ownerHostId,
    );
    if (rollup !== null) {
      const selfTier = activityTiers.get(props.nodeId);
      const selfRank = chatSelfStatusRank(selfIndicator, selfTier);
      if (CHAT_STATUS_RANKS[rollup.kind] > selfRank) {
        return <NestedChatStatusIcon nodeId={props.nodeId} rollup={rollup} />;
      }
    }
    return (
      <ChatRowOwnLeadingIcon
        epicId={props.epicId}
        nodeId={props.nodeId}
        ownerHostId={props.ownerHostId}
        artifactType={props.artifactType}
      />
    );
  },
);

/**
 * A row's OWN identity/status glyph, ignoring any descendants. Chat rows get
 * the status-aware chat glyph, and any other node kind its static registry
 * glyph.
 */
function ChatRowOwnLeadingIcon(props: {
  readonly epicId: string;
  readonly nodeId: string;
  /**
   * The row's OWN owner host, read off its projection row rather than from a
   * tab binding: a sidebar row is not inside any `TabHostProvider`, and the
   * tree deliberately lists chats owned by connected PEER hosts alongside
   * this machine's. `chatId` is host-minted, so without the row's own host the
   * status read could land on a same-id chat living on a different machine.
   */
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
}) {
  const inBotsLayout = use(ChatTreeBotsLayoutContext) !== null;
  if (inBotsLayout && props.artifactType === "chat") {
    return <BotsWorkerIcon nodeId={props.nodeId} />;
  }
  if (props.artifactType === "chat") {
    // No idle-slot override: `ChatProgressIcon` falls back to the plain chat
    // glyph (per-type icon color included) and stays authoritative for
    // read-only, activity, approval, failure, and completion states. Chat rows
    // deliberately do NOT wear the harness brand - a column of multi-colored
    // provider marks reads as noise; the harness is surfaced in the row's
    // tooltip, header, and composer instead.
    return (
      <ChatProgressIcon
        epicId={props.epicId}
        chatId={props.nodeId}
        hostId={props.ownerHostId}
        className={undefined}
        mutedClassName="text-muted-foreground/70"
        testId="chat-sidebar-spinner"
        defaultIcon={undefined}
      />
    );
  }
  return <StaticSidebarNodeIcon artifactType={props.artifactType} />;
}

/** `listeners` as a row takes them: the pointer's alone, or all of them. */
function rowDragListeners(
  listeners: DraggableSyntheticListeners,
  pointerOnly: boolean,
): DraggableSyntheticListeners {
  if (!pointerOnly || listeners === undefined) return listeners;
  const { onPointerDown } = listeners;
  return { onPointerDown };
}

/**
 * A worker's leading mark in the Bots panel, where threads and workers sit
 * under one bot: the mark of the harness that runs it, else the worker mark.
 */
function BotsWorkerIcon(props: { readonly nodeId: string }) {
  const harnessId = useEpicChatHarnessId(props.nodeId);
  if (harnessId !== null && Object.hasOwn(PROVIDER_ICON_CONFIG, harnessId)) {
    return <HarnessIcon harnessId={harnessId} />;
  }
  return <WorkerMark className="size-4" />;
}

/**
 * What a worker's row ends with in the Bots panel, before its time: its state
 * and its "Failed" tag. Nothing elsewhere.
 */
function BotsWorkerEndMarks(props: {
  readonly epicId: string;
  readonly nodeId: string;
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}) {
  const inBotsLayout = use(ChatTreeBotsLayoutContext) !== null;
  const failed = use(ChatTreeFailedIdsContext).has(props.nodeId);
  if (!inBotsLayout || props.artifactType !== "chat") return null;
  return (
    <>
      <BotsWorkerStateMark
        epicId={props.epicId}
        nodeId={props.nodeId}
        ownerHostId={props.ownerHostId}
        artifactType={props.artifactType}
        collapsed={props.hasChildren ? !props.expanded : false}
      />
      {failed ? <SideTabFailedChip /> : null}
    </>
  );
}

/**
 * A worker's state at its row's end in the Bots panel, where its leading
 * mark is its harness: the working dots while it works, the needs-you dot
 * while it waits on the person. A collapsed worker says what its hidden
 * workers do when that outranks its own state, as the tree's leading slot
 * does. A failure is the row's "Failed" tag.
 */
function BotsWorkerStateMark(props: {
  readonly epicId: string;
  readonly nodeId: string;
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
  readonly collapsed: boolean;
}) {
  if (props.collapsed) return <BotsCollapsedWorkerStateMark {...props} />;
  return <BotsOwnWorkerStateMark {...props} />;
}

function BotsOwnWorkerStateMark(props: {
  readonly epicId: string;
  readonly nodeId: string;
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
}) {
  const { kind } = useChatRowOwnStatusKind(props);
  switch (kind) {
    case "working":
    case "background":
      return <WorkingDots />;
    case "approval":
    case "interview":
    case "fork":
      return <NeedsYouDot />;
    default:
      return null;
  }
}

function BotsCollapsedWorkerStateMark(props: {
  readonly epicId: string;
  readonly nodeId: string;
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
}) {
  const rollup = useChatDescendantStatus({
    epicId: props.epicId,
    nodeId: props.nodeId,
  });
  const activityTiers = useEpicAgentActivityTiers();
  const selfIndicator = useSurfaceNotificationIndicatorState(
    { epicId: props.epicId, chatId: props.nodeId },
    props.ownerHostId,
  );
  if (rollup !== null) {
    const selfRank = chatSelfStatusRank(
      selfIndicator,
      activityTiers.get(props.nodeId),
    );
    if (CHAT_STATUS_RANKS[rollup.kind] > selfRank) {
      return <NestedChatStatusIcon nodeId={props.nodeId} rollup={rollup} />;
    }
  }
  return <BotsOwnWorkerStateMark {...props} />;
}

function StaticSidebarNodeIcon(props: { readonly artifactType: EpicNodeKind }) {
  const icon = useNodeIconDisplay(props.artifactType);
  const Icon = EPIC_NODE_ICONS[props.artifactType];
  return <Icon aria-hidden className={icon.className} style={icon.style} />;
}

interface ChatRenameRowProps {
  readonly epicId: string;
  readonly depth: number;
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
  readonly renameInputRef: React.RefObject<HTMLInputElement | null>;
  readonly renameValue: string;
  readonly onRenameValueChange: (value: string) => void;
  readonly onBlur: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly nodeName: string;
  readonly nodeId: string;
  readonly isArchived: boolean;
}

function ChatRenameRow(props: ChatRenameRowProps) {
  const {
    epicId,
    depth,
    ownerHostId,
    artifactType,
    renameInputRef,
    renameValue,
    onRenameValueChange,
    onBlur,
    onKeyDown,
    nodeName,
    nodeId,
  } = props;
  // Scaffold parity with the display row: the same chevron spacer and leading
  // icon sit centered beside a column whose single line is the rename input, so
  // nothing shifts horizontally or vertically between viewing and renaming.
  return (
    <div
      data-sidebar-node-id={nodeId}
      className={cn(
        "flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1",
        props.isArchived && ARCHIVED_ROW_CLASS,
        SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
      )}
      style={{
        paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px`,
      }}
    >
      <TreeChevronSpacer />
      <ChatRowLeadingIconSlot>
        {/* Deliberately the OWN-status variant, not the rollup-aware one: the
            pre-refactor rename row rendered a non-rollup icon slot, so renaming
            keeps showing this row's own status rather than a descendant's. */}
        <ChatRowOwnLeadingIcon
          epicId={epicId}
          nodeId={nodeId}
          ownerHostId={ownerHostId}
          artifactType={artifactType}
        />
      </ChatRowLeadingIconSlot>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <input
            ref={renameInputRef}
            value={renameValue}
            onChange={(e) => {
              onRenameValueChange(e.target.value);
            }}
            onBlur={onBlur}
            onKeyDown={onKeyDown}
            className="min-w-0 flex-1 border-0 bg-transparent text-ui-sm text-foreground outline-none focus:ring-1 focus:ring-ring rounded px-1"
            aria-label={`Rename ${nodeName}`}
            data-testid={`epic-sidebar-rename-input-${nodeId}`}
          />
        </div>
      </div>
    </div>
  );
}

interface ChatRowButtonProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly artifactType: EpicNodeKind;
  readonly depth: number;
  readonly isActive: boolean;
  readonly updatedAt: number;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly onToggle: (event: React.MouseEvent<HTMLSpanElement>) => void;
  readonly onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onDoubleClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
  readonly isArchived: boolean;
  /**
   * Whether the row must reserve hover pad-right for a SECOND trailing control
   * (the archive button) beside the "..." trigger, so the title truncates
   * clear of both instead of running underneath.
   */
  readonly reserveArchiveSlot: boolean;
  readonly showSharedIndicator: boolean;
}

/**
 * The row button's accessible name. Its explicit `aria-label` replaces the
 * subtree as the name, so every state a glyph inside the row shows visually
 * (archived prefix, offline lock) has to be restated here or a keyboard /
 * screen-reader user never receives it - the lock's tooltip is hover-or-focus
 * on a trigger that is not focusable.
 */
function describeOfflineLockForAria(
  lock: OfflineRowLock | null,
  sandboxLine: string | null,
): string | null {
  if (lock === null) return null;
  if (sandboxLine !== null) return sandboxLine;
  if (lock.reason === "host-older-than-data") {
    return `on ${lock.hostLabel}, needs a host update, opens read-only`;
  }
  return `on ${lock.hostLabel}, offline, opens read-only`;
}

function chatRowAriaLabel(input: {
  readonly nodeName: string;
  readonly isArchived: boolean;
  /** Tagged as failed, in the Bots panel. */
  readonly failed: boolean;
  readonly sharedWithTask: boolean;
  readonly offlineLock: OfflineRowLock | null;
  /** The owner sandbox's line, which replaces the offline wording. */
  readonly sandboxLine: string | null;
  readonly ownerNotReachable: boolean;
  /** The Bots tab's row line for a chat read-only or set aside, if any. */
  readonly powersLine: string | null;
}): string {
  const stateSuffix = [
    input.failed ? "failed" : null,
    input.isArchived ? "archived" : null,
    input.sharedWithTask ? "shared with task" : null,
    describeOfflineLockForAria(input.offlineLock, input.sandboxLine),
    input.powersLine,
    input.ownerNotReachable ? TASK_HOST_UNREACHABLE_LINE : null,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");
  return stateSuffix.length > 0
    ? `${input.nodeName}, ${stateSuffix}`
    : input.nodeName;
}

/**
 * The lock a chat row shows when it opens its published copy: its transcript
 * was replicated to the cloud, so an owner that cannot serve it still leaves
 * something to read, and the row says so before the click.
 *
 * Carrying the lock rather than deriving it at each of the two render sites is
 * what stops the tooltip and the accessible name from telling a reader two
 * different stories about the same row.
 */
type OfflineRowLock = {
  readonly hostLabel: string;
  /**
   * WHY the row is locked. `owner-offline` is the original case.
   * `host-older-than-data` is a chat
   * whose owner is up but runs a build older than this epic's chat store
   * (`HOST_OLDER_THAN_DATA`): "offline" would send the reader to wake a
   * machine that is already answering, so the copy names the host update
   * instead.
   */
  readonly reason: "owner-offline" | "host-older-than-data";
};

/** Whether a lock opens a chat's published copy because its owner is out. */
function opensCopyWhileOwnerOffline(lock: OfflineRowLock | null): boolean {
  return lock?.reason === "owner-offline";
}

/**
 * The tooltip for {@link OfflineRowLock}, in that promise's own words. A
 * sandbox owner says its own line instead of "offline".
 */
function offlineRowLockTooltip(
  lock: OfflineRowLock,
  sandboxLine: string | null,
  chatKind: ChatTitleKind,
): string {
  if (sandboxLine !== null)
    return `${sandboxLine} Opens read-only from the last published copy.`;
  if (lock.reason === "host-older-than-data") {
    return `Lives on ${lock.hostLabel}, which needs a host update to read this ${chatNoun(chatKind)}. Opens read-only from the last published copy.`;
  }
  return `Lives on ${lock.hostLabel}, which is offline. Opens read-only from the last published copy.`;
}

/**
 * The hover card's reach line, or `null`: the card hangs a section under any
 * non-null content, so an absent fact must be `null` and not an empty element.
 */
function reachHoverContent(ownerNotReachable: boolean): ReactElement | null {
  return ownerNotReachable ? <AgentReachHoverLine /> : null;
}

/** Who started a team computer's chat, then the reach line. */
function chatRowHoverContent(
  hostId: string | null,
  starterUserId: string | null,
  ownerNotReachable: boolean,
): ReactElement | null {
  const reach = reachHoverContent(ownerNotReachable);
  if (hostId === null || starterUserId === null) return reach;
  const startedBy = (
    <ChatRowStartedBy hostId={hostId} starterUserId={starterUserId} />
  );
  return reach === null ? (
    startedBy
  ) : (
    <>
      {startedBy}
      {reach}
    </>
  );
}

// Only chats own a resource-tracked process tree; other node kinds (specs,
// tickets, …) never carry a resource snapshot.
function resourceOwnerKindForNode(
  artifactType: EpicNodeKind,
): ResourceOwnerKindWire | null {
  return artifactType === "chat" ? "chat" : null;
}

function AgentRoleBadgesForOwner(props: {
  readonly ownerKind: ResourceOwnerKindWire | null;
  readonly claims: readonly RoleClaim[];
}) {
  if (props.ownerKind === null) return null;
  return <AgentRoleBadges claims={props.claims} />;
}

function ChatRowButton(props: ChatRowButtonProps) {
  const {
    epicId,
    viewTabId,
    nodeId,
    nodeName,
    artifactType,
    depth,
    isActive,
    updatedAt,
    hasChildren,
    expanded,
    onToggle,
    onClick,
    onDoubleClick,
    selectionMode,
    isSelected,
    onToggleSelection,
    isArchived,
    reserveArchiveSlot,
    showSharedIndicator,
  } = props;
  const failed = use(ChatTreeFailedIdsContext).has(nodeId);
  const rowChatKind = useChatTitleKind(nodeId);
  const resourceOwnerKind = resourceOwnerKindForNode(artifactType);
  const roleClaims = useEpicAgentRoleClaims(nodeId);
  const placement = useColumnOverlayPlacement("row");
  const popoverSide = placement?.side ?? "right";
  const ownerHostId = useEpicNodeHostId(nodeId);
  // Session host as the fallback, for the same reason `ChatNode` opens with
  // it: the drag payload names the host the dropped tile binds to.
  const sessionHostId = useEpicSessionHostId();
  const sourceHostId = ownerHostId ?? sessionHostId;
  // Same lock the cloud rows carry, driven by the same signal: a CHAT row
  // whose owner host is unreachable is readonly here (its click opens the
  // published copy), and the row must say so before the click. State, not
  // provenance - reachable-owner rows stay lock-free whatever host they
  // live on. The SAME predicate `ChatNode` builds the click's ref from, so
  // the lock can never promise a published copy the click will not open.
  const ownerReachability = useHostReachability(
    ownerHostId ?? UNKNOWN_HOST_PLACEHOLDER,
  );
  const rowOwnerUserId = useEpicNodeOwnerUserId(nodeId);
  const starterUserId = useTeamChatRowStarter({
    epicId,
    chatId: nodeId,
    isChat: artifactType === "chat",
    hostId: ownerHostId,
    ownerUserId: rowOwnerUserId,
  });
  const ownerIsUnreachable = ownerReachability.status === "unreachable";
  // Reach, not connectivity: the owner host is another principal's. Independent
  // of the lock above, which is liveness.
  const ownerNotReachable = useOwnerHostNotReachable(ownerHostId);
  // The reachable-but-too-old owner (`HOST_OLDER_THAN_DATA`), read from the
  // same registry `ChatNode` builds the click's ref from.
  const ownerRefusesStore = useHostRefusesEpicStore(ownerHostId, epicId);
  // A CHAT whose owner is a sandbox at rest opens live (the pool serves it),
  // so its lock reads the same narrowed verdict the click does.
  const ownerSandboxOpensLive = useOwnerSandboxOpensLive(ownerHostId);
  const chatOwnerIsUnreachable = ownerIsUnreachable && !ownerSandboxOpensLive;
  const offlineLock = useMemo<OfflineRowLock | null>(() => {
    if (
      chatOpensPublishedCopy({
        isChat: artifactType === "chat",
        ownerHostId,
        ownerUserId: rowOwnerUserId,
        ownerIsUnreachable: chatOwnerIsUnreachable,
        ownerRefusesStore,
      })
    ) {
      return {
        hostLabel: ownerReachability.hostLabel,
        // Offline outranks the store verdict: a host that is not answering
        // is the fact a reader can act on now, and the refusal is only
        // known to hold for a build that is currently running.
        reason: chatOwnerIsUnreachable
          ? "owner-offline"
          : "host-older-than-data",
      };
    }
    return null;
  }, [
    artifactType,
    chatOwnerIsUnreachable,
    ownerHostId,
    ownerReachability.hostLabel,
    ownerRefusesStore,
    rowOwnerUserId,
  ]);
  const sandboxLine = useChatSandboxRowLine(
    ownerHostId,
    opensCopyWhileOwnerOffline(offlineLock),
  );
  // Why the chat is read-only or set aside while the task's chats are
  // updated, as the Bots tab says it. A row whose published copy opens keeps
  // its own lock, which already says it opens read-only.
  const powersMark = useAgentPowersMark(
    nodeId,
    ownerHostId,
    artifactType,
    offlineLock !== null,
  );
  // A row whose move cannot be sent is still dragged onto a message box to
  // mention it; it is only never moved.
  const reparentBlocked = useSidebarReparentBlocked(nodeId, sessionHostId);
  const dragData = useMemo<EpicCanvasSidebarNodeDragData | null>(
    () =>
      sourceHostId === null
        ? null
        : {
            kind: SIDEBAR_NODE_DND_TYPE,
            epicId,
            viewTabId,
            hostId: sourceHostId,
            nodeId,
            mentionOnly: reparentBlocked,
          },
    [epicId, nodeId, reparentBlocked, sourceHostId, viewTabId],
  );
  const dragDisabled = useDragSourceDisabled();
  const {
    attributes,
    listeners,
    setNodeRef: dragRef,
    isDragging,
  } = useDraggable({
    id: getPaneScopedDndId(viewTabId, getSidebarNodeDragId(nodeId)),
    disabled: dragDisabled || selectionMode || dragData === null,
    data: dragData ?? undefined,
  });
  const selectionChevronToggle = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>) => {
      event.preventDefault();
      onToggle(event);
    },
    [onToggle],
  );
  const navigatorResourceMetrics = useNavigatorResourceMetrics();
  const ownerKind = useEpicNodeOwnerKind(nodeId);
  // In the Bots panel a row drags by pointer only, as its bot and thread rows
  // do, so Enter and Space open it.
  const pointerDragOnly = use(ChatTreeBotsLayoutContext) !== null;

  const showRowControls = !selectionMode;
  const revealRowControls = useRevealRowControls();
  const rowClassName = chatRowClassName({
    isDragging,
    showRowControls,
    reserveArchiveSlot,
    selectionMode,
    isArchived,
    isActive,
    revealRowControls,
  });
  const selectionInputId = useId();
  if (selectionMode) {
    const selectionRow = (
      <label
        htmlFor={selectionInputId}
        ref={dragRef}
        data-testid={`epic-sidebar-item-${nodeId}`}
        data-sidebar-node-id={nodeId}
        data-artifact-type={artifactType}
        className={rowClassName}
        style={{
          paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px`,
        }}
      >
        <ChatRowView
          chevron={
            <NodeChevron
              hasChildren={hasChildren}
              expanded={expanded}
              onToggle={selectionChevronToggle}
            />
          }
          selection={
            <SidebarRowCheckbox
              inputId={selectionInputId}
              nodeId={nodeId}
              nodeName={nodeName}
              isSelected={isSelected}
              onToggleSelection={onToggleSelection}
            />
          }
          leadingIcon={
            <ChatRowLeadingIcon
              epicId={epicId}
              nodeId={nodeId}
              ownerHostId={ownerHostId}
              artifactType={artifactType}
              hasChildren={hasChildren}
              expanded={expanded}
            />
          }
          nodeName={nodeName}
          isArchived={isArchived}
          badges={
            <AgentRoleBadgesForOwner
              ownerKind={resourceOwnerKind}
              claims={roleClaims}
            />
          }
        />
      </label>
    );
    // No owner metadata while bulk-selecting, so this reduces to the role
    // tooltip - the same one this branch rendered inline before.
    return (
      <AgentHoverTooltip
        trigger={selectionRow}
        epicId={epicId}
        nodeId={nodeId}
        nodeName={nodeName}
        hostId={null}
        // No host to be unreachable: this arm passes `hostId: null`, so the
        // metadata outcome is already out of reach.
        ownerHostUnreachable={false}
        ownerKind={null}
        roleClaims={roleClaims}
        extraContent={null}
        side={popoverSide}
      />
    );
  }

  const button = (
    <button
      ref={dragRef}
      {...attributes}
      {...rowDragListeners(listeners, pointerDragOnly)}
      // dnd-kit marks a row whose drag is off (always, on touch) as
      // aria-disabled, which a screen reader reads as the row's own state;
      // the row still opens.
      aria-disabled={undefined}
      type="button"
      // Explicit, so the row's accessible name is its title plus archive state
      // rather than a concatenation of every resource chip and timestamp.
      aria-label={chatRowAriaLabel({
        nodeName,
        isArchived,
        failed,
        sharedWithTask: showSharedIndicator,
        offlineLock,
        sandboxLine,
        ownerNotReachable,
        powersLine: powersMark.line,
      })}
      data-testid={`epic-sidebar-item-${nodeId}`}
      data-sidebar-node-id={nodeId}
      data-artifact-type={artifactType}
      className={rowClassName}
      style={{
        paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px`,
      }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <ChatRowView
        chevron={
          <NodeChevron
            hasChildren={hasChildren}
            expanded={expanded}
            onToggle={onToggle}
          />
        }
        selection={null}
        leadingIcon={
          <ChatRowLeadingIcon
            epicId={epicId}
            nodeId={nodeId}
            ownerHostId={ownerHostId}
            artifactType={artifactType}
            hasChildren={hasChildren}
            expanded={expanded}
          />
        }
        nodeName={nodeName}
        isArchived={isArchived}
        badges={
          <>
            {showSharedIndicator ? (
              <LazySidebarTooltipWrapper
                label={SHARED_WITH_TASK_TOOLTIP}
                side="top"
                sideOffset={undefined}
                align={undefined}
              >
                <Users
                  className="size-3 shrink-0 text-muted-foreground"
                  data-testid={`epic-sidebar-shared-${nodeId}`}
                  aria-hidden
                />
              </LazySidebarTooltipWrapper>
            ) : null}
            {offlineLock !== null ? (
              <LazySidebarTooltipWrapper
                label={offlineRowLockTooltip(
                  offlineLock,
                  sandboxLine,
                  rowChatKind,
                )}
                side={popoverSide}
                sideOffset={undefined}
                align={placement?.align}
              >
                <Lock
                  className="size-3 shrink-0 text-muted-foreground"
                  data-testid={`epic-sidebar-tree-lock-${nodeId}`}
                  // Decoration: the row button's explicit `aria-label` REPLACES
                  // its subtree as the accessible name, so a label here could
                  // never reach assistive technology - the offline state rides
                  // the row's own name instead (see `chatRowAriaLabel`).
                  aria-hidden
                />
              </LazySidebarTooltipWrapper>
            ) : null}
            <AgentPowersMark
              powers={powersMark.powers}
              chatId={nodeId}
              testId={`epic-sidebar-tree-powers-${nodeId}`}
            />
            <AgentReachRowMark
              ownerHostId={ownerHostId}
              testId={`epic-sidebar-tree-reach-${nodeId}`}
            />
            <AgentRoleBadgesForOwner
              ownerKind={resourceOwnerKind}
              claims={roleClaims}
            />
            <NavigatorResourceHotspotChip
              owner={
                resourceOwnerKind === null
                  ? null
                  : {
                      epicId,
                      kind: resourceOwnerKind,
                      ownerId: nodeId,
                      hostId: null,
                    }
              }
              metrics={navigatorResourceMetrics}
              className={undefined}
            />
            <BotsWorkerEndMarks
              epicId={epicId}
              nodeId={nodeId}
              ownerHostId={ownerHostId}
              artifactType={artifactType}
              hasChildren={hasChildren}
              expanded={expanded}
            />
            {/* Completes the control SWAP: while the archive button is mounted,
              revealing the controls removes the idle-time slot from layout so
              the title can use every pixel before the reserved action strip.
              Scoped to this trailing span only - the leading icon sits outside
              it, so the swap never blanks the row's status glyph. */}
            <span
              className={cn(
                "flex-none",
                reserveArchiveSlot &&
                  "group-hover/tree-item:hidden group-focus-within/tree-item:hidden group-has-[[data-state=open]]/tree-item:hidden",
              )}
            >
              <ChatRowIdleTime updatedAt={updatedAt} />
            </span>
          </>
        }
      />
    </button>
  );
  // Same composition the graph nodes use - extracted so the navigator and the
  // canvas cannot describe one agent two ways.
  return (
    <AgentHoverTooltip
      trigger={button}
      epicId={epicId}
      nodeId={nodeId}
      nodeName={nodeName}
      hostId={ownerHostId}
      // THE SAME reachability call the offline lock above reads. Two
      // subscriptions on one host id could momentarily disagree, and this row
      // would then show a lock while its hover promised live worktree
      // metadata from the machine that lock says is gone. The raw verdict,
      // not the chat lock's narrowed one: a sandbox at rest cannot answer a
      // metadata read.
      ownerHostUnreachable={ownerIsUnreachable}
      ownerKind={ownerKind}
      roleClaims={roleClaims}
      extraContent={chatRowHoverContent(
        ownerHostId,
        starterUserId,
        ownerNotReachable,
      )}
      side={popoverSide}
    />
  );
}

/**
 * The row's trailing last-activity time, on the shared compact ladder
 * (`now` / `10m` / `4h` / `1d` / `1w` / short date). Isolated in its own leaf
 * so the shared 60s clock tick repaints this span rather than the whole row.
 */
export function ChatRowIdleTime(props: {
  readonly updatedAt: number;
}): ReactNode {
  const relative = useCompactRelativeTime(props.updatedAt);
  return (
    <span
      className="flex-none tabular-nums text-ui-xs text-muted-foreground"
      data-testid="chat-row-idle-time"
    >
      {relative}
    </span>
  );
}

// Glyph and color come from the shared notification tones so the nested
// variant cannot drift from the per-row icon; "running" stays local because
// it is an activity tier, not a notification state.
const CHAT_DESCENDANT_STATUS_TONES: Record<
  Exclude<ChatDescendantStatusKind, "running" | "background">,
  IndicatorTone
> = {
  failure: FAILURE_TONE,
  fork: FORK_TONE,
  interview: INTERVIEW_TONE,
  approval: APPROVAL_TONE,
  done: DONE_TONE,
  "terminal-failure": FAILURE_TONE,
};

/**
 * The parent's own tier on the shared ladder. `selfTier` is the host-published
 * activity tier from epic awareness - the same authority the per-row icon
 * falls back to for an unopened chat, now carrying the turn/background split
 * so a parent doing only background work cannot outrank a descendant that is
 * genuinely mid-turn.
 */
function chatSelfStatusRank(
  state: NotificationIndicatorState,
  selfTier: AgentActivityTier | undefined,
): number {
  const tone = attentionTone(state);
  if (tone === FAILURE_TONE) return CHAT_STATUS_RANKS.failure;
  if (tone === FORK_TONE) return CHAT_STATUS_RANKS.fork;
  if (tone === INTERVIEW_TONE) return CHAT_STATUS_RANKS.interview;
  if (tone === APPROVAL_TONE) return CHAT_STATUS_RANKS.approval;
  if (selfTier === "turn") return CHAT_STATUS_RANKS.running;
  if (selfTier === "background") return CHAT_STATUS_RANKS.background;
  if (state.unreadDone) return CHAT_STATUS_RANKS.done;
  if (terminalFailureTone(state, "gui") !== null) {
    return CHAT_STATUS_RANKS["terminal-failure"];
  }
  return 0;
}

/** "Nested: 1 needs attention · 2 running" - non-zero tiers, priority order. */
function nestedChatStatusSummary(rollup: ChatDescendantStatusRollup): string {
  return `Nested: ${chatStatusRollupWords(rollup)}`;
}

/**
 * The muted variant of the status icon: same glyph, same slot, reduced
 * opacity - the artifact tree's solid-vs-translucent "self vs descendant"
 * convention applied to chat status. The tooltip carries the full nested
 * breakdown, since one glyph can stand for several children.
 */
function NestedChatStatusIcon(props: {
  readonly nodeId: string;
  readonly rollup: ChatDescendantStatusRollup;
}): ReactNode {
  const title = nestedChatStatusSummary(props.rollup);
  return (
    <LazySidebarTooltipWrapper
      label={title}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        role="status"
        aria-label={title}
        data-testid={`chat-descendant-status-${props.rollup.kind}-${props.nodeId}`}
        className="inline-flex size-3.5 shrink-0 items-center justify-center opacity-60"
      >
        <NestedChatStatusGlyph kind={props.rollup.kind} />
      </span>
    </LazySidebarTooltipWrapper>
  );
}

/**
 * A status kind's glyph, the shared `StatusGlyph` like the row's own: the
 * collapsed parent's rollup here, and each row of the strip's live agents
 * list (D9).
 */
export function NestedChatStatusGlyph(props: {
  readonly kind: ChatDescendantStatusKind;
}): ReactNode {
  return (
    <StatusGlyph
      status={
        props.kind === "running" || props.kind === "background"
          ? props.kind
          : CHAT_DESCENDANT_STATUS_TONES[props.kind]
      }
      className="size-3.5"
      testId={undefined}
      label={null}
    />
  );
}

/**
 * The row's own status kind. `idle` means nothing notable - the leading icon
 * falls back to the plain glyph and the trailing slot to a relative time.
 */
type ChatOwnStatusKind =
  | "failure"
  | "fork"
  | "interview"
  | "approval"
  | "working"
  | "background"
  | "done"
  | "terminal-failure"
  | "read-only"
  | "idle";

/**
 * The precedence lattice, reused unchanged from the per-row notification icon
 * (`NotificationIndicatorIcon`): attention tone (failure > fork > interview >
 * approval) > running turn > background > unread-done > terminal failure >
 * default.
 *
 * `read-only` sits in the DEFAULT slot, not above it - the pre-refactor icon
 * rendered the lock as `NotificationIndicatorIcon`'s `defaultIcon`, i.e. only
 * once no tone, no running state and no unread completion claimed the slot. So
 * a reader still sees "Needs attention" / "Working" on a row that has them, and
 * the lock only replaces the idle relative time.
 */
function chatOwnStatusKind(
  state: NotificationIndicatorState,
  running: IndicatorRunningKind,
  isReadOnly: boolean,
): ChatOwnStatusKind {
  const tone = attentionTone(state);
  if (tone === FAILURE_TONE) return "failure";
  if (tone === FORK_TONE) return "fork";
  if (tone === INTERVIEW_TONE) return "interview";
  if (tone === APPROVAL_TONE) return "approval";
  if (running === "turn") return "working";
  if (running === "background") return "background";
  if (state.unreadDone) return "done";
  if (terminalFailureTone(state, "gui") !== null) return "terminal-failure";
  if (isReadOnly) return "read-only";
  return "idle";
}

/**
 * A row's resolved status: the folded lattice kind the icon renders from, PLUS
 * the raw running tier it was folded out of.
 *
 * Both are carried because `chatOwnStatusKind` is lossy in a way that matters
 * here. Its attention arms (`failure` / `interview` / `approval`) return BEFORE
 * it ever tests `running`, so a chat that is genuinely mid-turn while blocked on
 * a tool approval folds to `"approval"` and its turn becomes invisible to any
 * consumer reading `kind` alone. That is correct for the ICON - one glyph, and
 * "needs you" outranks "working" - but it is wrong for an availability gate:
 * a pending approval is raised from INSIDE a running turn, so it is the single
 * most likely moment for a human to be looking at the row and reaching for
 * Archive.
 */
interface ChatRowStatus {
  readonly kind: ChatOwnStatusKind;
  readonly running: IndicatorRunningKind;
}

/**
 * The row's archive menu state, or `null` on a host that lacks
 * `epic.setChatArchived` - in which case the entry is absent from both menus
 * rather than present-but-disabled.
 */
interface ChatRowArchiveEntry {
  readonly isArchived: boolean;
  readonly disabled: boolean;
  /** Populated only for the busy arm; `null` whenever `disabled` is false. */
  readonly disabledTooltip: string | null;
}

/**
 * A row's archive INPUTS, grouped because they are one concept and always
 * travel together: whether the host can archive at all, whether this row
 * already is, whether a toggle is in flight, and how to toggle it. Passing
 * them as four loose props made the row's prop list four booleans wider for
 * one feature.
 *
 * Distinct from {@link ChatRowArchiveDecision}, which is what the row renders
 * from once those inputs plus the resolved status kind have been folded.
 */
interface ChatRowArchiveInputs {
  readonly supported: boolean;
  readonly isArchived: boolean;
  readonly pending: boolean;
  readonly onToggle: () => void;
}

interface ChatRowArchiveDecision {
  readonly entry: ChatRowArchiveEntry | null;
  readonly showButton: boolean;
}

/**
 * Copy for a refused archive, matched to the tier so the row explains the
 * ACTUAL reason - "working" and "has background items running" are different
 * things to wait on, and a single generic string would misdescribe one of them.
 *
 * This tooltip is the ONLY message these rows get. The entry is soft-disabled,
 * which prevents `onSelect`, so the host's own refusal - and the toast that
 * rewrites it into user-facing copy - never fire from here. Advice that is
 * wrong in this string is wrong with nothing behind it to correct it.
 *
 * So the background arm must not say "stop it". Every stop affordance routes
 * into `ChatSession.stopActiveTurn()`, which early-returns when no turn is
 * running, so an agent held only by a detached subagent, a workflow or a
 * scheduled wake cannot be stopped into an archivable state - the user would
 * press Stop, see nothing change, and be told the same thing again. It names
 * the per-item controls in the chat instead, which is the affordance that
 * actually clears them.
 *
 * The host's `archiveBlockedMessage` splits on exactly this distinction and
 * keeps its two arms disjoint under test; this is the same split one surface
 * earlier, where the user actually is.
 */
function archiveBlockedReason(
  // Excludes the idle tier rather than trusting the caller's `running !== false`
  // guard. Without it a future caller could pass an idle row and silently get
  // the background-items copy, which describes a state that is not blocked at
  // all - a wrong explanation, not a missing one.
  running: Exclude<IndicatorRunningKind, false>,
  chatKind: ChatTitleKind,
): string {
  const noun = chatNoun(chatKind);
  if (running === "turn") {
    // Hedged, because this tier is NOT "a turn is running". `chatActivityIndicator`
    // deliberately maps a detached subagent or workflow fleet outliving its turn
    // into `"turn"` - it is the agent working, so it earns the busy spinner
    // rather than the muted background glyph - while `resolvedTurnStatus`
    // reports no active turn for that same state, precisely so a Stop-turn
    // affordance does not surface. Promising a stop here would contradict that
    // and send the user after an action the host early-returns from.
    return `Can't archive while this ${noun} is working. Stopping it ends a turn, but not a detached subagent or workflow. Wait for it to go idle, or stop it, then archive.`;
  }
  return `Can't archive while this ${noun} has background items running. Stopping the ${noun} won't clear them — wait for them to finish, or stop them in its conversation.`;
}

/**
 * Both archive affordances for a row, decided together. Only called for rows
 * whose host supports the method.
 *
 * They are deliberately gated differently, and the MENU entry is the surface
 * that must always work: present on every row, and merely SOFT-disabled while
 * the row is busy (`aria-disabled`, not Radix's `disabled`) so it stays in the
 * arrow-key order and can still announce its reason - see `softDisabledProps`
 * in `sidebar-row-menu-items`. The hover BUTTON is a pointer shortcut that
 * TAKES OVER the trailing status slot, so it may only appear when that slot is
 * showing the idle time and nothing else.
 *
 * The two therefore DO diverge, by design rather than by accident: on a busy
 * row - archived or not - the button is hidden while the entry remains. That
 * is why the entry, not the button, carries the explanation.
 *
 * That last condition is stricter than "my own status is idle", which is why
 * `hasChildren`/`expanded` are inputs. A COLLAPSED PARENT's leading slot renders
 * `ChatRowLeadingIconWithNestedRollup`, which may show a muted rollup glyph
 * standing in for a hidden descendant that needs attention - the only signal
 * those descendants have. Showing the button there would blank the trailing
 * time on hover while that glyph stands for a failure, and offer to archive the
 * whole subtree, failure included. The shell cannot
 * tell which way the rollup resolved without duplicating its subscription, so
 * every collapsed parent is excluded; the menu entry stays the archive path for
 * those rows.
 *
 * Busy is read off `status.running`, NOT off the folded `status.kind`. Folding
 * loses exactly the case this gate exists for - see {@link ChatRowStatus} - so
 * gating on `kind === "working" | "background"` left Archive ENABLED on any
 * running chat that also had a pending approval or interview, which is most of
 * them at the moment a human is looking. The host refuses such an archive
 * anyway; matching it here is what keeps the affordance honest instead of
 * offering an action that will only come back as a toast.
 *
 * "Busy" here means everything the host counts, which includes a chat owning a
 * running shell - not just an in-flight turn. Narrowing this read to exclude
 * shells is what once left Archive offered on a chat the host would bounce, so
 * it must stay whatever {@link chatActivityIndicator} reports.
 *
 * That "the host refuses it anyway" backstop holds only for an agent on the
 * host this RPC goes to. `AgentActivityTracker` is host-LOCAL, while this
 * predicate unions every host's awareness entry, so for a row running on
 * another host the UI gate is the only one that fires on busy-ness. The host
 * refuses those outright (`TARGET_NOT_LOCAL`) rather than guessing, so the
 * failure mode is an explanatory toast, not a bad archive - but the row is
 * still offered, which is a known gap.
 *
 * UNARCHIVING is never gated on busy - the host allows it, and an archived row
 * can be working (an inbound message auto-unarchives and wakes it, so the flag
 * and the run legitimately overlap). Only `archivePending` disables that
 * direction, to stop a double-submit.
 */
function chatRowArchiveState(args: {
  /** The row's kind, which the blocked-archive reason names it by. */
  readonly chatKind: ChatTitleKind;
  readonly canMutate: boolean;
  readonly isArchived: boolean;
  readonly archivePending: boolean;
  readonly status: ChatRowStatus;
  readonly selectionMode: boolean;
  readonly isRenaming: boolean;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}): ChatRowArchiveDecision {
  // The tier that BLOCKS, or `false` for none. Carrying the narrowed value
  // rather than a separate boolean is what lets `archiveBlockedReason` refuse
  // the idle tier by type: a bare `blocksArchive` flag proves nothing to the
  // compiler about `status.running` at the call below.
  const blockingRun: IndicatorRunningKind = args.isArchived
    ? false
    : args.status.running;
  const slotMayShowRollup = args.hasChildren && !args.expanded;
  return {
    entry: {
      isArchived: args.isArchived,
      disabled: blockingRun !== false || args.archivePending,
      disabledTooltip:
        blockingRun === false
          ? null
          : archiveBlockedReason(blockingRun, args.chatKind),
    },
    showButton:
      args.canMutate &&
      args.status.kind === "idle" &&
      !slotMayShowRollup &&
      !args.selectionMode &&
      !args.isRenaming,
  };
}

/** A chat row's write gates, one per control, each on the host it is sent to. */
interface ChatRowWriteRoutes {
  readonly rename: ChatWriteRoute;
  readonly archive: ChatWriteRoute;
  readonly delete: ChatWriteRoute;
}

interface ChatRowMenuEntriesProps {
  readonly copyIdEntry: SidebarRowMenuEntry;
  readonly nodeId: string;
  readonly canMutate: boolean;
  /**
   * Whether each of this row's registry-backed mutations can be sent. Anything
   * but `"registry-rpc"` disables that entry: `"unavailable"` with
   * {@link CHAT_NOT_ADOPTED_COPY}, `"computer-needed"` (the computer it would
   * be sent to cannot take it: on Traycer cloud by the cloud's rule, and on a
   * computer when that computer's lease is dead) with no copy.
   *
   * Never a doc write: on a host with a record plane the doc is not the
   * authority, so a local edit loses to record-wins on the next answer and the
   * affordance reads as working while changing nothing. "Not yet" is a thing
   * the UI can say. Always `"registry-rpc"` for a non-chat row.
   */
  readonly writeRoutes: ChatRowWriteRoutes;
  /** Why Delete would take a bot the task cannot lose; `null` when it would not. */
  readonly botDeleteReason: string | null;
  readonly childCreateSurface: Pick<
    ChatTreeSurface,
    "newChatUnavailable"
  > | null;
  readonly archiveEntry: ChatRowArchiveEntry | null;
  readonly sharingEntry: ChatSharingMenuDecision;
  readonly onNewChildAgent: () => void;
  readonly onStartRename: () => void;
  readonly onToggleArchive: () => void;
  readonly onToggleSharing: () => void;
  readonly onPerformDelete: () => void;
}

/**
 * The disabled-tooltip for a registry-backed entry, or `null` when it is not
 * this gate that is blocking.
 *
 * `!canMutate` greys out the whole menu at once, so a per-entry tooltip there
 * would be noise - the same rule {@link archiveMenuEntries} already follows for
 * its busy arm.
 */
function chatWriteBlockedTooltip(
  props: ChatRowMenuEntriesProps,
  route: ChatWriteRoute,
): string | null {
  if (!props.canMutate) return null;
  return route === "unavailable" ? CHAT_NOT_ADOPTED_COPY : null;
}

/**
 * The Archive / Unarchive entry, or nothing at all. Kept as a spreadable list
 * so `chatRowMenuEntries` stays one flat literal - the ⋯ and right-click menus
 * both render from it, so a single definition covers both surfaces.
 *
 * The label is the ACTION, not the state: an archived row offers "Unarchive".
 */
function archiveMenuEntries(
  props: ChatRowMenuEntriesProps,
): ReadonlyArray<SidebarRowMenuEntry> {
  const { archiveEntry } = props;
  if (archiveEntry === null) return [];
  return [
    {
      kind: "item",
      id: "archive",
      label: archiveEntry.isArchived ? "Unarchive" : "Archive",
      icon: archiveEntry.isArchived ? (
        <ArchiveRestore className="size-3.5" />
      ) : (
        <Archive className="size-3.5" />
      ),
      disabled:
        !props.canMutate ||
        archiveEntry.disabled ||
        props.writeRoutes.archive !== "registry-rpc",
      // Only the busy arm explains itself. `!canMutate` greys out every entry
      // in the menu at once, so a per-entry tooltip there would be noise. The
      // unadopted arm outranks busy: a row the writer cannot address stays
      // unaddressable however idle it goes.
      disabledTooltip:
        chatWriteBlockedTooltip(props, props.writeRoutes.archive) ??
        (props.canMutate ? archiveEntry.disabledTooltip : null),
      variant: "default",
      testIds: {
        dropdown: `epic-sidebar-archive-item-${props.nodeId}`,
        context: `epic-sidebar-context-archive-${props.nodeId}`,
      },
      onSelect: props.onToggleArchive,
    },
  ];
}

/**
 * The Share with task / Make private entry, or nothing at all. Same spread
 * shape as {@link archiveMenuEntries} so both the ⋯ and right-click menus
 * pick it up from one definition.
 *
 * The label is the ACTION, not the state: a task-visible row offers
 * "Make private".
 */
function sharingMenuEntries(
  props: ChatRowMenuEntriesProps,
): ReadonlyArray<SidebarRowMenuEntry> {
  const { sharingEntry } = props;
  if (sharingEntry.kind === "hidden") return [];
  const makePrivate = sharingEntry.action === "make-private";
  return [
    {
      kind: "item",
      id: "share",
      label: makePrivate ? "Make private" : "Share with task",
      icon: makePrivate ? (
        <Lock className="size-3.5" />
      ) : (
        <Users className="size-3.5" />
      ),
      disabled: !props.canMutate || sharingEntry.disabled,
      disabledTooltip: props.canMutate ? sharingEntry.disabledTooltip : null,
      variant: "default",
      testIds: {
        dropdown: `epic-sidebar-share-item-${props.nodeId}`,
        context: `epic-sidebar-context-share-${props.nodeId}`,
      },
      onSelect: props.onToggleSharing,
    },
  ];
}

function useChatRowSharing(
  epicId: string,
  nodeId: string,
  artifactType: EpicNodeKind,
  canMutate: boolean,
): {
  readonly entry: ChatSharingMenuDecision;
  readonly onToggle: () => void;
  readonly showIndicator: boolean;
} {
  const sharing = useContext(SidebarChatSharingContext);
  const setVisibility = useEpicSetCloudChatVisibility();
  const sharingInFlight = useChatSharingInFlight(epicId);
  const cloudChat = sharing.ownCloudChatByLocalId.get(nodeId);
  const visibility = cloudChat?.visibility ?? null;
  // A visibility flip is a CLOUD write. The cached cloud-chat rows survive a
  // demotion to `unverified` (TanStack retains the last success), so the
  // row's own verdict has to gate the control - the retained data is not
  // permission to spend. The mutation re-reads the verdict at dispatch too.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const mayMutate = canMutate && cloudAuthorized;
  return {
    entry: decideChatSharingMenuEntry({
      support: sharing.visibilitySupport,
      isChat: artifactType === "chat",
      canMutate: mayMutate,
      visibility,
      pending: sharingInFlight,
    }),
    onToggle: () => {
      if (
        !mayMutate ||
        sharing.visibilitySupport !== "available" ||
        sharingInFlight ||
        cloudChat === undefined
      ) {
        return;
      }
      setVisibility.mutate({
        taskId: cloudChat.identity.taskId,
        chatId: cloudChat.identity.chatId,
        visibility: cloudChat.visibility === "task" ? "private" : "task",
      });
    },
    showIndicator: shouldShowSharedWithTaskIndicator({
      visibility,
      hasCollaborators: sharing.hasCollaborators,
    }),
  };
}

function chatRowMenuEntries(
  props: ChatRowMenuEntriesProps,
): ReadonlyArray<SidebarRowMenuEntry> {
  return [
    {
      kind: "item",
      id: "new-child-agent",
      label: "New child agent",
      icon: <Plus className="size-3.5" />,
      disabled:
        !props.canMutate ||
        props.childCreateSurface?.newChatUnavailable === true,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `epic-sidebar-new-child-${props.nodeId}`,
        context: `epic-sidebar-context-new-child-${props.nodeId}`,
      },
      onSelect: props.onNewChildAgent,
    },
    {
      kind: "item",
      id: "rename",
      label: "Rename",
      icon: <Pencil className="size-3.5" />,
      disabled: !props.canMutate || props.writeRoutes.rename !== "registry-rpc",
      disabledTooltip: chatWriteBlockedTooltip(props, props.writeRoutes.rename),
      variant: "default",
      testIds: {
        dropdown: `epic-sidebar-rename-${props.nodeId}`,
        context: `epic-sidebar-context-rename-${props.nodeId}`,
      },
      onSelect: props.onStartRename,
    },
    ...archiveMenuEntries(props),
    ...sharingMenuEntries(props),
    props.copyIdEntry,
    { kind: "separator", id: "before-delete" },
    {
      kind: "item",
      id: "delete",
      label: "Delete",
      icon: <Trash2 className="size-3.5" />,
      disabled:
        !props.canMutate ||
        props.writeRoutes.delete !== "registry-rpc" ||
        props.botDeleteReason !== null,
      disabledTooltip:
        props.canMutate && props.botDeleteReason !== null
          ? props.botDeleteReason
          : chatWriteBlockedTooltip(props, props.writeRoutes.delete),
      variant: "destructive",
      testIds: {
        dropdown: `epic-sidebar-delete-${props.nodeId}`,
        context: `epic-sidebar-context-delete-${props.nodeId}`,
      },
      onSelect: props.onPerformDelete,
    },
  ];
}

/**
 * The row's resolved own status kind for the archive affordances, which must
 * appear only on an idle row and stay disabled while one is working.
 *
 * Resolves through the same `chatOwnStatusKind` lattice the leading status icon
 * renders from, so the two can never disagree, but reads an open chat's session
 * through `useSyncExternalStore` rather than the icon's parent/child split.
 * A hook cannot use that split - `useStore` can't be called conditionally on a
 * nullable handle - and the snapshots here are deliberately PRIMITIVES, so this
 * re-renders its caller only when the kind actually flips rather than on every
 * queue or background-item tick of an open chat.
 *
 * Same authority order as the icon: an open chat's session tri-state wins,
 * epic awareness backfills the subscription-gap window and covers unopened
 * rows, and a session's own access snapshot overrides the epic-level viewer
 * role.
 */
function useChatRowOwnStatusKind(args: {
  readonly epicId: string;
  readonly nodeId: string;
  /** The row's OWN owner host - same rule and same reason as
   *  {@link ChatRowOwnLeadingIcon}'s, so the archive affordances and the
   *  leading icon resolve the SAME session and cannot disagree. */
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
}): ChatRowStatus {
  const { epicId, nodeId, ownerHostId, artifactType } = args;
  const indicatorState = useSurfaceNotificationIndicatorState(
    { epicId, chatId: nodeId },
    ownerHostId,
  );
  const awarenessTier = useEpicAgentActivityTiers().get(nodeId);
  const isChat = artifactType === "chat";
  const sessionHandle = useExistingChatSessionHandle(
    epicId,
    nodeId,
    ownerHostId,
  );
  const subscribeSession = useMemo(
    () => (onChange: () => void) => {
      if (sessionHandle === null) return () => undefined;
      return sessionHandle.store.subscribe(onChange);
    },
    [sessionHandle],
  );
  const sessionActivity = useSyncExternalStore(subscribeSession, () =>
    sessionHandle === null
      ? null
      : chatActivityIndicator(sessionHandle.store.getState()),
  );
  const sessionRole = useSyncExternalStore(subscribeSession, () =>
    sessionHandle === null
      ? null
      : (sessionHandle.store.getState().access?.role ?? null),
  );
  if (sessionHandle === null || !isChat) {
    const running = awarenessTier ?? false;
    return {
      // No session, so no access snapshot: the row claims no lock rather
      // than guessing one from the task's role, which every member may write.
      kind: chatOwnStatusKind(indicatorState, running, false),
      running,
    };
  }
  const running = sessionActivity ?? awarenessTier ?? false;
  return {
    kind: chatOwnStatusKind(
      indicatorState,
      running,
      // Stay neutral while the access snapshot is unknown so an owner never
      // sees a read-only row flash before it arrives.
      sessionRole !== null && sessionRole !== "owner",
    ),
    running,
  };
}

/**
 * Hover-revealed Archive / Unarchive control, a SIBLING of the row rather than
 * a child of it: the row is itself a `<button>`, so a nested `<button>` would
 * be invalid HTML and unreachable by keyboard. It sits beside the "..." trigger
 * in the same absolutely-positioned control strip, which is why the row
 * reserves pad-right for two controls while this is mounted.
 *
 * Idle rows expose the shortcut; a pending menu action also keeps it visible.
 * Archiving is reversible and needs no confirmation dialog.
 */
function ChatRowArchiveButton(props: {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly isArchived: boolean;
  readonly pending: boolean;
  readonly onToggle: () => void;
}) {
  const label = props.isArchived
    ? `Unarchive ${props.nodeName}`
    : `Archive ${props.nodeName}`;
  const revealed = useRevealRowControls();
  const ArchiveIcon = props.isArchived ? ArchiveRestore : Archive;
  return (
    <LazySidebarTooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size={rowControlSize(revealed)}
        // Its own hit area, not the phone shell's 44px one, which would reach
        // into the rows above and below.
        data-own-hit-area={revealed ? "" : undefined}
        aria-label={label}
        disabled={props.pending}
        aria-busy={props.pending}
        data-testid={`epic-sidebar-archive-${props.nodeId}`}
        className={cn(
          "absolute top-1/2 -translate-y-1/2 transition-opacity",
          rowSecondControlClass(revealed),
          revealed || props.pending
            ? "opacity-100"
            : "opacity-0 focus-visible:opacity-100 group-hover/tree-item:opacity-100",
        )}
        onClick={(event) => {
          event.stopPropagation();
          props.onToggle();
        }}
      >
        {props.pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={`epic-sidebar-archive-pending-${props.nodeId}`}
            variant={undefined}
          />
        ) : (
          <ArchiveIcon className="size-3" />
        )}
      </Button>
    </LazySidebarTooltipWrapper>
  );
}

function ChatMoreMenu(props: {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly entries: ReadonlyArray<SidebarRowMenuEntry>;
}) {
  const { nodeId, nodeName, entries } = props;
  const revealed = useRevealRowControls();
  return (
    <SidebarRowMoreMenu
      nodeId={nodeId}
      label={`Agent actions for ${nodeName}`}
      size={rowControlSize(revealed)}
      entries={entries}
      className={cn(
        "absolute right-1 top-1/2 -translate-y-1/2 transition-opacity",
        revealed
          ? "opacity-100"
          : "opacity-0 focus-visible:opacity-100 group-hover/tree-item:opacity-100 aria-expanded:opacity-100",
      )}
    />
  );
}
