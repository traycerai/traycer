import { useTranscriptJump } from "@/components/chat/use-open-chat-requests";
import { readHeldActivity } from "./held-activity";
import { outsideActivityView } from "@/stores/chats/outside-activity-view";
import { WebhookRequestArrival } from "./segments/webhook/webhook-request-arrival";
import { isReplyBubble } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import {
  publishedRowOwners,
  releaseScreenForJump,
  rememberDrawnScreen,
  screenFor,
  showDrawnScreen,
} from "@/stores/chats/drawn-screen";
import {
  heldPresentation,
  closedFoldEnd,
} from "@/components/chat/drawn-transcript-screen";
import { holdChatNotificationPresence } from "@/lib/notifications/notification-presence";
import { CourierActionRoom } from "@/components/courier/courier-action-room";
import { CourierTouchLayer } from "@/components/courier/courier-touch-actions";
import {
  NewestConnectionNotesContext,
  useNewestConnectionNotes,
} from "@/components/chat/newest-connection-notes";
import { QuoteArea } from "@/components/chat/quote/quote-area";
import {
  isConversationAtRequest,
  leaveRequests,
  noteReaderMoved,
  OpenRequestsShownContext,
} from "@/components/chat/open-requests-shown";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import {
  sameUsedReplyNextSteps,
  usedReplyNextSteps,
  UnsentPersonMessagesContext,
  UsedReplyNextStepsContext,
} from "@/components/chat/segments/used-reply-next-steps";
import { courierGreetingEndRowId } from "@/lib/bots-in-tasks/bot-greeting-row";
import {
  type FollowActivity,
  currentFoldedOrdinal,
  currentRestoreDestination,
  restoreDestinationOrdinal,
  currentFollowIndexGapCanBeOmitted,
  currentFollowOmittedOrdinals,
  currentWindowCanProveRow,
  currentWindowCanProveUnavailable,
  freshSpanNamesRow,
  hasCurrentUnavailableDeclaration,
} from "@/components/chat/chat-follow-window-proof";
import {
  indexTranscriptRows,
  isTranscriptListRowUnchanged,
  type IndexedTranscriptRows,
} from "@/components/chat/chat-stable-rows";
import {
  captureCourierAnchorBodyInset,
  courierReplayViewOffset,
  savedCourierBodyInsetFor,
  savedReaderAnchorFields,
  rememberClosedReading,
  showsClosedReading,
  readingViewOffset,
  resolveReaderAnchorNode,
  foldTookReading,
  placeChatReaderAnchor,
  placeInActivityLine,
  placeInDrawnPart,
  placeInOtherView,
  sameReaderAnchorPlacements,
  type SavedCourierAnchorBodyInset,
} from "@/components/chat/chat-reader-anchor";
import { drawnChatBlock } from "@/components/chat/drawn-chat-block";
import { useDrawnReplyQuoteReader } from "@/components/chat/drawn-reply-quote";
import { useChatFindController } from "@/components/chat/use-chat-find-controller";
import { type ChatMessageActions } from "@/components/chat/chat-message";
import {
  ChatTimeline,
  type ChatTimelineInitialScrollAnchor,
  type ChatTimelineOldHistory,
} from "@/components/chat/chat-timeline";
import {
  CHAT_TIMELINE_SCROLLER_MOVED_EVENT,
  CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX,
  type ChatTimelineFollowLatch,
  type ChatTimelineReaderGesture,
  type ChatTimelineReaderGestureIntent,
  chatTimelineEndScrollTop,
  isChatTimelineAtStrictBottom,
  moveChatTimelineScroller,
  type ChatTimelineScrollGeometry,
} from "@/components/chat/chat-timeline-follow-latch";
import {
  acceptExhaustedPersistedRestoreFallback,
  chatTimelineRowKeyForBlock,
  createLandingRowLookup,
  CHAT_ARROW_SCROLL_STEP_PX,
  CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
  chatTimelineLocationForMessage,
  chatTimelineNavigationLandedAtLocation,
  chatTimelineNavigationSettledAtLocation,
  jumpLandingPlace,
  jumpToOpenAt,
  selectActiveUserMessageId,
  viewportAnchorRowKey,
  viewportActiveUserMessageId,
  type ChatTimelineNavigationLocation,
} from "@/components/chat/chat-messages-scroll-helpers";
import {
  isUnplacedRowKey,
  omitsReactionPlaceholder,
  transcriptListRows,
  transcriptRowsForView,
  activityOrdinalRange,
  visibleOrdinalRange,
  type HeldRowStart,
  type TranscriptListRow,
  unplacedRowKey,
  type TranscriptRowView,
} from "@/stores/chats/transcript-list-rows";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { PLACEHOLDER_MIN_HEIGHT_PX } from "./chat-transcript-placeholder-height";
import {
  createChatTranscriptRowHeightMemory,
  type ChatTranscriptRowHeightMemory,
} from "@/components/chat/chat-transcript-row-height-memory";
import {
  historyPageStart,
  MAX_HISTORY_READ_ROWS,
  planTranscriptHydration,
  sameOrdinalDemand,
  skeletonOrdinalByRowId,
  transcriptTailEnd,
  unhydratedRowCount,
} from "@/stores/chats/transcript-window";
import {
  constrainTranscriptRowSliceForPinnedRows,
  fillFoldedSlice,
  foldedSliceEdges,
  hasPinnedRowInTranscriptRowSlice,
  planTranscriptRowSlice,
  resolveTranscriptRowSlice,
  seatTranscriptRowSliceAround,
  seatTranscriptRowSliceAtHead,
  seatTranscriptRowSliceAtTail,
  transcriptRowSliceBudget,
  transcriptRowSliceRows,
  WHOLE_TRANSCRIPT_SLICE,
  type ResolvedTranscriptRowSlice,
  type TranscriptRowSlice,
  type TranscriptRowSliceBudget,
} from "@/components/chat/transcript-row-slice";
import {
  ElementHeightCapOverrideContext,
  elementHeightCap,
} from "@/components/chat/element-height-cap";
import { useFullscreenPinnedRowKeys } from "@/lib/sandbox/overlay-owner";
import { chatFindCoverageMessage } from "@/components/chat/chat-find";
import {
  FULLY_LOADED_TRANSCRIPT,
  chatFindTranscriptPlacement,
  type ChatFindIndexRead,
  type ChatFindTranscriptPlacement,
} from "@/components/chat/chat-find-index";
import { ChatFindIndexSource } from "@/components/chat/chat-find-index-source";
import { ChatFindIndexReadSource } from "@/components/chat/chat-find-index-read-source";
import {
  type ChatTranscriptJumpRequest,
  type BotChatView,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS,
  chatBlockCenteredScrollTop,
  resolvedScrollBlockId,
  useChatNavigationBlockReveal,
  type ChatNavigationHighlightTarget,
} from "@/components/chat/chat-navigation-highlight";
import { queryMountedChatRowRoot } from "@/components/chat/chat-find-highlighter";
import type {
  OrdinalRange,
  TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { ChatListHandoff } from "./chat-list-handoff";
import { needsFreshChatList } from "./chat-pane-transition";
import type { ChatHistoryFact } from "@traycer/protocol/host/epic/chat-records";
import { ChatSessionHandleContext } from "@/components/courier/chat-history-fact";
import {
  useCourierViewPreference,
  subscribeCourierViewPick,
} from "@/stores/courier/courier-detailed-view-store";
import { captureChatFreeScrollingOffset } from "@/components/chat/chat-scroll-restoration";
import {
  commitChatTabStateToDurable,
  peekSavedChatTabState,
  restoreChatTabState,
  restoreChatTabStateForMount,
  restoreNeighboringChatAnchor,
  savedChatTabScrollMode,
  restoreSplitTurnAnchorForMount,
  savedAnchorTurnWasSplit,
  savedPlaceStandIns,
  saveChatTabState,
  savedChatTabAnchorRowKey,
  type ChatTabScrollMode,
  type SavedChatReaderAnchorReading,
  type SavedChatTabScrollState,
  type SaveChatTabStateInput,
} from "@/stores/chats/chat-tab-state-cache";
import { registerChatTabViewportCapture } from "@/stores/chats/chat-tab-viewport-handoff";
import { ChatTurnMinimap } from "@/components/chat/chat-turn-minimap";
import {
  BlankPlaceholdersContext,
  PlaceholderPaintLogContext,
} from "@/components/chat/chat-placeholder-paint-log";
import {
  CHAT_TRANSCRIPT_RAIL_ROOM_CLASS,
  CHAT_TRANSCRIPT_RAIL_ROOM_REM,
} from "@/components/chat/chat-transcript-column";
import { cn } from "@/lib/utils";
import { useTranscriptFadeTarget } from "@/components/chat/transcript-enter-fade";
import {
  CHAT_TURN_MINIMAP_KEYBOARD_OWNER_SELECTOR,
  shouldMountChatTurnMinimap,
} from "@/components/chat/chat-turn-minimap-logic";
import { useStopReadingOnNewReply } from "@/hooks/ui/use-read-aloud";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  buildChatActivityTimeline,
  type ChatActivityTimelineItem,
} from "@/components/chat/chat-activity-groups";
import {
  appendedOutsideArrival,
  type OutsideArrivalTail,
} from "./outside-arrival-tail";
import { resolveScrollToEndPillState } from "@/components/chat/chat-scroll-to-end-pill-state";
import { ScrollToEndPill } from "@/components/chat/scroll-to-end-pill";
import {
  UnreadLineChip,
  type UnreadLineSide,
} from "@/components/chat/unread-line-chip";
import {
  pickWorkingVerb,
  WorkingVerbContext,
} from "@/components/chat/working-verb";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import { useAnimationFrameThrottle } from "@/hooks/use-animation-frame-throttle";
import {
  dismissQuestionForNavigation,
  useMobileTranscriptQuestionEditing,
  useMobileTranscriptQuestionView,
} from "@/hooks/ui/use-mobile-question-editing";
import {
  isUnreadLineSeen,
  lineStandsAtReply,
  loadedReplyBlockId,
  loadedUnreadReplyRowKey,
  markUnreadLineSeen,
  unreadLineRearmsChip,
} from "@/components/chat/seen-unread-reply";
import {
  isPlainBoundaryKey,
  isPlatformModifiedBoundaryKey,
  type ChordString,
} from "@/lib/keybindings/chord";
import { isMac } from "@/lib/keybindings/platform";
import { ScrollToTopRequestEvent } from "@/lib/dom/scroll-to-top-request";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { A2AOpenStoreProvider } from "@/stores/chats/a2a-open-store";
import { ChatFindForceStoreProvider } from "@/stores/chats/chat-find-force-store";
import { getOrCreateActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import { getOrCreateA2AOpenStore } from "@/stores/chats/a2a-open-store-context";
import { ChatOpenStoreScopeProvider } from "@/stores/chats/open-store-scope";
import {
  ChatTranscriptProvider,
  type ChatTranscriptIdentity,
} from "@/components/chat/chat-transcript-context";
import {
  chatTabPersistenceChatKey,
  chatViewPersistenceIdentity,
  type ChatTabPersistenceIdentity,
} from "@/stores/chats/chat-tab-persistence-key";
import {
  forgetPendingHydrationRestore,
  pendingHydrationRestore,
  rememberPendingHydrationRestore,
} from "@/stores/chats/chat-tab-pending-hydration-restore";
import {
  clearChatKeyTombstone,
  clearEpicPrefixTombstone,
} from "@/stores/chats/chat-tab-persistence-tombstone";
import {
  clearReadingPositionTombstones,
  readingPositionIdentityForChat,
} from "@/lib/reading-position";
import { useChatScopedOpenStoreDualKeySeed } from "@/stores/chats/chat-scoped-open-store-dual-key";
import {
  toolOpenDurableCache,
  toolOpenInitializedScopes,
  useToolOpenStore,
} from "@/stores/chats/tool-open-store";
import {
  subagentOpenDurableCache,
  subagentOpenInitializedScopes,
  useSubagentOpenStore,
} from "@/stores/chats/subagent-open-store";
import {
  OpenSubagentAsChatContext,
  type SubagentDrillIn,
} from "@/components/chat/segments/subagent-open-as-chat";
import { SubagentChatView } from "@/components/chat/subagent-chat-view";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { LayoutClusterContextMenu } from "@/components/layout-editor/region-quick-verbs";
import {
  useArrangementValue,
  useReadingWidthStyle,
  useRegionShown,
} from "@/lib/layout-overrides";
import { appLogger } from "@/lib/logger";
import { watchOpenSurface } from "@/lib/perf/open-timing";
import {
  isTileSurfacePaintHeld,
  subscribeTileSurfacePaintHold,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { isThinkingShown } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { rememberClosedCourierPosition } from "@/stores/epics/canvas/store";
import { isEpicCanvasTileInstanceLive } from "@/stores/epics/canvas/tile-instance-liveness";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { ConcealmentKeepsBoxContext } from "@/components/epic-canvas/surface-host/concealment-keeps-box-context";
import { usePaneFocusProbe } from "@/components/epic-tabs/pane-visibility-context";
import {
  type ChatMessage as ChatMessageModel,
  isUnstoredLocalSend,
} from "@/stores/composer/chat-store";
import {
  createFallbackAnnouncementObserver,
  fallbackAnnouncementPlan,
  fallbackNoticeAnnouncements,
  fallbackOutcomeAnnouncement,
  fallbackReturnAnnouncement,
  fallbackTraversalAnnouncement,
  NO_TRANSCRIPT_BASELINE,
  useChatAnnouncementQueue,
  useChatAnnouncements,
  type ChatAnnouncement,
  type ChatAnnouncementKind,
  type FallbackAnnouncement,
  type FallbackAnnouncementObserver,
  type FallbackNoticeAnnouncement,
} from "@/stores/chats/chat-announcements";
import {
  fallbackDestinationOfTuple,
  fallbackDestinationSentence,
  fallbackResolvedIdentitySentence,
  pendingFallbackHarnessSubjects,
  useFallbackModelCatalogues,
  useFallbackProfileLabels,
  type FallbackIdentityResolvers,
} from "@/components/chat/fallback/fallback-identity";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { ChatTranscriptReader } from "@/stores/chats/use-transcript-on-screen";
import { HYDRATION_REQUEST_TIMEOUT_MS } from "@/stores/chats/chat-session-store";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
  ViewportRange,
  ConfirmedManualFallbackAction,
  UnattendedFallbackOutcome,
} from "@/stores/chats/chat-session-store";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import type { LegendListRef, LegendListState } from "@legendapp/list/react";
import {
  botChatView,
  useCourierJudgingApprovals,
  useCourierOldHistory,
  useCourierSkin,
} from "@/components/courier/courier-skin-context";
import {
  CourierThreadProvider,
  DetailedUnreadReport,
  type CourierUnreadLine,
  type CourierUnreadReport,
} from "@/components/courier/courier-thread-provider";
import {
  DetailedUnreadRowContext,
  RevealUnreadReplyContext,
} from "@/components/courier/courier-thread-context";
import { WorkerSkillChangesContext } from "@/components/chat/worker-skill-changes-context";
import {
  failureAtEnd,
  FailureAtEndContext,
  holdsTranscriptEnd,
} from "@/components/courier/courier-failures";
import { newestIncidentNews } from "@/components/courier/courier-incidents";
import {
  IncidentNewsContext,
  sameIncidentNews,
} from "./segments/incident-news";
import { isCourierLine } from "@/components/courier/courier-lines";
import { useCourierExchangePeers } from "@/components/courier/use-courier-exchange-peers";
import { courierRowPlaces } from "@/components/courier/courier-transcript-projection";
import { courierRowView, useChatDrawing } from "./use-chat-drawing";
import { usePublishActivityLines } from "@/components/courier/outside-activity-tab";
import { ActivityTabContext } from "@/components/courier/outside-activity-context";
import { loadedUnreadKey } from "@/components/courier/unread-reply";
import { useRetainActivity } from "@/components/courier/use-retain-activity";
import type { FoldedOutsideRows } from "@/components/courier/courier-outside-folds";
import { useFoldedOutsideRows } from "@/components/courier/use-folded-outside-rows";
import {
  extendVisibleOrdinalRangeForHydratedOmittedRows,
  nextDrawnOrdinal,
  visibleSandboxLineEnd,
} from "@/components/courier/courier-omitted-row-memory";
import {
  NO_SANDBOX_LINE_ENDS,
  rowDrawing,
  sandboxLineEnds,
  type MovedSandbox,
} from "@/components/courier/courier-sandbox-lines";
import { RequestAnswerPlacementsContext } from "@/components/chat/segments/request-answer-links";
import {
  foldHoldsRowId,
  isOldHistoryRow,
  type ClosedOldHistoryFold,
  oldHistoryCut,
  type OldHistoryCut,
} from "@/lib/chat/old-history-cut";
import { OLD_HISTORY_FOLD_EASE_MS } from "@/components/courier/old-history-fold-row";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { segmentContainsBlockId } from "@/stores/chats/segment-block-ids";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";

interface ChatMessagesProps {
  /** Only the tile can switch view or draw a history notice above this list. */
  readonly canSwitchView?: boolean;
  readonly historyState?: ChatHistoryFact["state"];
  readonly firstMessageHeader?: ReactNode;
  taskTitle: string;
  /** Chat tab identity; keys the composer draft the quote affordance appends to.
   *  Also this chat's `chatId` half of the dual-key identity. */
  taskId: string;
  /** The epic this chat belongs to - the other half of the
   *  dual-key `(epicId, chatId)` durable identity. */
  epicId: string;
  /** Host this chat tab is bound to for its full lifetime. */
  hostId: string | null;
  /** The tile's selected reader, including an instance-keyed pool session. */
  readerSession?: ChatTranscriptReader | null;
  payerHostId: string | null;
  /** The full derived, pinned-todo-stripped row history to hand to LegendList. */
  messages: ReadonlyArray<ChatMessageModel>;
  /**
   * The transcript index on the windowed line (`chat.subscribe@1.8`), or
   * `null` on the legacy line where `messages` IS the whole transcript. The
   * merge with `messages` happens here (`transcriptListRows`), so everything
   * below this component - the timeline, the minimap, every saved or computed
   * LIST index - lives in one index space that includes placeholder rows.
   */
  transcriptWindow: TranscriptWindow | null;
  /**
   * Reports which ordinals the viewport is showing, for viewport-driven
   * hydration. Called with `null` when no placed row is visible (the pending
   * tail, or the legacy line where rows own no ordinals) - the store treats
   * that as "no viewport obligation", never as a request.
   */
  onVisibleOrdinalRangeChange: (range: OrdinalRange | null) => void;
  /**
   * The id of the message whose row is the first in view, `null` for a row
   * without one, reported with each visible-range change: what a reader that
   * pages older rows in on the legacy line (whose rows own no ordinals) asks for
   * its next page by.
   */
  onTopMessageChange?: (messageId: string | null) => void;
  /** Read-only conversations can end at a page boundary before the live end. */
  conversationViewport?: {
    readonly onBottomMessageChange: (messageId: string | null) => void;
    readonly onScrollDirection: (
      towardNewest: boolean | null,
      readerGesture: boolean,
    ) => void;
    readonly onSnapshot?: (snapshot: SavedChatTabScrollState) => void;
    /** The last drawn row is before the conversation's newest message. */
    readonly endOutsideRows: boolean;
    readonly requestNewest: (() => void) | null;
    readonly positionOf: (
      messageId: string,
    ) => SavedChatTabScrollState["conversationPosition"];
  };
  /** The list has its first row on the page, or this view has none to draw. */
  onRowsDrawn?: () => void;
  /** Keep the saved row required while the phone shows recent messages. */
  holdTranscriptOrdinal?: ChatSessionState["holdTranscriptOrdinal"];
  /** A jump addressed to this tile can still be waiting for its own row. */
  transcriptJumpPending?: boolean;
  /**
   * The rows are here ahead of the chat's first snapshot, while its host asks
   * whether the reader may open the chat. Find then looks in these rows alone.
   */
  awaitsAccess?: boolean;
  /**
   * `ChatSessionState.requestFindReadOrdinal` - names (or clears, with `null`)
   * the one row chat find needs hydrated to confirm an index hit. Required
   * hydration, never a viewport move.
   */
  onFindReadOrdinalChange: (ordinal: number | null) => void;
  /**
   * `ChatSessionState.transcriptBaselineEpoch` - which connection's snapshot
   * established these rows. The polite-announcement deriver needs it to tell
   * a live arrival from (re)hydrated history without guessing from row shape.
   */
  baselineEpoch: number;
  /**
   * `ChatSessionState.transcriptHydrationSequence` - bumped when a range
   * response seated rows the reader scrolled to, so the deriver can absorb
   * them as history rather than announce them as arrivals.
   */
  hydrationSequence: number;
  /**
   * `ChatSessionState.coldRewrittenMessageIds` - rows rewritten while their
   * span was evicted. The announcement deriver exempts these from the history
   * rule above, once each, because a row updated while cold first appears
   * during a hydration and is otherwise indistinguishable from old scrollback.
   */
  coldRewrittenMessageIds: ReadonlySet<string>;
  /** Live host-owned background items; undefined means the connected host lacks support. */
  backgroundItems: ReadonlyArray<BackgroundItem> | undefined;
  getMessageActions: (message: ChatMessageModel) => ChatMessageActions | null;
  nextStepActions: NextStepActionHandler | null;
  /** Per-tab identity; keys this transcript's saved scroll anchor. */
  instanceId: string;
  /** paneVisible ∧ tab selected: drives the reading-position tracking that
   *  feeds the free-scrolling save anchor. */
  visible: boolean;
  /** A frontmost system modal overlays the chat; body-portaled quote UI must stay hidden. */
  systemOverlayActive: boolean;
  scrollRequest: ChatMessageScrollRequest | null;
  /** An end command has reached the tail slice and taken follow ownership.
   * It has no message landing to report to external settlement listeners. */
  onEndRequestTaken?: (requestId: number) => void;
  /**
   * How a `kind: "message"` scroll request ended. `landed` means the hydrated
   * target row was mounted at the navigation offset; `exhausted` means the
   * bounded re-issue loop gave up; `cancelled` means a reader gesture or a
   * newer request superseded it. The owner uses this to release whatever it
   * was holding open for the landing (the windowed line's required
   * hydration ordinal). Never called for `kind: "end"`.
   */
  onScrollRequestSettled:
    | ((requestId: number, outcome: ChatScrollRequestOutcome) => void)
    | null;
  /**
   * The reader moved the view themselves: a wheel, a touch drag, a scroll key
   * or the scrollbar, which the viewport could answer. Never a click on a
   * row, and never a navigation this component performs. An owner holding a
   * scroll it has not issued yet drops it on this; `null` where there is
   * nothing to drop.
   */
  onReaderMoved: (() => void) | null;
  /** Measured height of the overlaid composer/queue/pinned/agents dock
   *  (chat-tile.tsx), reserved as the transcript's bottom content inset. */
  composerOverlayHeight: number;
  /**
   * Which subagent card's conversation covers the transcript, if any. Owned by
   * the chat tile, not by this component: the lower dock beside the transcript
   * has to know a subagent is on screen too, so it stops presenting the
   * parent chat's composer as that subagent's.
   */
  subagentDrillIn: SubagentDrillIn;
  /** Where this transcript publishes its `ChatTranscriptLayoutHandle`, or
   *  `null` for an owner that never asks. */
  layoutHandleRef: RefObject<ChatTranscriptLayoutHandle | null> | null;
}

/**
 * How a `whenLaidOut` wait ended. `laid-out`: the rows stand where the reader
 * will see them. `hidden`: the transcript was hidden or unmounted first.
 * `unsettled`: they were still not laid out `LAYOUT_WAIT_MAX_FRAMES` frames
 * after that wait asked.
 */
export type ChatTranscriptLayoutOutcome = "laid-out" | "hidden" | "unsettled";

export interface ChatTranscriptLayoutHandle {
  readonly showsClosedReading?: () => boolean;
  /**
   * Answers once the rows this transcript holds stand where the reader will
   * see them. That means every row in the list's rendered window has been
   * measured, the list has no adjust left to write, no end correction, restore
   * or navigation is still landing, and a follower is at the strict end. It
   * checks from the frame after the call, so a list that is already laid out
   * answers in that frame. Hidden, it answers `hidden` at once; a hide or
   * unmount answers every wait still open.
   */
  readonly whenLaidOut: () => Promise<ChatTranscriptLayoutOutcome>;
  /**
   * Where the chat's other view opens when it is picked now; `null` where that
   * is the place it was left at itself.
   */
  readonly placeForOtherView: () => SavedChatTabScrollState | null;
}

/** Ends a `whenLaidOut` wait that never settles, so its per-frame check
 *  cannot run for as long as the transcript stays shown. About 2 s at 60 Hz. */
const LAYOUT_WAIT_MAX_FRAMES = 120;

interface LayoutWaiter {
  readonly answer: (outcome: ChatTranscriptLayoutOutcome) => void;
  /** How many frames had been checked when this wait asked. */
  readonly askedAtFrame: number;
}

/**
 * The list's rendered window as a check sees it. The list reports no window as
 * -1 before its first layout, and as `null` (whatever its typing says) when no
 * row meets the viewport: between two layouts, or at rest when an end inset
 * covers the whole viewport.
 */
type RenderedWindow = "unmeasured" | "measured" | "empty";

function isSilentRow(message: ChatMessageModel): boolean {
  return (
    message.role === "assistant" &&
    message.segments.length > 0 &&
    message.segments.every(
      (segment) =>
        isCourierLine(segment) ||
        (segment.kind === "text" &&
          (!isReplyBubble(segment) ||
            (segment.connectorPost !== undefined &&
              segment.connectorPost.status !== "posted"))),
    )
  );
}

function activityTail(
  row: TranscriptListRow | undefined,
  messages: readonly ChatMessageModel[],
) {
  return row?.kind === "hydrated" && row.activity ? row.model : messages.at(-1);
}

/**
 * `rows` without the bot turns that told the person nothing: turns whose
 * every row holds only quiet lines, browser shortcuts or unconfirmed posts.
 * A turn is judged whole, by the turn key
 * its rows share, so a turn the person steered keeps its last row, which
 * carries the turn's completion, whatever that row draws.
 */
function replyRows(
  rows: readonly ChatMessageModel[],
): readonly ChatMessageModel[] {
  const turnOf = (row: ChatMessageModel): string =>
    assistantRowTurnKey(row.id) ?? row.id;
  const replied = new Set(
    rows
      .filter((row) => row.role === "assistant" && !isSilentRow(row))
      .map(turnOf),
  );
  return rows.filter((row) => !isSilentRow(row) || replied.has(turnOf(row)));
}

/**
 * Whether a snapshot counted a new row the index does not name yet. An outside
 * view plans no range until it does, which is not a loaded tail: moving past
 * the row would draw a placeholder for one the list has never shown. A rebuilt
 * index is not this case, so it still reserves every row.
 */
function countsUnnamedRow(transcript: TranscriptWindow | null): boolean {
  return (
    transcript?.outsideView !== undefined &&
    !transcript.skeletonComplete &&
    !transcript.indexRevisionRebuilding
  );
}

/**
 * Only a new tail can skip loading rows. A refresh can extend the range the
 * store fetches back over existing placeholders. Removing those would shrink
 * the scroll area and clamp a reader near the end before the reply arrives.
 */
function useBotTailStart(
  transcript: TranscriptWindow | null,
  populated: boolean,
  drawnEnd: number | null,
): { readonly tailStart: number; readonly fetchStart: number } {
  const rowCount = transcript?.rowCount ?? 0;
  const tailEnd = transcript === null ? 0 : transcriptTailEnd(transcript);
  const gap = useMemo(
    () =>
      transcript !== null && populated
        ? planTranscriptHydration(transcript, null, [])
        : null,
    [transcript, populated],
  );
  const start = gap?.toOrdinal === tailEnd ? gap.fromOrdinal : rowCount;
  // The list belongs to the mounted chat. A replacement index can keep
  // the previous rows on screen while loading a new tail, even across
  // epochs. Reserve their space up to the length of the new transcript.
  // A void announces a new length before any range can be planned. If
  // mounted mid-void, only the carried index describes the previous list.
  // The rows after the last one drawn took no space, so they reserve none.
  const waitingForIndex = populated && transcript?.invalidated;
  const waitingForName = populated && countsUnnamedRow(transcript);
  const [held, setHeld] = useState(
    waitingForIndex ? transcript.carriedSkeleton.length : start,
  );
  const boundary = Math.min(
    rowCount,
    waitingForIndex
      ? Math.min(held, drawnEnd ?? held)
      : Math.max(waitingForName ? held : start, held),
  );
  if (held !== boundary) setHeld(boundary);
  return { tailStart: boundary, fetchStart: start };
}

const EMPTY_DEPENDENT_OMITTED_ROW_IDS: ReadonlySet<string> = new Set();

function viewportRefresh(
  mayExtendRange: boolean,
  wasExtended: boolean,
  wasHeld: boolean,
  canFill: boolean,
): "refresh" | "check-fill" | "skip" {
  if (mayExtendRange || wasExtended || wasHeld) return "refresh";
  return canFill ? "check-fill" : "skip";
}

function sameOrdinalRange(
  left: ViewportRange | null,
  right: ViewportRange | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    sameOrdinalDemand(left, right) && left.readAheadFrom === right.readAheadFrom
  );
}

// The first visible gap may have one or more short replies below it.
// Demand only a page ending at a proved omission, never one prompted by
// the buffer or by stale indices from a different list.
function visibleSilentGapEnd(
  state: LegendListState | undefined,
  rows: readonly TranscriptListRow[],
  omitted: ReadonlySet<string>,
  transcript: TranscriptWindow,
): number | null {
  if (
    !state ||
    state.start < 0 ||
    state.start > state.end ||
    state.data.length !== rows.length ||
    state.end !== rows.length - 1 ||
    state.keyAtIndex(state.start) !== rows[state.start].key ||
    state.keyAtIndex(state.end) !== rows[state.end].key
  )
    return null;
  for (let i = state.end; i >= state.start; i--) {
    const row = rows[i];
    if (row.kind !== "placeholder") continue;
    const end = row.ordinal + 1;
    const id = transcript.skeleton[end]?.rowId;
    return !row.unavailable &&
      id !== undefined &&
      omitted.has(id) &&
      state.keyAtIndex(i) === row.key
      ? end
      : null;
  }
  return null;
}

function pageAboveSilentTail(
  range: OrdinalRange,
  transcriptWindow: TranscriptWindow,
  oldHistoryCutNow: OldHistoryCut | null,
  end: number,
): ViewportRange {
  if (end <= range.fromOrdinal || end > range.toOrdinal) return range;
  let start = historyPageStart(
    transcriptWindow,
    end,
    MAX_HISTORY_READ_ROWS,
    TRANSCRIPT_RANGE_MAX_BYTES,
  );
  if (oldHistoryCutNow?.kind === "fold") {
    while (
      start < range.fromOrdinal &&
      (transcriptWindow.skeleton[start]?.createdAt ?? -Infinity) <
        oldHistoryCutNow.before
    )
      start++;
  }
  return start < range.fromOrdinal ? { ...range, readAheadFrom: start } : range;
}

interface VisibleRowBoundaryKeys {
  readonly fromKey: string;
  readonly lastKey: string;
}

function boundaryKeysForVisibleRows(
  rows: readonly TranscriptListRow[],
  fromIndex: number,
  toIndex: number,
): VisibleRowBoundaryKeys | null {
  const start = Math.max(0, fromIndex);
  const last = Math.min(rows.length, toIndex) - 1;
  if (last < start) return null;
  return { fromKey: rows[start].key, lastKey: rows[last].key };
}

function resolveCommittedVisibleRowBounds(input: {
  readonly state: LegendListState | undefined;
  readonly rows: readonly TranscriptListRow[];
  readonly indexByKey: ReadonlyMap<string, number>;
  readonly fallback: VisibleRowBoundaryKeys | null;
}): { readonly fromIndex: number; readonly toIndex: number } | null {
  const { state, rows, indexByKey, fallback } = input;
  if (
    state !== undefined &&
    state.data.length === rows.length &&
    Number.isInteger(state.startBuffered) &&
    Number.isInteger(state.endBuffered) &&
    state.startBuffered >= 0 &&
    state.endBuffered >= state.startBuffered &&
    state.endBuffered < rows.length &&
    state.keyAtIndex(state.startBuffered) === rows[state.startBuffered].key &&
    state.keyAtIndex(state.endBuffered) === rows[state.endBuffered].key
  ) {
    return { fromIndex: state.startBuffered, toIndex: state.endBuffered + 1 };
  }
  if (fallback === null) return null;
  const fromIndex = indexByKey.get(fallback.fromKey);
  const lastIndex = indexByKey.get(fallback.lastKey);
  if (
    fromIndex === undefined ||
    lastIndex === undefined ||
    fromIndex > lastIndex
  ) {
    return null;
  }
  return { fromIndex, toIndex: lastIndex + 1 };
}

function renderedWindow(state: LegendListState): RenderedWindow {
  const start = state.startBuffered;
  const end = state.endBuffered;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return "empty";
  if (start < 0 || end < start) return "unmeasured";
  for (let index = start; index <= end; index += 1) {
    if (state.sizeAtIndex(index) === undefined) return "unmeasured";
  }
  return "measured";
}

export type ChatScrollRequestOutcome = "landed" | "exhausted" | "cancelled";

/**
 * A `kind: "message"` request whose landing has not reached a terminal
 * outcome: issued and settling, or still waiting for its row key to appear in
 * the rendered index. Kept in a ref so a `listRows` change or a hidden→visible
 * transition can re-issue it - a request must not be burned by a row that has
 * not hydrated yet.
 */
interface PendingScrollRequestLanding {
  readonly stopJump?: () => void;
  /** The jump it lands. Taking it back ends the card's centring too, which
   *  outlasts the landing. */
  readonly jump?: ChatTranscriptJumpRequest;
  readonly nextProbe?: (rows: CourierUnreadLine["probeRows"]) => boolean;
  readonly waitingForUnread?: CourierUnreadLine["showing"];
  /** Identity of the reply the host counted for this visit. */
  readonly unread?: {
    readonly blockId: string;
    readonly showing: CourierUnreadLine["showing"];
  };
  readonly kind: "message" | "boundary";
  readonly viewOffset?: number | undefined;
  /**
   * Who is owed the outcome: the `owner` that passed the request, or no one
   * for a local jump requested by New or the minimap.
   */
  readonly source: "owner" | "new-line" | "minimap";
  readonly holdAt?: (ordinal: number | null) => void;
  readonly requestId: number;
  readonly messageId: string;
  readonly blockId: string | null;
  /** The request asked for a visible scroll (`ChatMessageScrollRequest`). */
  readonly glide: boolean;
  /**
   * `suspended` while a hide that COLLAPSED the box has parked this landing:
   * its loop was torn down without reporting an outcome, so the request is
   * still the live intent and the show re-issues it. The state lives on the
   * landing rather than beside it so "pending, not suspended, and concealed
   * with a collapsed box" has no representation.
   *
   * A box that survives concealment keeps measuring, so a landing concealed
   * that way is never suspended: it settles while hidden exactly as it does
   * without this field.
   */
  readonly state: "pending" | "suspended";
}

// A held screen contains only the bubbles still on screen. Compare the
// counted reply with the confirmed replacement range, never with the
// positions those bubbles used to occupy.
function unreadSideOutsideScreen(
  target: CourierUnreadLine["target"],
  range: OrdinalRange | null | undefined,
  current: TranscriptWindow | null,
): UnreadLineSide | null {
  if (!range || !target?.firstRowId || !current || current.invalidated)
    return null;
  const { ordinal, firstRowId } = target;
  if (
    ordinal === null ||
    (!current.skeletonComplete &&
      ordinal >= current.skeletonStreamCoveredThrough) ||
    current.skeleton[ordinal]?.rowId !== firstRowId
  )
    return null;
  if (ordinal < range.fromOrdinal) return "above";
  if (ordinal >= range.toOrdinal) return "below";
  return null;
}

// The reply survives an index replacement, but the number used to load it
// does not. Settlement and cancellation both release the most recent hold.
function holdJumpRow(
  hold: NonNullable<ChatMessagesProps["holdTranscriptOrdinal"]>,
  initial: number,
): (ordinal: number | null) => void {
  let ordinal: number | null = initial;
  let release: (() => void) | undefined = hold(initial);
  return (next) => {
    if (ordinal === next) return;
    ordinal = next;
    release?.();
    release = next === null ? undefined : hold(next);
  };
}

// Decide whether the lookup can direct this press before consulting any
// loaded row. A reindex can remove every provisional line at once.
function unreadPressDestination(
  request: PendingScrollRequestLanding,
  report: CourierUnreadReport,
  transcript: TranscriptWindow | null,
): "cancel" | "wait" | CourierUnreadLine {
  const showing = request.unread?.showing ?? request.waitingForUnread;
  if (
    report === null ||
    (showing && showing !== report.showing) ||
    (request.unread &&
      transcript?.unavailableRowIds.includes(request.messageId))
  )
    return "cancel";
  if (report.pending || transcript?.invalidated) return "wait";
  return report;
}

function continueUnreadProbe(
  initialKey: string,
  holdAt: (ordinal: number | null) => void,
): NonNullable<PendingScrollRequestLanding["nextProbe"]> {
  const checked = new Set<string>();
  let active = initialKey;
  return (rows) => {
    const current = rows?.find((row) => row.key === active);
    if (current) {
      holdAt(current.ordinal);
      return true;
    }
    checked.add(active);
    const next = rows?.find((row) => !checked.has(row.key));
    if (!next) return false;
    active = next.key;
    holdAt(next.ordinal);
    return true;
  };
}

function unreadProbeLanding(
  line: CourierUnreadLine,
  hold: ChatMessagesProps["holdTranscriptOrdinal"],
  base: PendingScrollRequestLanding,
): PendingScrollRequestLanding | null {
  const firstProbe = line.probeRows?.[0];
  if (firstProbe && hold) {
    const holdAt = holdJumpRow(hold, firstProbe.ordinal);
    return {
      ...base,
      waitingForUnread: line.showing,
      holdAt,
      nextProbe: continueUnreadProbe(firstProbe.key, holdAt),
    };
  }
  return null;
}

// A projected heading is hydrated even when the reply itself is cold.
function unreadDestination(
  line: CourierUnreadLine,
  row: TranscriptListRow | undefined,
) {
  const hydrated = row?.kind === "hydrated";
  const content = hydrated ? row.activity?.content : undefined;
  const heading = content?.kind === "head" ? content : null;
  const reply = heading ? line.loadedReply : null;
  const blockId = line.target?.firstBlockId;
  return {
    messageId: line.target?.firstRowId ?? reply?.rowKey ?? line.rowKey,
    loadedBlockId: reply?.blockId ?? null,
    loaded:
      hydrated &&
      (heading === null ||
        heading.sends.some((send) => send.blockId === blockId)),
  };
}

function unreadLanding(
  line: CourierUnreadLine,
  rows: readonly TranscriptListRow[],
  hold: ChatMessagesProps["holdTranscriptOrdinal"],
  requestId: number,
): PendingScrollRequestLanding | null {
  const row = rows.find((candidate) => candidate.key === line.rowKey);
  const destination = unreadDestination(line, row);
  const base: PendingScrollRequestLanding = {
    kind: "boundary",
    source: "new-line",
    requestId,
    messageId: destination.messageId,
    blockId: null,
    glide: false,
    state: "pending",
  };
  if (line.pending) return { ...base, waitingForUnread: line.showing };
  const probe = unreadProbeLanding(line, hold, base);
  if (probe !== null) return probe;
  const blockId = line.target?.firstBlockId;
  if (!blockId)
    return row?.kind === "hydrated"
      ? { ...base, blockId: destination.loadedBlockId }
      : null;
  const unread = { blockId, showing: line.showing };
  if (destination.loaded) return { ...base, unread };
  const ordinal = row?.ordinal ?? line.target.ordinal;
  if (ordinal === null || !hold) return null;
  return {
    ...base,
    unread,
    holdAt: holdJumpRow(hold, ordinal),
  };
}

export type ChatMessageScrollRequest = (
  | {
      readonly kind: "boundary";
      readonly rowId: string;
      readonly requestId: number;
    }
  | {
      readonly kind: "message";
      readonly messageId: string;
      /** Card to open within the target row, or `null` for a row-level jump. */
      readonly blockId: string | null;
      readonly requestId: number;
      /**
       * Scroll visibly to the row while motion is on, rather than landing in
       * one frame (`QUOTE_GLIDE_NEAR_VIEWPORTS`). Holds the view of the bot's
       * chat it was asked for in: the other view drops it.
       */
      readonly glide?: BotChatView;
    }
  | {
      readonly kind: "end";
      readonly requestId: number;
      /** History edits should follow the replacement without animating through deleted rows. */
      readonly animated?: boolean;
    }
) & { readonly jump?: ChatTranscriptJumpRequest; readonly viewOffset?: number };

const EMPTY_BACKGROUND_TOOL_BLOCK_IDS: ReadonlySet<string> = new Set();
const lastListIndex = new WeakMap<
  RefObject<LegendListRef | null>,
  IndexedTranscriptRows
>();
const EMPTY_ROW_INDEX_BY_KEY: ReadonlyMap<string, number> = new Map();
/** Stable identity, so the legacy line's skeleton hand-off stays a no-op. */
const EMPTY_ROW_SKELETON: readonly (RowSkeletonEntry | undefined)[] = [];

interface PersistedTimelineRestorePolicy {
  readonly isAborted: () => boolean;
  readonly onValidated: () => void;
  readonly onExhausted: () => void;
  readonly onBlocked?: () => void;
  readonly onSliceCancelled?: () => void;
  readonly acceptEdgeClamp?: true;
  /** Where in the row the reader was reading (`readingViewOffset`); null
   *  places the row by its offset alone. */
  readonly reading: SavedChatReaderAnchorReading | null;
  /** Pre-collapse inset from `messageId`'s outer top to its Courier message
   *  body, so a transient day heading added or removed while collapsed does
   *  not move the visible message body on replay. */
  readonly courierBodyInset?: number | null;
}

interface NavigationRestoreRecovery {
  readonly blockingPins: readonly string[] | null;
  /** An issued request retains the coordinate until it accepts a landing or drains. */
  readonly ownedByRequest?: true;
}

function hasDrawnReplacement(
  saved: SavedChatTabScrollState | null,
  place: SavedChatTabScrollState,
  rowKeys: readonly string[],
): boolean {
  return (
    place !== saved &&
    place.anchorMessageId !== null &&
    rowKeys.includes(place.anchorMessageId)
  );
}

function projectedRestoreReplacement(
  identity: ChatTabPersistenceIdentity,
  rowKeys: readonly string[],
  targets: FoldedOutsideRows["targets"],
  window: TranscriptWindow | null,
): SavedChatTabScrollState | null {
  const saved = peekSavedChatTabState(identity);
  return (
    placeInActivityLine(saved, targets, rowKeys) ??
    selectCompletedWindowRestoreNeighbor(
      saved,
      () => restoreChatTabStateForMount(identity, rowKeys),
      rowKeys,
      window,
    )
  );
}

function hydrationAnchor(
  pending: string | null,
  saved: SavedChatTabScrollState | null,
  waiting: boolean,
  { rows, targets }: Pick<FoldedOutsideRows, "rows" | "targets">,
): string | null {
  if (waiting) return null;
  if (!pending || !targets.size || !saved) return pending;
  return (
    placeInActivityLine(
      saved,
      targets,
      rows.map((row) => row.key),
    )?.anchorMessageId ?? pending
  );
}

function selectCompletedWindowRestoreNeighbor(
  saved: SavedChatTabScrollState | null,
  readMountRestore: () => SavedChatTabScrollState,
  rowKeys: readonly string[],
  window: TranscriptWindow | null,
): SavedChatTabScrollState | null {
  if (
    window?.skeletonComplete !== true ||
    window.invalidated ||
    saved === null ||
    savedPlaceStandIns(saved).length === 0
  ) {
    return null;
  }
  return restoreNeighboringChatAnchor(saved, readMountRestore(), rowKeys);
}

/**
 * A row's height before the list has drawn it: the height memory's answer for
 * the skeleton entry that describes it, which is the measured height for a row
 * drawn before and a calibrated estimate otherwise. A part of a long turn
 * takes its share of the turn.
 */
function estimatedTranscriptRowHeight(
  row: TranscriptListRow,
  skeleton: readonly (RowSkeletonEntry | undefined)[],
  memory: ChatTranscriptRowHeightMemory,
): number {
  let entry: RowSkeletonEntry | null = null;
  if (row.kind === "placeholder") entry = row.entry;
  else if (row.ordinal !== null) entry = skeleton[row.ordinal] ?? null;
  const whole = memory.placeholderHeight(entry);
  return row.kind === "hydrated" && row.part !== null
    ? whole / row.part.count
    : whole;
}
/** `awaitScrollSettle`'s fallback timeout when `scrollend` never fires
 *  (jsdom, some browsers) - exported so tests can wait past it rather than
 *  hardcoding a copy of this number. Used only by the DOM-event-based
 *  `scrollToEnd`/`navigateToMessage` settle paths - the anchor engine's
 *  Promise-based settle uses its own, longer, `CHAT_TIMELINE_ANCHOR_SCROLL_
 *  PROMISE_TIMEOUT_MS` below (this shorter window is unsafe
 *  as a validate-and-settle deadline for an animated anchor scroll). */
export const CHAT_ANCHOR_SETTLE_FALLBACK_MS = 750;
/** The full library contract this must clear is TWO
 *  sequential windows, not one - `IMPERATIVE_SCROLL_SETTLE_MAX_WAIT_MS` =
 *  800ms (vendored `react.js:6624`, the readiness poll BEFORE the library
 *  even issues the underlying scroll - a data/measurement transition can
 *  occupy this whole window) THEN `SCROLL_END_MAX_MS` = 1500ms (vendored
 *  `react.js:1486`, the animated-scroll ownership ceiling AFTER issue) -
 *  worst case 2300ms before the library's own promise resolves. 800 + 1500
 *  + ~300ms scheduling margin = 2600ms. NOTE: correctness no longer
 *  depends on this exact number - `awaitChatTimelineScrollPromiseSettle`'s
 *  fallback now ALWAYS routes into the validate-failure path on expiry
 *  (never a blind settle), so a future LegendList bump past this value
 *  degrades to an extra reissue cycle, not a false-settled anchor. Kept
 *  contract-accurate anyway so an expiry remains the rare, truly-abnormal
 *  case rather than routinely consuming a retry against a scroll that was
 *  always going to finish on its own - if either cited constant changes,
 *  this comment (not just the number) needs updating. */
export const CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS = 2_600;
/** Pixel tolerance for the settle/re-issue validation below - a
 *  navigation whose landing is off by more than this is treated as a real
 *  undershoot, not float/rounding noise. */
const CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX = 1;

/** Bounded retry count for the settle/re-issue loop (at most 2-3) - the
 *  upper end, since the field bug this fixes needed
 *  multiple manual pill re-clicks to converge and the goal is to absorb that
 *  automatically in one operation. */
const CHAT_TIMELINE_NAVIGATION_MAX_RETRIES = 3;
/** How far under the top of the view the New line lands, so the end of the
 *  message before it, the reader's own last one as a rule, stays in sight. */
const CHAT_TIMELINE_UNREAD_LINE_PEEK_PX = 72;
/** A gliding landing whose laid-out target is within this many viewport
 *  heights of the view glides all the way there: the rows on the way are
 *  mounted, so the motion passes through real content. A target whose rows
 *  had to be fetched or re-seated never glides: it lands in one frame. */
const QUOTE_GLIDE_NEAR_VIEWPORTS = 3;
/** A farther one, loaded but not laid out, cannot be scrolled through
 *  honestly: it is placed this many viewport heights short of the landing, on
 *  the side the reader came from, and glides the rest, so the eye still sees
 *  which way it went. */
const QUOTE_GLIDE_APPROACH_VIEWPORTS = 0.6;
/** How long a glide takes, easing out. Driven frame by frame rather than by
 *  the browser's smooth scroll: the list moves the view whenever a row above
 *  it is measured, and any such write cancels a smooth scroll partway. */
const QUOTE_GLIDE_DURATION_MS = 350;
/** After the instant step of a far glide, the rows it brought into view
 *  are measured before the glide starts, for at most this many frames. */
const QUOTE_GLIDE_MEASURE_MAX_FRAMES = 15;

// Until its predecessor loads, a reply may open the day. Land the
// message itself at the usual offset with that heading above it.
function dayHeadingMayMove(
  request: PendingScrollRequestLanding,
  courierSkin: boolean,
  glide: boolean,
  previous: TranscriptListRow | undefined,
): boolean {
  return (
    courierSkin &&
    !glide &&
    request.kind === "message" &&
    previous?.kind === "placeholder"
  );
}

// When New or a day heading moves to an older page the former row shrinks.
// Legend List defers web shrink measurements by a frame, leaving a gap
// below that row. Publish its new size in this same layout pass.
function measureDividerRow(list: LegendListRef | null, key: string): boolean {
  if (!list) return false;
  const state = list.getState();
  const index = state.indexByKey(key);
  const row: unknown = index === undefined ? null : state.elementAtIndex(index);
  if (!(row instanceof HTMLElement)) return false;
  const { height, width } = row.getBoundingClientRect();
  if (height <= 0 || width <= 0) return false;
  list.setItemSize(key, { height, width });
  return true;
}

function easeOutCubic(progress: number): number {
  return 1 - (1 - progress) ** 3;
}

/**
 * Moves the view to `glide.destination()` over `QUOTE_GLIDE_DURATION_MS`,
 * easing out. The destination is read again every frame and the view placed
 * the remaining distance from it, so a row measured on the way, which moves
 * the view and the destination alike, does not break the motion. Every write
 * goes through `glide.write`. Resolves at the end, or on the first frame
 * `glide.over()` holds or the destination is gone.
 */
function glideScrollNode(glide: {
  readonly node: HTMLElement;
  readonly destination: () => number | null;
  readonly over: () => boolean;
  readonly write: (offset: number) => void;
}): Promise<void> {
  const first = glide.destination();
  if (first === null) return Promise.resolve();
  const distance = first - glide.node.scrollTop;
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const step = (): void => {
      const target = glide.destination();
      if (glide.over() || target === null) {
        resolve();
        return;
      }
      const progress = Math.min(
        1,
        (performance.now() - startedAt) / QUOTE_GLIDE_DURATION_MS,
      );
      glide.write(target - distance * (1 - easeOutCubic(progress)));
      if (progress === 1) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/** `1` for a view below its destination (`offset` at or above zero), else
 *  `-1`. */
function sideOf(offset: number): 1 | -1 {
  return offset >= 0 ? 1 : -1;
}

/** Whether a scroll request is a reply quote's (`ChatMessageScrollRequest`). */
function isQuoteGlide(request: ChatMessageScrollRequest): boolean {
  return request.kind === "message" && request.glide !== undefined;
}

/** Whether a reply quote's request reached a view of the chat other than the
 *  one it was pressed in. */
function quoteGlideOutsideItsView(
  request: ChatMessageScrollRequest,
  view: BotChatView,
): boolean {
  return (
    request.kind === "message" &&
    request.glide !== undefined &&
    request.glide !== view
  );
}

/** A landing's glide fields from its request. */
function quoteLandingGlide(
  request: ChatMessageScrollRequest,
): Pick<PendingScrollRequestLanding, "glide"> {
  return { glide: isQuoteGlide(request) };
}

/** Whether a request's landing rings as it is issued: a gliding one rings on
 *  arrival instead, which is what hands keyboard focus to the landed bubble
 *  (`courier-quote-strip.tsx`), not mounted until the glide brings it in. */
function ringsAtIssue(
  request: ChatMessageScrollRequest,
  glides: boolean,
): boolean {
  return request.kind === "message" && !glides;
}

/** The reader's own pointer input that can move the list; scroll keys end a
 *  glide in the transcript's own key handler, which runs first. */
const READER_INPUT_EVENTS = ["wheel", "touchstart", "pointerdown"] as const;

/**
 * Calls `onInput` once, on the first reader input inside `node`, ahead of any
 * other listener (window, capture phase). Returns the stop.
 */
function watchReaderInput(node: HTMLElement, onInput: () => void): () => void {
  const watching = new AbortController();
  const listener = (event: Event): void => {
    if (!(event.target instanceof Node) || !node.contains(event.target)) return;
    watching.abort();
    onInput();
  };
  for (const type of READER_INPUT_EVENTS) {
    window.addEventListener(type, listener, {
      capture: true,
      passive: true,
      signal: watching.signal,
    });
  }
  return () => {
    watching.abort();
  };
}

/** Resolves once `read()` returns the same number on two frames running, or
 *  `over()` holds, or after `maxFrames`; `null` is never steady. */
function awaitSteadyValue(
  read: () => number | null,
  over: () => boolean,
  maxFrames: number,
): Promise<void> {
  return new Promise((resolve) => {
    let last = read();
    let frames = 0;
    const tick = (): void => {
      const value = read();
      frames += 1;
      if ((value !== null && value === last) || over() || frames >= maxFrames) {
        resolve();
        return;
      }
      last = value;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
/** How far the saved row's own position may differ between two consecutive
 *  settles and still count as having HELD STILL, for the restore's
 *  still-settling check below. A tolerance, never a cap: it is not a budget
 *  and nothing is refused for exceeding it.
 *
 *  A tolerance rather than equality because the rows above the saved row are
 *  re-measured repeatedly while a transcript settles, and every one of those
 *  re-measurements nudges the saved row's position. The regression covering
 *  this drives that directly, stepping a row's padding in 12px increments for
 *  as long as it runs, with the list's size cache trailing each step by one
 *  ResizeObserver delivery - so two consecutive settles can read positions a
 *  few pixels apart with nothing wrong. Strict equality would hold only when
 *  two settles happened to catch the same step: a coin flip rather than
 *  convergence, and it would equally accept a premature landing whenever two
 *  settles matched inside the half-measured window.
 *
 *  The error it has to catch is three orders larger: a restore that accepted
 *  while the transcript was half measured put the saved row at 4430 where a
 *  settled one puts it at ~10250, a 5,820px miss. So this sits far above a few
 *  pixels of re-measurement and far below that gap. Acceptance itself still
 *  uses `CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX`; this only decides
 *  whether the position is still moving. If the measurement above changes,
 *  this comment needs updating with the number. */
const CHAT_TIMELINE_RESTORE_POSITION_HELD_EPSILON_PX = 64;

/** The controller's own follow-vs-free scroll state - a pure mirror of
 *  LegendList's strict `isAtEnd`, never an independent source of truth. */
type ChatTimelineScrollMode = "following-end" | "free-scrolling";

type ChatEndNavigationCause =
  | "pill"
  | "end-key"
  | "end-request"
  | "saved-anchor-gone"
  | "saved-restore-failed"
  | "visibility-replay";

function resolvePersistedChatTabScrollMode(
  scrollMode: ChatTimelineScrollMode,
  viewport: ChatMessagesProps["conversationViewport"],
): ChatTabScrollMode {
  if (viewport?.endOutsideRows) return "free-scrolling";
  return scrollMode === "following-end" ? "following-end" : "free-scrolling";
}

function savedConversationPositionFields(
  viewport: ChatMessagesProps["conversationViewport"],
  row: TranscriptListRow | null,
): Pick<SavedChatTabScrollState, "conversationPosition"> {
  if (viewport === undefined || row?.kind !== "hydrated") return {};
  const position = viewport.positionOf(row.model.id);
  return position === undefined ? {} : { conversationPosition: position };
}

function reportConversationScrollDirection(
  viewport: ChatMessagesProps["conversationViewport"],
  direction: ChatTimelineReaderGesture["direction"],
): void {
  viewport?.onScrollDirection(
    direction === "indeterminate" ? null : direction === "toward-end",
    true,
  );
}

/** Where the scroll node was in the commit that concealed it. `null` only
 *  for a bottom-follower with no reported position: a follower is judged by
 *  the live edge, never by this. */
interface ConcealedScrollGeometry {
  readonly scrollTop: number | null;
}

/**
 * A concealment that leaves the list laid out (see `keptConcealmentRef`):
 * whether the list followed the end when it was hidden, and whether its
 * scroll node has reported a scroll since.
 */
interface KeptConcealment {
  readonly follows: boolean;
  scrolled: boolean;
}

/**
 * The scroll node's geometry in the hide commit, or `null` when that commit
 * had already collapsed it. "Collapsed" is read two ways, because the browser
 * applies a `display:none` ancestor before any effect runs: a zero box, or a
 * `scrollTop` that no longer matches the last one a `scroll` event reported
 * while visible (a collapse resets it silently). A bottom-follower whose
 * node still reads at the strict edge is intact whatever the last event said,
 * since following moves `scrollTop` through LegendList's own writes. With no
 * reported position at all the answer is unknown, and unknown replays.
 */
function readIntactConcealedGeometry(
  node: HTMLElement | undefined,
  lastVisibleScrollTop: number | null,
): ConcealedScrollGeometry | null {
  if (node === undefined || node.clientHeight <= 0) return null;
  const geometry: ChatTimelineScrollGeometry = {
    scrollTop: node.scrollTop,
    clientHeight: node.clientHeight,
    scrollHeight: node.scrollHeight,
  };
  if (isChatTimelineAtStrictBottom(geometry)) return geometry;
  if (lastVisibleScrollTop === null) return null;
  return geometry.scrollTop === lastVisibleScrollTop ? geometry : null;
}

/** A point captured on this latch can resume without replaying a row offset. */
function hasRetainedReaderAnchor(
  generation: number | undefined,
  source: ChatTimelineFollowLatch["readerAnchor"] | null,
  latch: ChatTimelineFollowLatch | null,
): boolean {
  return (
    generation !== undefined &&
    latch !== null &&
    latch.readerAnchor === source &&
    latch.readerAnchor.getSnapshot().capture?.generation === generation
  );
}

/**
 * Whether a list shown again after concealment is exactly where the reader
 * left it, so the visibility handoff can skip its replay (see
 * `concealedScrollGeometryRef` in `ChatMessagesInner`).
 *
 * The box survived the whole concealment when it was intact at hide
 * (`readIntactConcealedGeometry`) AND is measurable now: a collapse in
 * between resets `scrollTop`, so the equality for a free reader also fails
 * for a box that collapsed and came back. A bottom-follower is judged by the
 * live edge rather than by `scrollTop`, because content that arrived while
 * hidden legitimately moved it - and when it did, the follower still needs
 * its `scrollToEnd`.
 */
function listUndisturbedSinceConcealment(
  concealed: ConcealedScrollGeometry | null,
  node: HTMLElement | undefined,
  replayMode: ChatTabScrollMode,
  retainsReaderAnchor: boolean,
): boolean {
  if (concealed === null || node === undefined || node.clientHeight <= 0) {
    return false;
  }
  if (replayMode === "following-end") {
    return isChatTimelineAtStrictBottom({
      scrollTop: node.scrollTop,
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
    });
  }
  // The live list can reflow without disturbing its in-row reading point.
  return retainsReaderAnchor || node.scrollTop === concealed.scrollTop;
}

/** The scroll offset that lands `index`'s row at `viewOffset` px from the
 *  viewport top - the restoration convergence loop's issue/reissue target.
 *  Inverse of `captureChatFreeScrollingOffset`. */
function expectedTimelineScrollTop(
  list: LegendListRef,
  index: number,
  viewOffset: number,
  topOffsetAdjustment: number,
): number | null {
  const rowTop = list.getState().positionAtIndex(index);
  if (typeof rowTop !== "number" || !Number.isFinite(rowTop)) {
    return null;
  }
  return rowTop + topOffsetAdjustment - viewOffset;
}

/** A snapshot of the list geometry a mount-time free-scrolling restore's
 *  target row depends on - read fresh from the list at either issue or
 *  abort time, so both call sites stay in sync by construction.
 *  `rowPosition` is the target row's own measured position, independent of
 *  header/footer padding: LegendList reports its real header size via a
 *  metrics callback shortly after every mount, settling from an initial 0
 *  as a routine bootstrap unrelated to content - comparing that pad
 *  directly would treat that normal settling as a geometry change on every
 *  restore. */
interface FreeRestoreGeometry {
  readonly scrollTop: number | null;
  readonly scrollHeight: number | null;
  readonly clientHeight: number | null;
  /** Null when there is no list or no target row to read. Undefined when
   *  the list has one but the layout pass has not laid it out, which
   *  `positionAtIndex` answers with no position rather than a number. */
  readonly rowPosition: number | null | undefined;
}

/**
 * The store half of follow-reattach suppression: the window was voided and its
 * replacement index has not finished streaming back. Each commit of that
 * recovery reshapes the list under the reader, so a strict-bottom landing
 * during it is the list's, not the reader's.
 */
function parkedRestoreHasCurrentAbsence(
  window: TranscriptWindow,
  row: { readonly key: string; readonly ordinal: number },
  parked: { readonly key: string; readonly ordinal: number } | null,
): boolean {
  return (
    parked?.ordinal === row.ordinal &&
    parked.key === row.key &&
    window.skeletonComplete &&
    !window.invalidated &&
    window.skeleton[row.ordinal]?.rowId === row.key &&
    hasCurrentUnavailableDeclaration(window, row.ordinal, row.key)
  );
}

function parkedRestoreWaitsForAuthority(
  window: TranscriptWindow,
  row: { readonly key: string; readonly ordinal: number },
  parked: { readonly key: string; readonly ordinal: number } | null,
): boolean {
  return (
    parked?.key === row.key &&
    parked.ordinal === row.ordinal &&
    !parkedRestoreHasCurrentAbsence(window, row, parked)
  );
}

function isTranscriptWindowRecovering(
  window: TranscriptWindow | null,
): boolean {
  return (
    window !== null && (window.invalidated || window.carriedSkeleton.length > 0)
  );
}

/**
 * Whether the host served this row whole. A fresh span seats only rows served
 * complete (`incompleteRowIds` are withheld), so its body is every record of
 * the row. A drawn row proves nothing: a live record or a stale body can draw
 * part of one, and the legacy line's backfill delivers a turn in pieces.
 */
function isRowServedWhole(
  window: TranscriptWindow | null,
  rowId: string,
): boolean {
  return window?.spans.some((span) => span.rowIds.includes(rowId)) === true;
}

/** The saved owner must be the currently indexed, freshly served body. */
function currentRestoreOwner(
  window: TranscriptWindow,
  row: { readonly key: string; readonly ordinal: number | null },
): boolean {
  const ordinal = row.ordinal;
  if (
    ordinal === null ||
    window.invalidated ||
    !window.skeletonComplete ||
    window.skeletonStreamCoveredThrough < window.rowCount ||
    window.carriedSkeleton.length > 0 ||
    window.skeleton[ordinal]?.rowId !== row.key ||
    window.passiveFollowBodyFences.get(ordinal) === row.key ||
    window.untrackedRetainedSiblingRows.has(row.key)
  )
    return false;
  return window.spans.some(
    (span) => span.rowIds[ordinal - span.fromOrdinal] === row.key,
  );
}

/**
 * No proof makes the tail a destination while a closed fold, an index with no
 * rows, or a send the host has not stored yet ends the list.
 */
function restoreDestinationCanBeProven(
  window: TranscriptWindow,
  rows: readonly TranscriptListRow[],
): boolean {
  const displayed = rows.at(-1);
  return (
    window.rowCount > 0 &&
    displayed !== undefined &&
    displayed.kind !== "fold" &&
    !(displayed.kind === "hydrated" && isUnstoredLocalSend(displayed.model))
  );
}

function hasCurrentFollowBaseline(
  state: ChatSessionState | undefined,
  baselineEpoch: number,
): boolean {
  return (
    state !== undefined &&
    state.connectionStatus === "open" &&
    state.snapshotLoaded &&
    baselineEpoch !== NO_TRANSCRIPT_BASELINE &&
    state.connectionEpoch === state.transcriptBaselineEpoch &&
    baselineEpoch === state.transcriptBaselineEpoch
  );
}

function unprovenReactionTail(window: TranscriptWindow): boolean {
  const ordinal = window.rowCount - 1;
  const tail = window.skeleton[ordinal];
  return (
    tail?.personReaction === true &&
    !freshSpanNamesRow(window, ordinal, tail.rowId) &&
    !hasCurrentUnavailableDeclaration(window, ordinal, tail.rowId)
  );
}

function isFollowWindowRowCurrent(input: {
  readonly folded: FollowActivity;
  readonly state: ChatSessionState;
  readonly window: TranscriptWindow | null;
  readonly row: TranscriptListRow;
  readonly view: TranscriptRowView | null;
  readonly readerId: string;
}): boolean {
  const { state, window, row, view, readerId } = input;
  if (window === null) return row.kind === "hydrated";
  if (window !== state.transcriptWindow) return false;
  let proven: boolean;
  switch (row.kind) {
    case "placeholder":
      if (row.provenance !== "index") return false;
      if (row.unavailable !== true) {
        if (row.key.startsWith("setup-card:"))
          state.requestPassiveFollowBodyProof(row.ordinal, readerId);
        return false;
      }
      proven = currentWindowCanProveUnavailable(
        window,
        state.transcriptWindow,
        {
          ...row,
          folded: input.folded,
          hidesIndexedRow: view?.hidesIndexedRow,
        },
      );
      break;
    case "hydrated":
      proven = currentWindowCanProveRow(window, state.transcriptWindow, {
        ...row,
        folded: input.folded,
        hidesIndexedRow: view?.hidesIndexedRow,
      });
      break;
    default:
      return false;
  }
  const tailOrdinal = window.rowCount - 1;
  const omittedReaction = unprovenReactionTail(window);
  if (
    !proven &&
    (window.passiveFollowBodyFences.size > 0 ||
      row.key.startsWith("setup-card:") ||
      omittedReaction)
  ) {
    // The settled passive latch is asking about this rendered suffix.
    state.requestPassiveFollowBodyProof(
      omittedReaction ? tailOrdinal : (row.ordinal ?? tailOrdinal),
      readerId,
    );
  }
  return proven;
}

function followWindowEvidenceChanged(
  previous: TranscriptWindow | null,
  current: TranscriptWindow | null,
): boolean {
  return (
    previous !== current &&
    (previous?.spans !== current?.spans ||
      previous?.passiveFollowBodyFences !== current?.passiveFollowBodyFences ||
      followWindowIndexEvidenceChanged(previous, current))
  );
}

function followWindowIndexEvidenceChanged(
  previous: TranscriptWindow | null,
  current: TranscriptWindow | null,
): boolean {
  return (
    previous?.skeletonComplete !== current?.skeletonComplete ||
    previous?.skeletonStreamCoveredThrough !==
      current?.skeletonStreamCoveredThrough ||
    previous?.unavailableRowOrdinals !== current?.unavailableRowOrdinals ||
    previous?.unavailableRowIds !== current?.unavailableRowIds ||
    previous?.unavailableRowProofWithheld !==
      current?.unavailableRowProofWithheld
  );
}

/** LegendList's web implementation can return null before its scroll element
 * attaches even though the cross-platform public type is non-null. Keep that
 * runtime boundary explicit for mount-time restoration reads. */
function getScrollableNodeOrNull(list: LegendListRef): HTMLElement | null {
  return list.getScrollableNode();
}

function isLaidOutScrollNode(node: HTMLElement | null): node is HTMLElement {
  return node !== null && node.clientHeight > 0;
}

function measureFreeRestoreGeometry(
  list: LegendListRef | null,
  index: number | undefined,
): FreeRestoreGeometry {
  if (list === null) {
    return {
      scrollTop: null,
      scrollHeight: null,
      clientHeight: null,
      rowPosition: null,
    };
  }
  const scrollNode = getScrollableNodeOrNull(list);
  const rowPosition =
    index === undefined ? null : list.getState().positionAtIndex(index);
  if (!scrollNode) {
    return {
      scrollTop: null,
      scrollHeight: null,
      clientHeight: null,
      rowPosition,
    };
  }
  return {
    scrollTop: scrollNode.scrollTop,
    scrollHeight: scrollNode.scrollHeight,
    clientHeight: scrollNode.clientHeight,
    rowPosition,
  };
}

/** The target and content/geometry fingerprint actually issued by a
 *  mount-time free-scrolling restore, captured once - never recomputed from
 *  the latest list state, or automatic content/layout movement during
 *  settle (append, in-place growth, reorder) would always agree with
 *  wherever the geometry currently sits. */
interface IssuedFreeRestoreTarget {
  readonly targetScrollTop: number | null;
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly geometry: FreeRestoreGeometry;
}

/** A past-target landing is only trustworthy as reader motion if nothing
 * that could have moved the viewport out from under the restore happened in
 * between - append, in-place growth, or a reorder all drive LegendList's
 * own static `maintainScrollAtEnd` regardless of reader input. Require row
 * identity/order, scroll height, viewport height, and the target row's own
 * position to still match what was issued before trusting the raw scrollTop
 * comparison.
 *
 *  The issued position is narrowed to a number rather than tested against
 *  `null`, as `isStillSettling` narrows the same withheld reading: the list
 *  gives no position for a row it has not laid out, and two withheld
 *  readings are equal to each other, so comparing them would report the
 *  position as unmoved on no evidence at all. The live position needs no
 *  test of its own - it is compared for equality against a number, which a
 *  withheld reading cannot satisfy. */
function isDemonstrablyPastIssuedFreeRestoreTarget(
  issued: IssuedFreeRestoreTarget,
  liveRows: ReadonlyArray<TranscriptListRow>,
  live: FreeRestoreGeometry,
): boolean {
  const issuedRowPosition = issued.geometry.rowPosition;
  const geometryAndContentUnchanged =
    liveRows === issued.rows &&
    issued.geometry.scrollHeight !== null &&
    live.scrollHeight === issued.geometry.scrollHeight &&
    issued.geometry.clientHeight !== null &&
    live.clientHeight === issued.geometry.clientHeight &&
    typeof issuedRowPosition === "number" &&
    Number.isFinite(issuedRowPosition) &&
    live.rowPosition === issuedRowPosition;
  return (
    geometryAndContentUnchanged &&
    issued.targetScrollTop !== null &&
    live.scrollTop !== null &&
    live.scrollTop >
      issued.targetScrollTop + CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX
  );
}

type ChatKeyboardScrollAction =
  | "page-up"
  | "page-down"
  | "space-up"
  | "space-down"
  | "line-up"
  | "line-down"
  | "top"
  | "bottom";

/** Space's step, as a share of the viewport: the browser's own (Chromium
 *  steps a page by 87.5% of it, measured here at 400, 700 and 1000 px tall),
 *  so the last lines of one screen stay on the next. */
const CHAT_SPACE_SCROLL_PAGE_FRACTION = 0.875;

/** What Space acts on rather than scrolls past: a control it presses or
 *  toggles, a field it types into. */
const SPACE_ACTIVATED_SELECTOR = [
  "button",
  "summary",
  "select",
  "input",
  "textarea",
  "a[href]",
  "[contenteditable]",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="link"]',
  // An element that takes Space itself: a bot's bubble on a touch screen,
  // where Space shows or hides its actions.
  "[data-space-activates]",
].join(",");

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.isContentEditable)
  );
}

function isUnmodified(event: globalThis.KeyboardEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}

/**
 * Controls whose own keyboard contract is bound to the arrows: text entry,
 * value pickers, and anything that opens or steps a list on them (the
 * composer's provider-reauth `SelectTrigger` is a `role="combobox"`; Radix
 * dropdown triggers advertise `aria-haspopup` and open on ArrowDown). Arrows
 * aimed at those must reach them, so the transcript does not claim them.
 *
 * Deliberately NOT listed: plain buttons, links, `role="tab"`, and focusable
 * chrome in general. A canvas tab is a `role="tab"` div with `tabIndex={0}` and
 * has no arrow behaviour of its own - focus parks there after a tab click, and
 * that IS a transcript-scroll target.
 */
const ARROW_KEY_OWNER_SELECTOR = [
  "input",
  "select",
  "textarea",
  '[contenteditable="true"]',
  '[role="combobox"]',
  '[role="grid"]',
  '[role="gridcell"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="radiogroup"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="tablist"]',
  '[role="textbox"]',
  '[role="tree"]',
  '[role="treeitem"]',
  // Only popups the arrows actually open/step. A `dialog` popup (Radix
  // `PopoverTrigger`, e.g. the composer's context-usage chip) activates on
  // Enter/Space, so it must not hold the arrows hostage. Bare `true` is the
  // legacy spelling of `menu`.
  '[aria-haspopup="true"]',
  '[aria-haspopup="menu"]',
  '[aria-haspopup="listbox"]',
  '[aria-haspopup="tree"]',
  '[aria-haspopup="grid"]',
].join(",");

function ownsArrowKeys(target: EventTarget | null): boolean {
  if (isEditableTarget(target)) return true;
  if (!(target instanceof Element)) return false;
  if (target.closest(ARROW_KEY_OWNER_SELECTOR) !== null) return true;
  return target.closest(CHAT_TURN_MINIMAP_KEYBOARD_OWNER_SELECTOR) !== null;
}

/**
 * The minimap rail's single hit-target implements its own roving-selection
 * keyboard contract (arrows/Home/End/Enter/Space) while focused - unlike
 * `ownsArrowKeys`, plain Home/End otherwise has NO owner exemption at all
 * (they scroll the transcript unconditionally on macOS), so without this the
 * rail's own `onKeyDown` never sees them: this capture-phase listener runs
 * first and calls `stopPropagation`.
 */
function ownsBoundaryKeys(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  // A toolbar moves along its items on Home/End, as a message's actions do
  // on a touch screen.
  return (
    target.closest(CHAT_TURN_MINIMAP_KEYBOARD_OWNER_SELECTOR) !== null ||
    target.closest('[role="toolbar"]') !== null
  );
}

/**
 * A hosted chat's own DOM lives in `StableTileSurfaceHost`'s plane, not
 * inside its canvas pane's `[data-group-id]` subtree - the physical
 * ancestry lookup misses for it (and for any target inside it), so a miss
 * falls back to the hosted resolver, which walks the SAME node up to its
 * hosted-record ancestor's stamped pane id instead.
 */
function canvasPaneIdOf(node: Node | null): string | null {
  const element = node instanceof Element ? node : node?.parentElement;
  if (element === undefined || element === null) return null;
  const physicalPaneId = element
    .closest("[data-group-id]")
    ?.getAttribute("data-group-id");
  if (physicalPaneId !== undefined && physicalPaneId !== null) {
    return physicalPaneId;
  }
  return resolveHostedTileOwnership(element)?.paneId ?? null;
}

/**
 * Whether `target` sits in the same canvas pane as `tile` - the pane's tab
 * strip is a SIBLING of the tile, so containment alone cannot tell "this pane's
 * own chrome" apart from an unrelated surface.
 */
function sharesCanvasPane(tile: HTMLElement, target: Node): boolean {
  const paneId = canvasPaneIdOf(tile);
  return paneId !== null && canvasPaneIdOf(target) === paneId;
}

function hasConfiguredKeybinding(chord: ChordString): boolean {
  return Object.values(useKeybindingStore.getState().bindings).some(
    (binding) => binding === chord,
  );
}

function isMacCommandArrow(event: globalThis.KeyboardEvent): boolean {
  return (
    isMac() &&
    (event.key === "ArrowUp" || event.key === "ArrowDown") &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

/** Chromium's macOS document-boundary chord, unless a user binding owns it. */
function macCommandArrowBoundaryScrollAction(
  event: globalThis.KeyboardEvent,
): ChatKeyboardScrollAction | null {
  if (!isMacCommandArrow(event) || ownsArrowKeys(event.target)) return null;
  const chord: ChordString =
    event.key === "ArrowUp" ? "mod+arrowup" : "mod+arrowdown";
  if (hasConfiguredKeybinding(chord)) return null;
  return event.key === "ArrowUp" ? "top" : "bottom";
}

function plainArrowScrollAction(
  event: globalThis.KeyboardEvent,
): ChatKeyboardScrollAction | null {
  if (
    (event.key !== "ArrowUp" && event.key !== "ArrowDown") ||
    !isUnmodified(event) ||
    ownsArrowKeys(event.target)
  ) {
    return null;
  }
  return event.key === "ArrowUp" ? "line-up" : "line-down";
}

function homeEndBoundaryScrollAction(
  event: globalThis.KeyboardEvent,
): ChatKeyboardScrollAction | null {
  if (ownsBoundaryKeys(event.target)) return null;
  const boundary =
    isPlatformModifiedBoundaryKey(event) ||
    (isPlainBoundaryKey(event) && (isMac() || !isEditableTarget(event.target)));
  if (!boundary) return null;
  return event.key === "Home" ? "top" : "bottom";
}

/** Space and Shift+Space page the transcript as the browser would, except on
 *  anything Space presses, toggles or types into. Taken here rather than left
 *  to the browser so the transcript knows the reader moved it before it
 *  moves. */
function spaceScrollAction(
  event: globalThis.KeyboardEvent,
): ChatKeyboardScrollAction | null {
  if (
    event.key !== " " ||
    event.isComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  ) {
    return null;
  }
  const target = event.target;
  if (isEditableTarget(target) || ownsArrowKeys(target)) return null;
  if (
    target instanceof Element &&
    target.closest(SPACE_ACTIVATED_SELECTOR) !== null
  ) {
    return null;
  }
  return event.shiftKey ? "space-up" : "space-down";
}

function chatKeyboardScrollAction(
  event: globalThis.KeyboardEvent,
): ChatKeyboardScrollAction | null {
  const space = spaceScrollAction(event);
  if (space !== null) return space;
  if (event.key === "PageUp") return "page-up";
  if (event.key === "PageDown") return "page-down";
  const macCommandBoundary = macCommandArrowBoundaryScrollAction(event);
  if (macCommandBoundary !== null) return macCommandBoundary;
  const plainArrow = plainArrowScrollAction(event);
  if (plainArrow !== null) return plainArrow;
  return homeEndBoundaryScrollAction(event);
}

function chatKeyboardScrollDelta(
  scroller: HTMLElement,
  action: ChatKeyboardScrollAction,
): number {
  if (action === "top") return -scroller.scrollTop;
  if (action === "bottom")
    return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  if (action === "page-up") return -scroller.clientHeight;
  if (action === "page-down") return scroller.clientHeight;
  if (action === "space-up" || action === "space-down") {
    const step = Math.floor(
      scroller.clientHeight * CHAT_SPACE_SCROLL_PAGE_FRACTION,
    );
    return action === "space-up" ? -step : step;
  }
  return action === "line-up"
    ? -CHAT_ARROW_SCROLL_STEP_PX
    : CHAT_ARROW_SCROLL_STEP_PX;
}

/** Space moves the view as the browser's own Space does, smoothly; every
 *  other key steps it at once. */
function isSmoothKeyboardScroll(action: ChatKeyboardScrollAction): boolean {
  return action === "space-up" || action === "space-down";
}

function applyChatKeyboardScroll(
  scroller: HTMLElement,
  action: ChatKeyboardScrollAction,
  maxScrollTop: number,
): void {
  if (action === "top") {
    scroller.scrollTop = 0;
    return;
  }
  if (action === "bottom") {
    scroller.scrollTop = maxScrollTop;
    return;
  }
  if (isSmoothKeyboardScroll(action)) {
    scroller.scrollBy({
      top: chatKeyboardScrollDelta(scroller, action),
      behavior: "smooth",
    });
    return;
  }
  scroller.scrollTop = Math.min(
    maxScrollTop,
    Math.max(0, scroller.scrollTop + chatKeyboardScrollDelta(scroller, action)),
  );
}

/** A collapsible drawn around a block, by the id its open state is kept under. */
interface BlockContainer {
  readonly kind: "activity_group" | "subagent";
  readonly id: string;
}

/**
 * Every collapsible to open before `blockId` is drawn, outermost first. A
 * subagent's own card is not one of its containers: it is drawn while closed.
 */
function containersOfBlock(
  messages: ReadonlyArray<ChatMessageModel>,
  messageId: string,
  blockId: string | null,
  promotedToolBlockIds: ReadonlySet<string>,
): ReadonlyArray<BlockContainer> {
  if (blockId === null) return [];
  const message = messages.find((candidate) => candidate.id === messageId);
  if (message === undefined) return [];
  return containersInTimeline(
    buildChatActivityTimeline(message.segments, {
      turnState: message.completedAt === null ? "active" : "complete",
      promotedToolBlockIds,
      hideReasoning: !isThinkingShown(),
    }),
    blockId,
    false,
  );
}

function containersInTimeline(
  timeline: ReadonlyArray<ChatActivityTimelineItem>,
  blockId: string,
  inSubagent: boolean,
): ReadonlyArray<BlockContainer> {
  for (const item of timeline) {
    if (item.kind === "activity_group") {
      if (segmentContainsBlockId(item, blockId))
        return [{ kind: "activity_group", id: item.id }];
      continue;
    }
    if (item.kind !== "promoted_subagent") continue;
    const { segment } = item;
    if (segment.id === blockId) return [];
    if (!segmentContainsBlockId(segment, blockId)) continue;
    return [
      // A turn draws its subagent under the item's id; a subagent's own
      // conversation draws a nested one under its block id.
      { kind: "subagent", id: inSubagent ? segment.id : item.id },
      ...containersInTimeline(
        buildChatActivityTimeline(segment.children, {
          turnState: segment.isStreaming ? "active" : "complete",
          promotedToolBlockIds: EMPTY_BACKGROUND_TOOL_BLOCK_IDS,
          hideReasoning: !isThinkingShown(),
        }),
        blockId,
        true,
      ),
    ];
  }
  return [];
}

/**
 * Waits for `scrollNode` to settle after an issued scroll: the native
 * `scrollend` event, or a `timeoutMs` fallback (some environments never fire
 * `scrollend`), whichever comes first - then calls `onSettle` exactly once.
 * Returns a cancel function that tears down the pending listener/timeout
 * WITHOUT calling `onSettle`, for when something else pre-empts the wait
 * (a real user gesture, a newer operation superseding this one).
 */
function awaitScrollSettle(
  scrollNode: HTMLElement,
  onSettle: () => void,
  timeoutMs: number,
): () => void {
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    window.clearTimeout(fallbackTimer);
    scrollNode.removeEventListener("scrollend", finish);
    onSettle();
  };
  const fallbackTimer = window.setTimeout(finish, timeoutMs);
  scrollNode.addEventListener("scrollend", finish, { once: true });
  return (): void => {
    if (finished) return;
    finished = true;
    window.clearTimeout(fallbackTimer);
    scrollNode.removeEventListener("scrollend", finish);
  };
}

function rowIntersectsViewport(row: Element, viewport: DOMRect): boolean {
  const box = row.getBoundingClientRect();
  return (
    row.isConnected &&
    box.height > 0 &&
    box.width > 0 &&
    box.bottom > viewport.top &&
    box.top < viewport.bottom &&
    box.right > viewport.left &&
    box.left < viewport.right
  );
}

/**
 * Schedules `callback` two animation frames out - the reveal pass's own
 * post-layout timing convention (waits for LegendList's measurement pass to
 * settle before reading geometry). Returns a cleanup that cancels whichever
 * frame is still pending.
 */
function scheduleChatTimelineDoubleRaf(callback: () => void): () => void {
  let secondFrame: number | null = null;
  const firstFrame = requestAnimationFrame(() => {
    secondFrame = requestAnimationFrame(callback);
  });
  return (): void => {
    cancelAnimationFrame(firstFrame);
    if (secondFrame !== null) cancelAnimationFrame(secondFrame);
  };
}

/**
 * Waits for LegendList's OWN `scrollToIndex`/`scrollToOffset`
 * Promise to resolve - its target-aware finish (`finishScrollTo` in the
 * vendored source only resolves once the library itself considers that
 * specific scroll done), not any `scrollend` DOM event/timeout race
 * (`awaitScrollSettle`, still used by the pill's end navigation below).
 * Then a further double-rAF quiet window, since rows can still be mid-
 * measurement the instant the library considers itself finished.
 * `getPendingScroll` is re-invoked on every wait (never captured once) - a
 * reissue creates a NEW promise each attempt, and this must await THAT one,
 * not a stale earlier one.
 *
 * The watchdog must never become a false early settle, so the fallback
 * timer routes through the SAME `settleAfterQuietWindow` the promise path
 * uses - never settles "raw".
 *
 * No finite `timeoutMs` can be
 * PROVEN to exceed the library's full contract window with certainty - see
 * `CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS`'s own doc comment for the
 * two sequential library windows this is trying to clear. `onSettle` now
 * receives `timedOut` - `false` when the library's own promise genuinely
 * resolved (or - defensively, it never actually rejects today - if it somehow
 * rejected), `true` only when the local fallback timer fired first. The
 * caller's `validate` MUST treat `timedOut === true` as an unconditional
 * validation failure (never inspect DOM geometry in that case) so a timeout
 * can only ever drive the SAME reissue/fail-safe path an ordinary failed
 * validation already does - never a blind settle. This makes correctness
 * independent of the exact timeout value: it only trades a slower legitimate
 * scroll for an extra (still-bounded, still-safe) reissue cycle.
 */
function awaitChatTimelineScrollPromiseSettle(
  getPendingScroll: () => Promise<void>,
  onSettle: (timedOut: boolean) => void,
  timeoutMs: number,
  settleImmediatelyIf: (() => boolean) | null,
): () => void {
  let finished = false;
  let cancelDoubleRaf = (): void => {};
  const finish = (timedOut: boolean): void => {
    if (finished) return;
    finished = true;
    window.clearTimeout(fallbackTimer);
    onSettle(timedOut);
  };
  const settleAfterQuietWindow = (timedOut: boolean): void => {
    if (finished) return;
    if (!timedOut && settleImmediatelyIf !== null && settleImmediatelyIf()) {
      finish(false);
      return;
    }
    cancelDoubleRaf = scheduleChatTimelineDoubleRaf(() => finish(timedOut));
  };
  void getPendingScroll().then(
    () => settleAfterQuietWindow(false),
    () => settleAfterQuietWindow(true),
  );
  const fallbackTimer = window.setTimeout(
    () => settleAfterQuietWindow(true),
    timeoutMs,
  );
  return (): void => {
    if (finished) return;
    finished = true;
    window.clearTimeout(fallbackTimer);
    cancelDoubleRaf();
  };
}

/**
 * A generic settle/re-issue pattern for validated explicit
 * navigation (`navigateToMessage`/find/deep-link, `scrollToEnd`, restoration
 * convergence). An ANIMATED intent targets ESTIMATED geometry; the installed
 * LegendList 3.2.0 has no mid-flight retargeting as real measurements replace
 * estimates during the animation, so a long jump can settle short
 * (root-cause: rootcause-nav-landing / rootcause-send-undershoot reports).
 * After `awaitSettle` calls back, `shouldYieldToReader` (a real gesture -
 * e.g. an OS scrollbar drag that fires no wheel/touch/pointerdown of its own -
 * must still win over a still-in-flight correction, never yanking the reader
 * back) takes priority over `validate`; if it yields, `onSettledInvalid` runs
 * directly, same remedy as exhausting retries. Otherwise `validate` checks
 * the landing against fresh geometry; if off, `reissue` re-issues the SAME
 * semantic target non-animated (which resolves synchronously - `scrollTo`'s
 * `!animated` branch calls `updateScroll` directly) and this re-settles, up
 * to `maxRetries` times. `isAborted` (checked before every check) is the
 * caller's own ownership check - a generation bump or a real gesture
 * supersedes a still-in-flight operation; it must stop correcting a position
 * nobody wants anymore - a fired `isAborted` abandons without correcting
 * (someone else is already driving the UI) and only runs `onAborted`.
 * `onSettledValid` runs once the landing validates; `onSettledInvalid` runs
 * once every retry is exhausted and the landing is still off, or
 * `shouldYieldToReader` fires (neither ever called if `isAborted` fires
 * first).
 *
 * `isStillSettling` separates "the target is not where it will end up yet"
 * from "this landing missed". A caller whose target can MOVE under it while
 * the list measures - the rows above a saved row resolving from estimates to
 * real heights - would otherwise spend its whole budget on placements aimed at
 * a coordinate that no longer existed, and then report the last one as the
 * reader's arrival. When it answers true the same semantic target is re-issued
 * and the loop re-settles WITHOUT consuming a retry, because those placements
 * were not aimed badly. The budget still covers real undershoots, and the
 * reader checks above still end the loop, so a caller that answers true
 * forever is bounded by the reader rather than by the count: its own predicate
 * has to be one that goes false once the target stops moving.
 *
 * A caller that passes `false` keeps exactly the behavior it had before this
 * check existed: its landing is judged on the first settle. That says nothing
 * about whether its own target can move - only that it does not defer
 * acceptance when it does.
 */
function settleChatTimelineNavigation(input: {
  readonly awaitSettle: (onSettle: () => void) => () => void;
  readonly isAborted: () => boolean;
  readonly shouldYieldToReader: () => boolean;
  readonly isStillSettling: () => boolean;
  readonly validate: () => boolean;
  readonly reissue: () => void;
  readonly onSettledValid: () => void;
  readonly onSettledInvalid: () => void;
  readonly onAborted: () => void;
  readonly maxRetries: number;
}): () => void {
  let cancelled = false;
  let cancelActiveWait = (): void => {};
  const attempt = (retriesLeft: number): void => {
    cancelActiveWait = input.awaitSettle(() => {
      if (cancelled) return;
      if (input.isAborted()) {
        input.onAborted();
        return;
      }
      if (input.shouldYieldToReader()) {
        input.onSettledInvalid();
        return;
      }
      // Deliberately below `shouldYieldToReader`: a real gesture outranks a
      // target that is still moving, or a caller waiting for its own geometry
      // to settle would keep re-issuing over a reader who has taken over.
      if (input.isStillSettling()) {
        input.reissue();
        attempt(retriesLeft);
        return;
      }
      if (input.validate()) {
        input.onSettledValid();
        return;
      }
      if (retriesLeft <= 0) {
        input.onSettledInvalid();
        return;
      }
      input.reissue();
      attempt(retriesLeft - 1);
    });
  };
  attempt(input.maxRetries);
  return () => {
    cancelled = true;
    cancelActiveWait();
  };
}

/** Which operation owns the active navigation settle loop, and how to end it.
 *
 *  The owner is carried with the cleanup rather than inferred, because the two
 *  readers of this ref need different answers. A supersede ends whatever is
 *  registered and does not care what it was. The hide-time cancellation does:
 *  a restore has nothing left to converge on once the tile is concealed, while
 *  a cross-tile scroll request is the newer intent the show branch re-issues
 *  and must not report cancelled.
 *
 *  Whether that request is PENDING answers neither question. A request whose
 *  row is not in the rendered index yet is pending with no loop of its own -
 *  `landScrollRequestRow` returns before it registers anything - so a restore
 *  stays the owner, and a hide that read pending-ness would leave it running.
 *
 *  A phone jump waiting for its own row cancels only a saved restore. */
interface ActiveNavigationSettleCleanup {
  readonly onDividerLayout?: (key: string, mounted: HTMLElement | null) => void;
  readonly owner: "restore" | "request" | "navigation";
  readonly cancel: () => void;
}

/**
 * Virtualized chat transcript. The full derived row history is handed to
 * `ChatTimeline` (LegendList), which windows the mounted DOM to the viewport.
 * Scroll ownership is a pure mirror of LegendList's own strict `isAtEnd`
 * (`following-end` / `free-scrolling` - behavior contract: "one edge, one
 * rule"). This component also owns the composer/queued-surface overlay
 * inset math.
 */
export function ChatMessages(props: ChatMessagesProps) {
  // A local pick mounts a new list. For late history on the current list,
  // switch persistence keys and open-card stores without replaying a mount.
  const courierSkin = useCourierSkin();
  const [tab] = useState<ChatTabPersistenceIdentity>(() => ({
    tileInstanceId: props.instanceId,
    epicId: props.epicId,
    chatId: props.taskId,
    hostId: props.hostId,
  }));
  const identity = useMemo(
    () => chatViewPersistenceIdentity(tab, courierSkin),
    [tab, courierSkin],
  );
  const container = useRef<HTMLDivElement>(null);
  const committedPane = useRef(0);
  const { choice, preference } = useCourierViewPreference(
    props.taskId,
    props.canSwitchView ?? false,
  );
  const [pane, setPane] = useState({
    focused: courierSkin,
    preference,
    choice,
    pending: false,
    key: 0,
    moved: false,
  });
  const noteReaderIntent = useCallback(() => {
    setPane((current) =>
      current.moved ? current : { ...current, moved: true },
    );
  }, []);
  if (
    pane.focused !== courierSkin ||
    pane.preference !== preference ||
    pane.choice !== choice
  ) {
    // A storage event may precede its index. A reversal while waiting
    // must not turn the next automatic change into a switch.
    const changed = preference !== pane.preference || pane.choice !== choice;
    const pending = changed
      ? (preference === "conversation") !== pane.focused
      : pane.pending;
    const switched = pane.focused !== courierSkin;
    const fresh =
      switched &&
      needsFreshChatList({
        preferenceChanged: pending,
        jumpPending:
          props.scrollRequest !== null || props.transcriptJumpPending === true,
        readerMoved: pane.moved,
        destinationHasPosition:
          (pendingHydrationRestore(identity) ?? peekSavedChatTabState(identity))
            ?.mode === "free-scrolling",
      });
    setPane({
      focused: courierSkin,
      preference,
      choice,
      pending: !switched && pending,
      key: pane.key + Number(fresh),
      moved: !fresh && pane.moved,
    });
  }
  // A retired list may cancel its glide in passive cleanup. The new list
  // owns the request now, including the one cancellation for a reply quote.
  const key = pane.key;
  useInsertionEffect(() => {
    committedPane.current = key;
  }, [key]);
  const report = props.onScrollRequestSettled;
  const settled = useCallback(
    (id: number, outcome: ChatScrollRequestOutcome) => {
      if (committedPane.current === key) report?.(id, outcome);
    },
    [key, report],
  );
  // The transcript's own chat, for segments that ask its live session whether
  // a shell still exists. Memoised so the provider does not re-render every
  // consumer per transcript render; `null` with no bound host, where no live
  // session can exist to ask.
  const transcriptIdentity = useMemo<ChatTranscriptIdentity | null>(
    () =>
      props.hostId === null
        ? null
        : {
            chatId: props.taskId,
            hostId: props.hostId,
            payerHostId: props.payerHostId,
          },
    [props.hostId, props.payerHostId, props.taskId],
  );
  // Opening a chat clears its own tombstone (a
  // prior deletion is over; this is the SAME chatId only if the host has
  // genuinely recreated it, which mints a fresh chatId in practice - this
  // clear is a no-op then, but cheap and correct either way). An effect,
  // not inline in the identity's own useState initializer above - no store
  // writes during render (render-phase purity).
  //
  // Also clears the EPIC-level tombstone: `handleEpicAccessLoss` tombstones
  // by epic PREFIX (not an exact chat key - see chat-tab-persistence-
  // tombstone.ts), and unlike a chat delete, access loss is not necessarily
  // terminal (access can be regained). This tile mounting under `epicId` is
  // the signal that the epic is open/accessible again.
  useLayoutEffect(() => {
    clearChatKeyTombstone(chatTabPersistenceChatKey(identity));
    clearEpicPrefixTombstone(identity.epicId);
    clearReadingPositionTombstones(readingPositionIdentityForChat(identity));
  }, [identity]);
  // Registry-backed, keyed by tile instance id, so expanded A2A
  // cards survive a remount of this SAME instance - retention-cap or top-level
  // eviction, or a hosted-eligibility flip; no longer an inner tab switch
  // (pane chat retention) - and are evicted when
  // the tab permanently closes (canvas store's tile-removal subscriber), never
  // on a mere remount. A reopen is a new instance, not a revival of this one.
  //
  // No longer commits
  // to durable on its OWN unmount - the canvas close sweep's promotion
  // choke point (store.ts) now owns that, reading this store directly
  // before eviction. That single point covers both an active view's close
  // AND an inactive (never-mounted) view's close, which a component-owned
  // commit structurally cannot (nothing here ever runs for a view that
  // never rendered).
  const a2aOpenStore = useMemo(
    () => getOrCreateA2AOpenStore(identity),
    [identity],
  );
  // Once per transcript render, and kept by identity while no step's state
  // moves, so a streamed flush re-renders no step.
  const unsent = use(UnsentPersonMessagesContext);
  const usedNextSteps = useStableValue(
    useMemo(
      () => usedReplyNextSteps(props.messages, unsent),
      [props.messages, unsent],
    ),
    sameUsedReplyNextSteps,
  );
  const incidentNews = useStableValue(
    useMemo(() => newestIncidentNews(props.messages), [props.messages]),
    sameIncidentNews,
  );
  return (
    <A2AOpenStoreProvider store={a2aOpenStore}>
      <ChatFindForceStoreProvider tileInstanceId={props.instanceId}>
        <ChatTranscriptProvider value={transcriptIdentity}>
          <UsedReplyNextStepsContext value={usedNextSteps}>
            <IncidentNewsContext value={incidentNews}>
              <ChatListHandoff
                key={props.taskId}
                revision={key}
                container={container}
              >
                <ChatMessagesInner
                  key={key}
                  {...props}
                  onScrollRequestSettled={settled}
                  identity={identity}
                  prefersConversation={preference === "conversation"}
                  noteReaderIntent={noteReaderIntent}
                  transcriptContainerRef={container}
                />
              </ChatListHandoff>
            </IncidentNewsContext>
          </UsedReplyNextStepsContext>
        </ChatTranscriptProvider>
      </ChatFindForceStoreProvider>
    </A2AOpenStoreProvider>
  );
}

interface ChatMessagesInnerProps extends ChatMessagesProps {
  readonly prefersConversation: boolean;
  readonly noteReaderIntent: () => void;
  readonly transcriptContainerRef: RefObject<HTMLDivElement | null>;
  readonly identity: ChatTabPersistenceIdentity;
}

/**
 * Whether a closed fold holds a saved reading place: its row, or the row a
 * saved part of a turn belongs to. Never for a chat with no fold.
 */
function foldHoldsSavedPlaceAt(
  saved: SavedChatTabScrollState | null,
  rowKeys: readonly string[],
  fold: ClosedOldHistoryFold | null,
): boolean {
  if (fold === null || saved === null || saved.mode === "following-end") {
    return false;
  }
  const anchor = saved.anchorMessageId;
  if (anchor === null) return false;
  if (foldHoldsRowId(fold, anchor)) return true;
  const savedRow = savedChatTabAnchorRowKey(saved, rowKeys);
  return savedRow !== null && foldHoldsRowId(fold, savedRow);
}

// The index can name a saved row before its text is available. Keep
// readable messages on screen until we can restore the actual contents.
function canParkSavedRow(
  saved: SavedChatTabScrollState | null,
  restored: SavedChatTabScrollState,
  rows: readonly TranscriptListRow[],
  keys: readonly string[],
): boolean {
  const id = restored.anchorMessageId;
  return (
    saved?.mode === "free-scrolling" &&
    id !== null &&
    (id === saved.anchorMessageId || id === saved.anchorRowKey) &&
    rows.at(-1)?.kind === "hydrated" &&
    rows[keys.indexOf(id)]?.kind === "placeholder"
  );
}

/**
 * Non-null only when the
 * mount-time restore had to clamp away from the true saved anchor - i.e.
 * `restoreChatTabState` silently substituted a neighbor because `messages`
 * was still mid-hydration, not because the anchor is genuinely gone. The
 * hydration-retry effect resolves this against `messages` as it grows.
 */
function resolvePendingHydrationRestoreAnchorId(
  restoredTabState: SavedChatTabScrollState,
  rawSavedTabState: SavedChatTabScrollState | null,
  rows: ReadonlyArray<TranscriptListRow>,
): string | null {
  if (rawSavedTabState?.mode === "following-end") return null;
  const rawSavedAnchorMessageId = rawSavedTabState?.anchorMessageId ?? null;
  if (rawSavedAnchorMessageId === null) return null;
  if (restoredTabState.anchorMessageId !== rawSavedAnchorMessageId) {
    return rawSavedAnchorMessageId;
  }
  // A saved row drawn cold: its placeholder holds none of the content the
  // saved offset and reading name, so it lands once it is drawn.
  return rows.some(
    (row) => row.key === rawSavedAnchorMessageId && row.kind === "placeholder",
  )
    ? rawSavedAnchorMessageId
    : null;
}

function savedRestoreRequiresPersistenceGate(
  saved: SavedChatTabScrollState | null,
): boolean {
  return (
    saved !== null &&
    saved.mode !== "following-end" &&
    saved.anchorMessageId !== null
  );
}

/** The landing of `jump` among the rows a list mounts with, if it is there. */
function mountPlaceOfJump(
  jump: { readonly messageId: string; readonly blockId: string | null } | null,
  messages: ReadonlyArray<ChatMessageModel>,
  moved: ReadonlyMap<string, MovedSandbox>,
  splitLongTurns: boolean,
): SavedChatTabScrollState | null {
  if (jump === null) return null;
  const { messageId, blockId } = drawnChatBlock(messages, {
    messageId: rowDrawing(moved, messages, jump.messageId, jump.blockId),
    blockId: jump.blockId,
  });
  if (!messages.some(({ id }) => id === messageId)) return null;
  return jumpLandingPlace(
    messageId,
    chatTimelineRowKeyForBlock(messages, messageId, blockId, splitLongTurns),
  );
}

interface PendingMeasuredFreeRestore {
  readonly messageId: string;
}

function resolvePendingMeasuredFreeRestore(
  restored: SavedChatTabScrollState,
): PendingMeasuredFreeRestore | null {
  if (restored.mode !== "free-scrolling" || restored.anchorMessageId === null) {
    return null;
  }
  return { messageId: restored.anchorMessageId };
}

function announcementTextFor(
  taskTitle: string,
  kind: ChatAnnouncementKind,
): string {
  switch (kind) {
    case "turn-completed":
      return `${taskTitle} finished responding.`;
    case "background-update":
      return `${taskTitle} received a background update.`;
    default:
      return `${taskTitle} received a background completion.`;
  }
}

interface ChatAnnouncementScope {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string | null;
}

interface ChatLiveAnnouncementsProps extends ChatAnnouncementScope {
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly baselineEpoch: number;
  readonly hydrationSequence: number;
  readonly coldRewrittenMessageIds: ReadonlySet<string>;
  readonly visible: boolean;
  readonly taskTitle: string;
  readonly completion: ChatAnnouncement | null;
}

interface ManualFallbackAnnouncementObservation {
  readonly sequence: number;
  readonly announcement: FallbackAnnouncement | null;
}

/**
 * The shared identity pair, plus the one question only a CONSUMING surface has
 * any use for.
 *
 * One bundle rather than a fifth positional argument, and not merely to satisfy
 * the parameter count: these three are read together on every call, and a
 * resolver arriving separately from the question "is this resolver ready" is
 * exactly the pairing that let the defect below exist in the first place.
 */
interface ManualAnnouncementResolvers extends FallbackIdentityResolvers {
  /**
   * Whether the destination's model catalogue has settled.
   *
   * This observation CONSUMES its event - returning a sequence advances
   * `lastManualSequence`, and the action is never looked at again - so unlike
   * every rendered surface it cannot correct a name afterwards. The subjects
   * are read off live store state inside an effect event, but the resolver
   * beside them is built from the LAST render's subscription list: a manual
   * switch that introduces a harness this chat had not named before is seen by
   * the store callback one render BEFORE that harness's catalogue is even
   * requested. Consuming there spoke the raw slug permanently.
   */
  readonly modelCatalogueSettledFor: (harnessId: string) => boolean;
}

/**
 * How long the manual-switch sentence waits for a real model label before going
 * out with whatever has resolved.
 *
 * It exists because neither "failed" nor "frozen" covers every stall: a host
 * row that keeps advertising an endpoint while every request fails leaves the
 * poll retrying forever, and a wedged probe never clears `availabilityPending`
 * at all. Both are an unbounded wait for a label, and this is the only bound
 * that does not depend on guessing which query field means "terminal".
 *
 * Note what it is NOT a bound on: reaching the user. Delivery is gated on
 * `canSpeak`, which has no clock at all - a hold kept because the surface
 * cannot announce is not even holding a timer, so a tab left hidden for an
 * hour announces when it comes back. That is intended. The event is known to
 * be news by then (it was established as such on first sight), and the
 * alternative is dropping a switch the user asked for.
 *
 * The figure is a TRADE, not a proof, and it is worth being exact about which.
 *
 * What is measurable from here is the GUI's own share, and only for the lane
 * this wait actually sits in. `agent.gui.listHarnesses` has several
 * condition-poll lanes and they are nothing like each other:
 * `harnesses.all-available` is 15 minutes flat, `harnesses.unavailable` climbs
 * to 5. What bounds THIS wait is `harnesses.pending` (800ms to a 5s ceiling)
 * and its two error spreads - and it is that lane precisely because the hold
 * is waiting on a probe, which is the condition putting the row there. So
 * noticing a settle costs at most one 5s tick, and the catalogue fetch after
 * it is a single un-polled round trip (`listModels` is `poll: null`). 10s is
 * two of those ticks: one for the notice, the second left for the fetch.
 *
 * What is NOT measurable from here is how long the host takes to probe a
 * provider in the first place - that is a CLI or SDK call on the far side, and
 * nothing in this client bounds it. So this cannot be a figure that only a
 * broken read reaches; a genuinely slow probe will reach it too, and then the
 * sentence goes out with the slug. That is the trade the deadline makes, and it
 * is made in the direction the rest of this hold already argues for: a clumsy
 * announcement beats silence about a switch that happened.
 */
const MANUAL_LABEL_HOLD_MS = 10_000;

interface ManualHoldRecord {
  readonly sequence: number;
  readonly startedAt: number;
}

/**
 * Clears the pending hold wake and schedules the next one, returning its id.
 *
 * Extracted from the observation so the deadline's arithmetic is readable on
 * its own, and because a wait that is going to time out is the one case where
 * nothing else re-renders: this is the only thing that brings the observer
 * back.
 */
function rescheduleManualHoldWake(input: {
  readonly held: ManualHoldRecord | null;
  readonly deliverable: boolean;
  readonly now: number;
  readonly ready: boolean;
  readonly currentTimerId: number | null;
  readonly wake: () => void;
}): number | null {
  if (input.currentTimerId !== null) {
    window.clearTimeout(input.currentTimerId);
  }
  const held = input.held;
  if (held === null) return null;
  if (input.deliverable) {
    // The wait ended on its own terms and the event was kept only because the
    // observation would have absorbed it. Whether that is worth another wake
    // is a question about READINESS, not about the clock - which is exactly
    // why the observer reports this rather than letting the arithmetic below
    // guess: a settle arriving early is ripe with 9 seconds still unspent.
    //
    // Not ready, stay quiet. Re-arming would spin at 0ms until readiness
    // moved, and nothing is lost by waiting: readiness moving re-observes
    // through the store subscription or the effect's dependencies.
    //
    // Ready yet absorbed, wake once more, because the `observe` in that same
    // pass is what clears the `wasReady` which caused it. The next observation
    // will speak, and no other trigger is guaranteed to arrive. It converges
    // rather than loops - every `observe` moves the observer's own state
    // towards not absorbing.
    return input.ready ? window.setTimeout(input.wake, 0) : null;
  }
  // Still genuinely waiting, so bring the observer back when the deadline
  // lands. Measured from the ORIGINAL start, so repeated observations during a
  // hold cannot push it away.
  //
  // Necessarily positive: the observer only leaves a hold undeliverable while
  // it reads the elapsed as within the window, off this same `now` and
  // `startedAt`. That is the whole reason the clock is read once per
  // observation and handed to both halves.
  const remainingMs = MANUAL_LABEL_HOLD_MS - (input.now - held.startedAt);
  return window.setTimeout(input.wake, remainingMs);
}

/**
 * Everything the hold needs that is not the event itself, passed in rather than
 * kept in a module singleton so each surface holds its own and tests can drive
 * it. Two fields in, two out.
 *
 * In: {@link now}, one clock reading for the whole observation, and
 * {@link canSpeak}, what the `observe` after this one will do with an
 * announcement.
 *
 * Out, both written by the observer: {@link held}, set when a hold begins and
 * cleared when the sentence is finally consumed, and {@link deliverable}, which
 * the wake scheduler reads.
 */
interface ManualHoldClock {
  /** `Date.now()` for this observation. */
  readonly now: number;
  /**
   * Whether an announcement made in THIS observation would actually reach the
   * user, i.e. whether the observer would push it rather than absorb it.
   *
   * Read at both ends of the hold, and it means something different at each,
   * because absorption is both the delivery gate and the history filter. On
   * first sight false means "this is history" - consume it and drop it, which
   * is what every unheld slot does. Once deferred, false means "speaking now
   * would be speaking into the void" - keep waiting, because the event was
   * already established as news.
   */
  readonly canSpeak: boolean;
  held: ManualHoldRecord | null;
  /**
   * Written by the observer: the held event's wait is over - the catalogue
   * answered or the deadline passed - and only {@link canSpeak} is keeping it.
   *
   * An output rather than something the scheduler derives, because the two
   * would disagree. "Ripe" is not "the deadline elapsed": the ordinary case is
   * an answer arriving with most of the window unspent, and a scheduler
   * reading the clock would arm for the full remainder and leave the event
   * waiting on a re-observation nothing is obliged to produce.
   */
  deliverable: boolean;
}

interface ManualObservation {
  readonly manual: ConfirmedManualFallbackAction | null;
  readonly scope: ChatAnnouncementScope;
  readonly lastSequence: number;
  readonly resolvers: ManualAnnouncementResolvers;
  readonly hold: ManualHoldClock;
  /** The chat's kind, which the sentence names it by ("this bot"). */
  readonly chatKind: ChatTitleKind;
}

function observeManualFallbackAction({
  manual,
  scope,
  lastSequence,
  resolvers,
  hold,
  chatKind,
}: ManualObservation): ManualFallbackAnnouncementObservation {
  const { modelCatalogueSettledFor } = resolvers;
  // Every exit that is not a hold clears the hold. A held record outliving the
  // event it names is not merely stale: the deadline below is woken by a timer
  // armed from this field, so a record with nothing left to announce would
  // re-arm that timer on every expiry and spin.
  if (
    manual === null ||
    manual.hostId !== scope.hostId ||
    manual.epicId !== scope.epicId ||
    manual.chatId !== scope.chatId
  ) {
    hold.held = null;
    return { sequence: lastSequence, announcement: null };
  }
  const newManual = manual.sequence > lastSequence;
  const sequence = Math.max(lastSequence, manual.sequence);
  // A hold deliberately returns the OLD sequence, so `newManual` stays true for
  // as long as one is in force - reaching here means this event is consumed or
  // was never announceable, and either way nothing is waiting on it.
  if (!newManual || manual.rung !== "switch" || manual.target === null) {
    hold.held = null;
    return { sequence, announcement: null };
  }
  // Bound once, because `manual` is a destructured PARAMETER: the guard above
  // narrows it here, but that narrowing does not follow the field into the
  // closure below, where TypeScript assumes a parameter may have been
  // reassigned. A local const carries it, and reads better at the three sites
  // that need the harness id anyway.
  const target = manual.target;
  // Announcing this switch and giving up the right to announce it again, in
  // one step. Every exit that speaks goes through here, and there are three of
  // them - two that decline to hold and one that stops holding - so the pairing
  // of "clear the hold" with "return the NEW sequence" is written once. Split
  // apart, a consume that advanced the sequence while leaving the record set
  // would re-arm the deadline for an event nothing is waiting on.
  const consume = (): ManualFallbackAnnouncementObservation => {
    hold.held = null;
    return {
      sequence,
      announcement: {
        key: JSON.stringify([
          "manual",
          manual.hostId,
          manual.epicId,
          manual.chatId,
          manual.userMessageId,
          manual.turnId,
          manual.sequence,
        ]),
        text: `Switched this ${chatNoun(chatKind)} to ${fallbackDestinationSentence(
          fallbackDestinationOfTuple(target, resolvers),
          true,
        )}.`,
      },
    };
  };
  const held = hold.held;
  const deferred = held !== null && held.sequence === manual.sequence;

  if (!deferred) {
    // FIRST sight of this event, and the one decision only takeable here: is
    // it news at all?
    //
    // An observation that would absorb IS this system's history filter. Every
    // other outcome slot hands its event straight to `observe`, which records
    // the key and pushes nothing, and that is what keeps a warm store quiet:
    // `confirmedManualFallbackAction` is never cleared, and a remount resets
    // the sequence high-water mark to 0, so an hour-old switch reads as new
    // again and is silenced only by being handed over while absorbing.
    //
    // Deferring instead would carry it PAST that window - the hold survives
    // every absorbing observation and the deadline then keeps waking until one
    // would speak, which is precisely the frame the filter is no longer up.
    // The old switch is then told as live news. So absorbing here means
    // consume-and-drop, exactly as the pre-hold code did.
    if (!hold.canSpeak) return consume();
    // Hold the event rather than consume it, and return the OLD sequence so
    // the next observation sees it as new again. The layout effect below lists
    // the catalogues among its dependencies, so the render that subscribes
    // this harness - and then the frame its catalogue lands on - each
    // re-observe, and the switch is announced once, by its real name.
    //
    // Bounded by `settled`, never by `loaded`: a catalogue read that cannot
    // run reports settled and the sentence goes out with the slug. Waiting for
    // a label that is not coming would trade a clumsy announcement for silence
    // about a switch that actually happened, which is the worse of the two for
    // someone driving this by ear.
    if (!modelCatalogueSettledFor(target.harnessId)) {
      hold.held = { sequence: manual.sequence, startedAt: hold.now };
      return { sequence: lastSequence, announcement: null };
    }
    return consume();
  }

  // Deferred, so this event was news AND deliverable when it was taken. From
  // here it may only be consumed into an observation that will actually speak.
  // Consuming into an absorbing one records the key and pushes nothing, and
  // the sequence has already moved - the switch is then lost outright, which
  // is the failure the hold exists to prevent, reached from the third side.
  //
  // This governs BOTH exits. The deadline is the rarer one; the catalogue
  // simply settling is the common one, and it was the gap: a hold taken while
  // ready, whose `listModels` answer lands during a reconnect, used to consume
  // straight into an absorbing observe.
  //
  // So the wait's own terms are settled FIRST, and delivery second. Deciding
  // them in that order is what lets the scheduler below be told that a held
  // event is ripe, rather than re-deriving it from the clock and getting a
  // different answer.
  //
  // The clock is the second bound, and it is here because `settled` can only
  // speak for the reads it can SEE. A poll that keeps failing against a host
  // still advertising an endpoint, or a probe wedged with `availabilityPending`
  // set, are both "an answer is still coming" forever. The wait therefore ends
  // either when the answer arrives or when this deadline does.
  const elapsedMs = hold.now - held.startedAt;
  // A backwards system-clock jump reads as a negative elapsed. Treat that as
  // expired rather than as "keep waiting": this deadline exists to bound
  // silence, so on a nonsense reading the safe direction is to SPEAK.
  const stillWaiting = elapsedMs >= 0 && elapsedMs < MANUAL_LABEL_HOLD_MS;
  if (!modelCatalogueSettledFor(target.harnessId) && stillWaiting) {
    return { sequence: lastSequence, announcement: null };
  }
  if (!hold.canSpeak) {
    // Ripe, and held back only by this observation being an absorbing one.
    // Nothing about the wait will change again, so no further catalogue answer
    // or deadline is coming to bring the observer back - the scheduler has to,
    // and it cannot see this from the clock: the common case gets here with
    // most of the deadline still unspent.
    hold.deliverable = true;
    return { sequence: lastSequence, announcement: null };
  }
  return consume();
}

interface UnattendedFallbackAnnouncementObservation {
  readonly sequence: number;
  readonly announcement: FallbackAnnouncement | null;
}

/**
 * A fallback answer that reached no surface, as an announcement (MF11).
 *
 * Same shape as {@link observeManualFallbackAction} and the same two guards,
 * for the same reasons: a warm store outlives the surfaces that write to it, so
 * the scope triple is re-checked here rather than trusted, and a high-water
 * mark keeps a replayed frame carrying an older record silent.
 *
 * No copy of its own. The publisher records the sentence its own surface would
 * have shown (`describeFallbackOutcome`), because a second wording for one set
 * of outcomes is how the transcript and the toast come to disagree about what
 * happened.
 */
function observeUnattendedFallbackOutcome(
  outcome: UnattendedFallbackOutcome | null,
  scope: ChatAnnouncementScope,
  lastSequence: number,
): UnattendedFallbackAnnouncementObservation {
  if (
    outcome === null ||
    outcome.hostId !== scope.hostId ||
    outcome.epicId !== scope.epicId ||
    outcome.chatId !== scope.chatId
  ) {
    return { sequence: lastSequence, announcement: null };
  }
  if (outcome.sequence <= lastSequence) {
    return { sequence: lastSequence, announcement: null };
  }
  return {
    sequence: outcome.sequence,
    announcement: {
      key: JSON.stringify([
        "unattended",
        outcome.hostId,
        outcome.epicId,
        outcome.chatId,
        outcome.sequence,
      ]),
      text: outcome.text,
    },
  };
}

/**
 * `fallbackNoticeAnnouncements(messages)`, held at its PREVIOUS reference for
 * as long as the notices it produces have not changed.
 *
 * `messages` is rebuilt wholesale on every store update - which is every
 * streamed token; `useStableChatTimelineRows` in `chat-timeline.tsx` exists for
 * that same fact and says so. So a plain `useMemo` on `messages` handed out a
 * fresh array per token even for a transcript whose notices had not moved, and
 * the observation effect below lists this among its dependencies: an otherwise
 * idle chat re-ran `observer.observe` and the whole announcement pipeline once
 * per token, over the whole transcript, to recompute exactly what it had the
 * token before.
 *
 * Reuse is taken only on a field-for-field match of everything the observer
 * reads, so a reused reference always agrees with the transcript on screen.
 *
 * **The carry is `useState`, not `useRef`, and that is not a style choice.**
 * A ref read and written during render is what the React Compiler's
 * `Cannot access refs during render` rejects, and the reason it rejects it is
 * exactly the case this cache lives in: React may discard a render, and a ref
 * written by a discarded render is NOT rolled back, so the next attempt starts
 * from a "previous" value that never reached the screen. `setState` during
 * render is the sanctioned form of the same carry - React re-runs this
 * component with the new state and commits nothing from the discarded pass.
 */
function useStableFallbackNotices(
  messages: ReadonlyArray<ChatMessageModel>,
): ReadonlyArray<FallbackNoticeAnnouncement> {
  const next = useMemo(() => fallbackNoticeAnnouncements(messages), [messages]);
  const [stable, setStable] =
    useState<ReadonlyArray<FallbackNoticeAnnouncement>>(next);
  if (stable !== next && !fallbackNoticeListsEqual(stable, next)) {
    setStable(next);
    // The re-render this schedules returns `stable`, which will BE `next` by
    // then. Returning it here keeps this pass self-consistent rather than
    // handing the observer one render of a list it is about to replace.
    return next;
  }
  return stable;
}

function fallbackNoticeListsEqual(
  left: ReadonlyArray<FallbackNoticeAnnouncement>,
  right: ReadonlyArray<FallbackNoticeAnnouncement>,
): boolean {
  return (
    left.length === right.length &&
    left.every((notice, index) => {
      // `noUncheckedIndexedAccess` is off, and the lengths already match, so
      // this index is a value rather than a value-or-undefined.
      const other = right[index];
      return (
        notice.key === other.key &&
        notice.messageId === other.messageId &&
        notice.text === other.text
      );
    })
  );
}

/**
 * The resident message-id set, on the same hot path and the same terms as
 * {@link useStableFallbackNotices} - with one extra thing at stake.
 *
 * The observer RETAINS this set and compares the next observation against it
 * (`priorResidentMessageIds`, which decides whether a hydrated notice is news
 * or history). What that comparison needs is the SET, not the object: a reused
 * reference carries exactly the same ids, and the only observation this skips
 * is one where the ids did not move - in which case the prior set and the
 * current set are the same set either way.
 *
 * Carried in state rather than a ref for the reason given on
 * {@link useStableFallbackNotices}.
 */
function useStableResidentMessageIds(
  messages: ReadonlyArray<ChatMessageModel>,
): ReadonlySet<string> {
  const next = useMemo(
    () => new Set(messages.map((message) => message.id)),
    [messages],
  );
  const [stable, setStable] = useState<ReadonlySet<string>>(next);
  if (stable !== next && !residentMessageIdsEqual(stable, next)) {
    setStable(next);
    return next;
  }
  return stable;
}

/**
 * Size plus membership IS set equality here, because both sides are sets of
 * transcript message ids and a `Set` already collapsed any duplicate.
 */
function residentMessageIdsEqual(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) return false;
  for (const id of right) {
    if (!left.has(id)) return false;
  }
  return true;
}

/**
 * Every harness the announcer may have to name, read off live store state.
 *
 * Module level rather than inline in the `useShallow` below, so the selector is
 * one stable function instead of a fresh closure per render - and so the
 * component itself is not carrying this list's branching.
 *
 * FIXED length, including the three-`null` arm: `useShallow` compares
 * element-wise, and a list whose LENGTH moves with the state it describes makes
 * "did my subjects change" depend on two things at once. Padding keeps each
 * slot meaning one subject for the life of the chat.
 */
function announcedHarnessIdsOf(
  state: ChatSessionState,
): ReadonlyArray<string | null> {
  const pending = state.pendingFallback;
  return [
    // The three a pending fallback can name, shared with the countdown card so
    // the card and the announcer cannot drift apart about where a chat is going.
    ...(pending === undefined
      ? [null, null, null]
      : pendingFallbackHarnessSubjects(pending)),
    state.pendingReturn?.preferredTuple.harnessId ?? null,
    state.pendingReturn?.fallbackTuple.harnessId ?? null,
    state.confirmedManualFallbackAction?.target?.harnessId ?? null,
  ];
}

/**
 * The render a deferred store event waits for, and the harnesses it waits on.
 *
 * `subjects` is state rather than read off the queued frames because the queue
 * is a ref, and the catalogue request is made at render: a frame that names a
 * harness the burst has already moved past (A → B → cleared, before React
 * renders) still has to be spoken by a resolver asked about B. Reading only the
 * latest state asked about nobody, so a catalogue warm in the cache was never
 * read and the slug was spoken.
 */
interface DeferredAnnouncementWake {
  readonly tick: number;
  readonly subjects: ReadonlyArray<string>;
}

const NO_DEFERRED_ANNOUNCEMENT_WAKE: DeferredAnnouncementWake = {
  tick: 0,
  subjects: [],
};

function ChatFallbackAnnouncementSource(
  props: ChatLiveAnnouncementsProps & {
    readonly hostId: string;
    readonly handle: ChatSessionStoreHandle;
    readonly enqueue: (texts: ReadonlyArray<string>) => void;
    readonly reset: () => void;
  },
) {
  const { handle, enqueue, reset } = props;
  const client = useHostClientForHostId(props.hostId);
  const chatKind = useChatTitleKind(props.chatId);
  const hasFallback = useStore(
    handle.store,
    (state) =>
      state.pendingFallback !== undefined ||
      state.pendingReturn !== undefined ||
      state.confirmedManualFallbackAction?.rung === "switch",
  );
  // Store events waiting for the render that points the resolvers at their
  // subjects, in arrival order; see `observeFromStore`. The wake is that
  // render, and it carries the queued frames' harnesses into the catalogue
  // request below until they are spoken.
  const deferredStates = useRef<ChatSessionState[]>([]);
  const [deferredWake, setDeferredWake] = useState<DeferredAnnouncementWake>(
    NO_DEFERRED_ANNOUNCEMENT_WAKE,
  );
  // A queued frame still has to be named after the live state has moved past
  // it, so the reads stay on while one is waiting.
  const announcing = hasFallback || deferredWake.subjects.length > 0;
  const labelFor = useFallbackProfileLabels(
    client,
    props.visible && announcing,
  );
  // The harnesses this announcer may have to name, subscribed rather than
  // assembled from props: its subjects are read inside an effect event off live
  // store state, so there is no tuple in hand at render. `useShallow` is what
  // keeps the array from being a new reference every frame.
  //
  // It resolves the same labels the cards do BY CONSTRUCTION - one resolver,
  // one catalogue - which is the rule this file already states for the sentence
  // itself: an announcement naming a destination differently from the row the
  // user is looking at would be a second voice describing one event.
  const announcedHarnessIds = useStore(
    handle.store,
    useShallow(announcedHarnessIdsOf),
  );
  // The live state's subjects plus every queued frame's. The hook keys its
  // requests on the distinct ids, so a harness named by both is one request,
  // and a warm catalogue answers at this render without a fetch.
  const catalogueSubjects = [...announcedHarnessIds, ...deferredWake.subjects];
  // `settledFor` beside the resolver, because this surface is the one that
  // cannot take back a name it has already spoken - see its use in
  // `observeState` below.
  const {
    labelFor: modelLabelFor,
    effortLabelFor,
    settledFor: modelCatalogueSettledFor,
  } = useFallbackModelCatalogues(
    client,
    catalogueSubjects,
    props.visible && announcing,
  );
  const observerRef = useRef<FallbackAnnouncementObserver | null>(null);
  const lastManualSequence = useRef(0);
  const lastUnattendedSequence = useRef(0);
  const manualHold = useRef<ManualHoldRecord | null>(null);
  const manualHoldTimer = useRef<number | null>(null);
  // Bumped by the hold's wake timer, and listed by the observing effect below.
  // A counter rather than a direct re-entry, because the wake is created INSIDE
  // `observeState` and a const cannot name itself from its own body - and going
  // back through the effect is the better shape anyway: the re-observation then
  // reads every dependency afresh instead of one captured store snapshot.
  const [manualHoldTick, setManualHoldTick] = useState(0);
  const notices = useStableFallbackNotices(props.messages);
  const residentMessageIds = useStableResidentMessageIds(props.messages);

  const observeState = useEffectEvent((state: ChatSessionState) => {
    const observer = observerRef.current;
    if (observer === null) return;
    const pending = state.pendingFallback;
    const names = { labelFor, modelLabelFor, effortLabelFor };
    const targetIdentity =
      pending === undefined
        ? null
        : fallbackResolvedIdentitySentence(
            { kind: "fallback", pending },
            names,
          );
    // The card's plan for this frame, never a second reading of it.
    const plan =
      pending === undefined
        ? null
        : fallbackAnnouncementPlan(pending, targetIdentity);
    const returning = state.pendingReturn;
    const preferredIdentity =
      returning === undefined
        ? null
        : fallbackResolvedIdentitySentence(
            { kind: "return", pending: returning },
            names,
          );
    // A store rebase can precede React's new transcript props. Do not pair
    // that epoch with the OLD rows, or its history would arrive as live news.
    // Transport `open` can also precede its authoritative snapshot. The
    // subscribed connection epoch detects this even after a warm remount
    // whose observer never saw the disconnect.
    //
    // Computed HERE, above the manual observation, because the hold's deadline
    // has to consult it. It reads only props and store state, never `manual`.
    const ready =
      props.visible &&
      state.connectionStatus === "open" &&
      state.snapshotLoaded &&
      state.transcriptBaselineEpoch === state.connectionEpoch &&
      props.baselineEpoch !== NO_TRANSCRIPT_BASELINE &&
      props.baselineEpoch === state.transcriptBaselineEpoch;
    const holdClock: ManualHoldClock = {
      now: Date.now(),
      // Whether the `observe` below this will push or absorb - the one fact
      // the hold needs at both of its ends, for two different reasons.
      //
      // Consuming the event into an absorbing observe records the key and
      // pushes nothing, while the sequence counter advances regardless. On the
      // way out that loses the switch outright, which is the failure this hold
      // exists to prevent reached from the other side. On the way IN it is the
      // intended behaviour, because absorption is also how every other slot
      // filters a warm store's history.
      //
      // `ready` alone is not enough, and this is the trap: absorption also
      // covers the FIRST ready observation after a not-ready one, because the
      // observer sets `wasReady` at the end of `observe`. So readiness
      // returning does not by itself mean the next sentence lands - it means
      // the one after it does. Ask the observer rather than inferring, and ask
      // with the inputs the following `observe` will get.
      canSpeak: !observer.willAbsorb({
        ready,
        baselineEpoch: props.baselineEpoch,
      }),
      held: manualHold.current,
      deliverable: false,
    };
    const manual = observeManualFallbackAction({
      manual: state.confirmedManualFallbackAction,
      scope: props,
      lastSequence: lastManualSequence.current,
      resolvers: { ...names, modelCatalogueSettledFor },
      hold: holdClock,
      chatKind,
    });
    lastManualSequence.current = manual.sequence;
    manualHold.current = holdClock.held;
    // The deadline needs its own wake. Every other re-observation here is
    // driven by something CHANGING - a store write, or a catalogue landing in
    // this effect's dependencies - and a wait that is going to time out is
    // precisely the case where nothing changes. Without this timer the bound
    // would only be honoured if some unrelated render happened to arrive after
    // it elapsed.
    manualHoldTimer.current = rescheduleManualHoldWake({
      held: manualHold.current,
      deliverable: holdClock.deliverable,
      now: holdClock.now,
      ready,
      currentTimerId: manualHoldTimer.current,
      wake: () => {
        manualHoldTimer.current = null;
        setManualHoldTick((tick) => tick + 1);
      },
    });
    const unattended = observeUnattendedFallbackOutcome(
      state.unattendedFallbackOutcome,
      props,
      lastUnattendedSequence.current,
    );
    lastUnattendedSequence.current = unattended.sequence;
    if (!ready) reset();
    const next = observer.observe({
      ready,
      baselineEpoch: props.baselineEpoch,
      hydrationSequence: props.hydrationSequence,
      coldRewrittenMessageIds: props.coldRewrittenMessageIds,
      residentMessageIds,
      traversal: fallbackTraversalAnnouncement({
        pending,
        plan,
        failedIdentity:
          pending === undefined
            ? ""
            : fallbackDestinationSentence(
                fallbackDestinationOfTuple(pending.failedTuple, names),
                true,
              ),
        targetIdentity,
        now: Date.now(),
        chatKind,
      }),
      returnOffer:
        preferredIdentity === null
          ? null
          : fallbackReturnAnnouncement(returning, preferredIdentity),
      liveOutcome: fallbackOutcomeAnnouncement(state.lastFallbackOutcome),
      notices,
      manualOutcome: manual.announcement,
      unattendedOutcome: unattended.announcement,
    });
    enqueue(next.map((entry) => entry.text));
  });

  // The label resolvers are built at render, for the harnesses the RENDERED
  // state names, and the store subscription below runs before React renders
  // the state it reports. A countdown whose first frame already names its
  // destination was therefore observed against resolvers asked about no
  // harness, spoke the raw slug ("sonnet · low on Surya"), and the render a
  // moment later said it again by name: two plans in one live region on every
  // such fallback (seen live). An event naming a harness the resolvers were
  // not built for waits for that render instead, and so does everything
  // behind it, so the batching this subscription exists to keep is replayed
  // in order rather than lost. Its harnesses ride the wake into that render's
  // catalogue request, because the state that render reads may no longer
  // name them.
  const observeFromStore = useEffectEvent((state: ChatSessionState) => {
    const named = announcedHarnessIdsOf(state).flatMap((id) =>
      id === null ? [] : [id],
    );
    if (
      deferredStates.current.length === 0 &&
      named.every((id) => catalogueSubjects.includes(id))
    ) {
      observeState(state);
      return;
    }
    deferredStates.current.push(state);
    setDeferredWake((prior) => ({
      tick: prior.tick + 1,
      subjects: [...new Set([...prior.subjects, ...named])],
    }));
  });

  useLayoutEffect(() => {
    observerRef.current = createFallbackAnnouncementObserver();
    deferredStates.current = [];
    lastManualSequence.current = 0;
    lastUnattendedSequence.current = 0;
    manualHold.current = null;
    reset();
    observeState(handle.store.getState());
    // Observe the store itself: React may batch hold, choosing and switching
    // into one render, and the initiating popover can unmount before success.
    const unsubscribe = handle.store.subscribe((state, prior) => {
      if (
        state.pendingFallback !== prior.pendingFallback ||
        state.pendingReturn !== prior.pendingReturn ||
        state.lastFallbackOutcome !== prior.lastFallbackOutcome ||
        state.confirmedManualFallbackAction !==
          prior.confirmedManualFallbackAction ||
        state.unattendedFallbackOutcome !== prior.unattendedFallbackOutcome ||
        state.connectionEpoch !== prior.connectionEpoch ||
        state.connectionStatus !== prior.connectionStatus ||
        state.snapshotLoaded !== prior.snapshotLoaded ||
        state.transcriptBaselineEpoch !== prior.transcriptBaselineEpoch
      ) {
        observeFromStore(state);
      }
    });
    return () => {
      unsubscribe();
      deferredStates.current = [];
      // The hold timer calls back into `observeState`, which reads the store
      // and the observer this effect owns, so it must not outlive them.
      if (manualHoldTimer.current !== null) {
        window.clearTimeout(manualHoldTimer.current);
        manualHoldTimer.current = null;
      }
      manualHold.current = null;
    };
  }, [handle, reset]);

  useLayoutEffect(() => {
    const deferred = deferredStates.current;
    deferredStates.current = [];
    // Spoken with whatever this render's resolvers hold. A catalogue this
    // render is the first to ask about is not waited for: a countdown
    // announcement is time-critical and a live region is not held for a
    // network read, so a cold catalogue names the slug - as the first frame
    // of a live traversal does before its catalogue lands. What a live frame
    // gets and a drained one does not is the correction when the label
    // arrives, because the state that would re-announce it has moved on.
    for (const state of deferred) observeState(state);
    observeState(handle.store.getState());
    // Every queued frame is spoken, so their harnesses stop being asked
    // about. Off the layout pass, and only for the wake that was drained: a
    // frame deferred in between keeps its own.
    if (deferredWake.subjects.length > 0) {
      const drained = deferredWake.tick;
      queueMicrotask(() => {
        setDeferredWake((current) =>
          current.tick === drained && current.subjects.length > 0
            ? { tick: current.tick, subjects: [] }
            : current,
        );
      });
    }
  }, [
    handle,
    notices,
    residentMessageIds,
    props.baselineEpoch,
    props.hydrationSequence,
    props.coldRewrittenMessageIds,
    props.visible,
    labelFor,
    // Beside `labelFor`, and for the same reason: both resolvers start
    // unresolved and land asynchronously. Omitting this one meant a catalogue
    // that resolved after the first observation never reached the announcer,
    // so a cold session announced the raw model slug and never corrected it.
    // The resolver is referentially stable (see the `combine` in
    // `useFallbackModelCatalogues`), so this dependency does not re-run the
    // effect on every render.
    modelLabelFor,
    effortLabelFor,
    // The other half of the same subscription, and it is what actually
    // releases a HELD manual switch: `observeManualFallbackAction` declines to
    // consume one whose catalogue has not settled, and this dependency is the
    // thing that brings the observation back once it has.
    modelCatalogueSettledFor,
    // And the case where the catalogue never settles. The hold's deadline is
    // woken by a timer, and a timer cannot call back into `observeState` - it
    // is a `const` whose own body would have to name it. So the wake bumps
    // this counter instead and the re-observation arrives the ordinary way,
    // through this effect, with every other dependency freshly read.
    manualHoldTick,
    // The render a deferred store event was waiting for; see
    // `observeFromStore`.
    deferredWake,
  ]);
  return null;
}

function ChatLiveAnnouncements(props: ChatLiveAnnouncementsProps) {
  const handle = useExistingChatSessionHandle(
    props.epicId,
    props.chatId,
    props.hostId,
  );
  const { announcement, enqueue, reset } = useChatAnnouncementQueue();
  const lastCompletion = useRef<number | null>(null);
  const observeCompletion = useEffectEvent((rebase: boolean) => {
    if (rebase) {
      lastCompletion.current = props.completion?.sequence ?? null;
      reset();
      return;
    }
    const completion = props.completion;
    if (completion === null || completion.sequence === lastCompletion.current) {
      return;
    }
    lastCompletion.current = completion.sequence;
    if (props.visible) {
      enqueue([announcementTextFor(props.taskTitle, completion.kind)]);
    }
  });
  useLayoutEffect(() => {
    observeCompletion(true);
  }, [props.baselineEpoch, props.visible]);
  useLayoutEffect(() => {
    observeCompletion(false);
  }, [props.completion]);

  return (
    <>
      {handle !== null && props.hostId !== null ? (
        <ChatFallbackAnnouncementSource
          {...props}
          hostId={props.hostId}
          handle={handle}
          enqueue={enqueue}
          reset={reset}
        />
      ) : null}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {props.visible && announcement !== null ? (
          <span key={announcement.sequence}>{announcement.text}</span>
        ) : null}
      </div>
    </>
  );
}

function followsArtificialEdge(
  picture: { atEnd: boolean } | null,
  mode: string,
) {
  return picture?.atEnd === false && mode === "following-end";
}

const noReaderAnchor = () => null;
const subscribeToNoReaderAnchor = () => () => undefined;

// eslint-disable-next-line complexity
function ChatMessagesInner(props: ChatMessagesInnerProps) {
  const { noteReaderIntent, onEndRequestTaken } = props;
  const {
    getMessageActions,
    backgroundItems,
    baselineEpoch,
    coldRewrittenMessageIds,
    hydrationSequence,
    composerOverlayHeight,
    epicId,
    hostId,
    identity,
    instanceId,
    layoutHandleRef,
    messages,
    nextStepActions,
    onFindReadOrdinalChange,
    holdTranscriptOrdinal,
    onRowsDrawn,
    transcriptJumpPending,
    onVisibleOrdinalRangeChange,
    onTopMessageChange,
    conversationViewport,
    onReaderMoved,
    onScrollRequestSettled,
    scrollRequest,
    subagentDrillIn,
    systemOverlayActive,
    taskId,
    taskTitle,
    transcriptWindow,
    visible,
  } = props;

  // The chat's rows: hydrated bodies and placeholders in one sequence. On the
  // legacy line (`transcriptWindow === null`) this is the identity mapping over
  // `messages`. Computed before the mount-time restore initializers because
  // they resolve saved anchors against these rows, and the list's slice is
  // seated around what they resolve.
  // ONE decision, read by all three things that derive a part key: the rows
  // below, find's projection and `chatTimelineRowKeyForBlock`. A reader that
  // split differently from the list would name rows the list never built.
  const splitLongTurns = true;

  // A bot's conversation draws its projection: a dropped row leaves an empty
  // ordinal, so the window and its hydration do not move.
  const courierSkin = useCourierSkin();
  const judgingApprovalIds = useCourierJudgingApprovals();
  const exchangePeers = useCourierExchangePeers();
  // The tile laid them into `messages`: asked here for the rows not loaded.
  const workerChanges = use(WorkerSkillChangesContext);
  // An old chat's cut: its old part is drawn classic, whole until the person
  // writes again and folded after. The fold is closed whenever the chat opens.
  const oldHistory = useCourierOldHistory();
  const cutNow = useMemo(
    () => oldHistoryCut({ oldHistory, messages, window: transcriptWindow }),
    [messages, oldHistory, transcriptWindow],
  );
  // Held by value: a new message moves no cut, so what is built from it below
  // (the timeline's row renderer among them) holds still while a turn streams.
  const cutKind = cutNow?.kind ?? null;
  const cutBefore = cutNow?.kind === "fold" ? cutNow.before : null;
  const oldHistoryCutNow = useMemo((): OldHistoryCut | null => {
    if (cutKind === "whole") return { kind: "whole" };
    return cutBefore === null ? null : { kind: "fold", before: cutBefore };
  }, [cutBefore, cutKind]);
  // Registry-backed, keyed by tile instance id, so expanded
  // activity groups survive a remount of this SAME instance - retention-cap or
  // top-level eviction, or a hosted-eligibility flip; no longer an inner tab
  // switch (pane chat retention) - and are evicted
  // when the tab permanently closes (canvas store's tile-removal subscriber),
  // never on a mere remount. A reopen is a new instance, not a revival.
  //
  // No longer commits to durable on its own
  // unmount - see the matching comment on `a2aOpenStore` above.
  const activityGroupOpenStore = useMemo(
    () => getOrCreateActivityGroupOpenStore(identity),
    [identity],
  );
  const [oldHistoryOpen, setOldHistoryOpen] = useState(false);
  // The fold arrives when the old conversation folds while the chat is open:
  // the person wrote again. It eases in then and only then, and a reader on
  // the rows it took is set down on it. A chat opened folded is still.
  const oldHistoryState = oldHistory?.state ?? null;
  const [seenOldHistoryState, setSeenOldHistoryState] =
    useState(oldHistoryState);
  const [foldArrivals, setFoldArrivals] = useState(0);
  const [foldArrivalsEased, setFoldArrivalsEased] = useState(0);
  if (seenOldHistoryState !== oldHistoryState) {
    setSeenOldHistoryState(oldHistoryState);
    if (oldHistoryState === "folded") {
      // A fold already closed when the kind arrives needs placement but no animation.
      if (seenOldHistoryState !== "unfolded")
        setFoldArrivalsEased(foldArrivals + 1);
      setFoldArrivals(foldArrivals + 1);
    }
  }
  const foldEasingIn = foldArrivals !== foldArrivalsEased;
  useEffect(() => {
    if (!foldEasingIn) return;
    const eased = setTimeout(() => {
      setFoldArrivalsEased(foldArrivals);
    }, OLD_HISTORY_FOLD_EASE_MS);
    return () => clearTimeout(eased);
  }, [foldArrivals, foldEasingIn]);
  // Whether a closed fold holds this row, so it is not on screen.
  const hiddenByFold = useCallback(
    (message: ChatMessageModel): boolean =>
      oldHistoryCutNow?.kind === "fold" &&
      !oldHistoryOpen &&
      isOldHistoryRow(oldHistoryCutNow, message),
    [oldHistoryCutNow, oldHistoryOpen],
  );
  const {
    projectForBotView,
    viewMessages,
    rowsInView,
    requestAnswers,
    outsideEvents,
    renderedMessages,
    movedSandboxes,
    omittedRowMemory,
    projectBotRows,
  } = useChatDrawing({
    messages,
    transcriptWindow,
    courierSkin,
    exchangePeers,
    oldHistoryCutNow,
    judgingApprovalIds,
    workerChanges,
  });
  const lineEnds = useMemo(
    () =>
      transcriptWindow === null || movedSandboxes.size === 0
        ? NO_SANDBOX_LINE_ENDS
        : sandboxLineEnds(
            movedSandboxes,
            courierRowPlaces(transcriptWindow).ordinalOf,
          ),
    [movedSandboxes, transcriptWindow],
  );
  // A jump under way as this view opens: the list mounts where it lands, and
  // not at the place it leaves, whose rows need not be loaded.
  const [jumpAtMount] = useState(() =>
    mountPlaceOfJump(
      jumpToOpenAt(scrollRequest),
      renderedMessages,
      movedSandboxes,
      splitLongTurns,
    ),
  );
  const [savedPlace] = useState(
    () =>
      jumpAtMount ??
      pendingHydrationRestore(identity) ??
      peekSavedChatTabState(identity),
  );
  const [savedForView, setSavedForView] = useState(
    () =>
      savedPlace &&
      (placeInDrawnPart(savedPlace, renderedMessages) ?? savedPlace),
  );
  const joinedRowIds = useMemo((): ReadonlySet<string> => {
    if (!projectBotRows || renderedMessages.length === viewMessages.length) {
      return EMPTY_DEPENDENT_OMITTED_ROW_IDS;
    }
    const drawnIds = new Set(renderedMessages.map((message) => message.id));
    const omitted = new Set<string>();
    for (const message of viewMessages) {
      if (!drawnIds.has(message.id)) omitted.add(message.id);
    }
    return omitted.size === 0 ? EMPTY_DEPENDENT_OMITTED_ROW_IDS : omitted;
  }, [projectBotRows, renderedMessages, viewMessages]);
  // Where the list's rows ended before the index was voided.
  const [drawnEnd, setDrawnEnd] = useState<number | null>(null);
  const { tailStart, fetchStart } = useBotTailStart(
    projectBotRows ? transcriptWindow : null,
    renderedMessages.length > 0,
    drawnEnd,
  );
  const rowView = useMemo(
    () =>
      projectBotRows
        ? courierRowView({
            messages,
            drawn: renderedMessages,
            cut: oldHistoryCutNow,
            transcript: transcriptWindow,
            tailStart,
            fetchStart,
            saved: savedForView,
            exchangePeers,
            workerChanges,
            omittedRowMemory,
          })
        : null,
    [
      exchangePeers,
      fetchStart,
      projectBotRows,
      messages,
      oldHistoryCutNow,
      omittedRowMemory,
      renderedMessages,
      savedForView,
      tailStart,
      transcriptWindow,
      workerChanges,
    ],
  );
  const followOmittedOrdinals = useMemo(
    () =>
      currentFollowOmittedOrdinals(transcriptWindow, rowView?.withheldRowIds),
    [rowView, transcriptWindow],
  );
  // Every row of the chat this view draws. The list is given a slice of these
  // (`listRows` below); anything that reasons about the whole chat reads this.
  const unfoldedChatRows = useMemo(
    () =>
      transcriptRowsForView(
        transcriptListRows({
          window: transcriptWindow,
          rendered: renderedMessages,
          projected: messages,
          splitLongTurns,
          oldHistory:
            oldHistoryCutNow?.kind === "fold"
              ? { cut: oldHistoryCutNow, open: oldHistoryOpen }
              : null,
        }),
        rowView,
      ),
    [
      messages,
      oldHistoryCutNow,
      oldHistoryOpen,
      renderedMessages,
      rowView,
      splitLongTurns,
      transcriptWindow,
    ],
  );
  const chatTimelineRef = useRef<LegendListRef | null>(null);
  const activeTranscriptQuestion = useMobileTranscriptQuestionEditing(
    instanceId,
    taskId,
  );
  const endInset =
    activeTranscriptQuestion !== null ? 0 : composerOverlayHeight;
  const committedEndInsetRef = useRef(endInset);
  useLayoutEffect(() => {
    committedEndInsetRef.current = endInset;
  }, [endInset]);
  const worker = useChatTitleKind(taskId) === "agent";
  const { historyState } = props;
  // Only the tile waiting for its own session can hand this list over to
  // a conversation. A standalone transcript already chose its view.
  const session = use(ChatSessionHandleContext);
  const awaitingConversation =
    session?.chatId === taskId &&
    !courierSkin &&
    props.prefersConversation &&
    (historyState === "pending" ||
      historyState === "new" ||
      historyState === "folded");
  const activityView = outsideActivityView(
    worker || awaitingConversation,
    projectBotRows,
  );
  const {
    rows: incomingRows,
    closedOver: closedOutsideRows,
    targets: activityTargets,
    pieces: activityPieces,
    lines: activityLines,
  } = useFoldedOutsideRows({
    view: activityView,
    rows: unfoldedChatRows,
    turnEvents: outsideEvents,
    activityReplies: transcriptWindow?.activityReplies,
    skeleton: transcriptWindow?.skeleton,
    carried: transcriptWindow?.carriedSkeleton,
    awaitingIndex:
      transcriptWindow !== null &&
      transcriptWindow.rowCount > 0 &&
      !transcriptWindow.skeletonComplete,
    openStore: activityGroupOpenStore,
  });
  const followActivity = useMemo(
    () => ({
      targets: activityTargets,
      lines: activityLines,
      pieces: activityPieces,
    }),
    [activityTargets, activityLines, activityPieces],
  );
  usePublishActivityLines(instanceId, activityLines, activityTargets);
  const foldsActivity = activityView !== undefined;
  const dependentOmittedRowIds = joinedRowIds;
  const screenOwner =
    transcriptWindow?.screenScope ?? onVisibleOrdinalRangeChange;
  useLayoutEffect(() => {
    if (visible) return showDrawnScreen(screenOwner, identity.tileInstanceId);
  }, [visible, screenOwner, identity.tileInstanceId]);
  const [movedReader, setMovedReader] = useState<{
    token: object;
    key: string;
  } | null>(null);
  const movingInPicture = useRef(false);
  const picture = useMemo(() => {
    // An ordinary picture would append the first folded arrivals as bubbles.
    if (activityLines.size && !screenFor(screenOwner, identity)?.hasActivity)
      return null;
    return heldPresentation({
      owner: screenOwner,
      movedReader,
      identity,
      window: transcriptWindow,
      rows: incomingRows,
      rendered: renderedMessages,
      height: window.innerHeight,
    });
  }, [
    activityLines.size,
    screenOwner,
    identity,
    transcriptWindow,
    incomingRows,
    renderedMessages,
    movedReader,
  ]);
  // A manifest repair retains only affected models. Continue reporting
  // ordinary scroll demand and keep pending sends live on the same list.
  const projectedRows = picture?.published ? picture.rows : incomingRows;
  const savedPresentation = picture?.published ? null : picture;
  const openedActivity = useRetainActivity(
    activityGroupOpenStore,
    activityLines,
    activityTargets,
    savedPresentation?.rows ?? null,
  );
  const heldScreen = useMemo(
    () =>
      savedPresentation?.hasActivity
        ? {
            ...savedPresentation,
            rows: readHeldActivity(savedPresentation.rows, openedActivity),
          }
        : savedPresentation,
    [savedPresentation, openedActivity],
  );
  const chatRows = heldScreen?.rows ?? projectedRows;
  const heldScreenRef = useRef(heldScreen);
  useInsertionEffect(() => {
    heldScreenRef.current = heldScreen;
    if (!heldScreen) movingInPicture.current = false;
  }, [heldScreen]);
  if (
    projectBotRows &&
    !heldScreen &&
    transcriptWindow?.invalidated === false
  ) {
    const last = chatRows.findLast((row) => row.ordinal !== null)?.ordinal;
    const end = last === undefined || last === null ? null : last + 1;
    if (drawnEnd !== end) setDrawnEnd(end);
  }

  const firstRowMount = useRef<((row: HTMLElement) => void) | null>(null);
  const foldRow = useRef<HTMLDivElement | null>(null);
  // Which rows the list draws classic, and the fold's toggle.
  const timelineOldHistory = useMemo((): ChatTimelineOldHistory | null => {
    const cut = oldHistoryCutNow;
    if (cut === null) return null;
    return {
      whole: cut.kind === "whole",
      isOldRow: (row) => {
        if (row.kind === "fold") return false;
        if (cut.kind === "whole") return true;
        if (row.kind === "hydrated") return isOldHistoryRow(cut, row.model);
        return row.entry !== null && row.entry.createdAt < cut.before;
      },
      foldRef: (row) => {
        foldRow.current = row;
        if (row) firstRowMount.current?.(row);
      },
      onToggleFold: () => {
        setOldHistoryOpen((open) => !open);
      },
      foldEasingIn,
    };
  }, [foldEasingIn, oldHistoryCutNow]);

  const isMobileViewport = useIsMobileViewport();
  const [phoneRestore] = useState(
    isMobileViewport && holdTranscriptOrdinal !== undefined,
  );

  // A visible source is enough to place the reader. When it is missing
  // the partial index can name a neighbour, but cannot prove deletion.
  const waitingForActivity =
    savedForView?.activityAnchor !== undefined &&
    (heldScreen !== null ||
      (transcriptWindow !== null &&
        (!transcriptWindow.skeletonComplete ||
          isTranscriptWindowRecovering(transcriptWindow))));

  // Restore the persisted reading position once, on mount (tries
  // the tab-key entry first, then the durable chat-key entry - RESTORE-FIRST).
  // When late facts change the view the live reader anchor takes over.
  // The saved position belongs only to the view that opened the pane.
  //
  // `raw` is the saved state WITHOUT `restoreChatTabState`'s messages-dependent
  // clamp: hydration retry needs the original anchor id to replay a measured
  // location once the transcript has hydrated enough to contain it.
  //
  // A steer that split the turn the anchor sits in renames its rows rather
  // than delaying them (`savedAnchorTurnWasSplit`). The restore then answers
  // against the slices: the part cutting at the saved segment where a drawn
  // slice names it, the first slice while a slice is still cold, the latest
  // once every slice is drawn and none does. In the settled cases the restored
  // state becomes the saved state for this mount, so the catch-up below is not
  // left holding the list at offset 0 for a row that cannot arrive. A place
  // whose block another part of its turn draws is settled the same way
  // (`placeInDrawnPart`).
  const openConversationAtEnd =
    conversationViewport !== undefined && scrollRequest?.kind === "end";
  const [mountRestore] = useState<{
    readonly restored: SavedChatTabScrollState;
    readonly raw: SavedChatTabScrollState | null;
    readonly settled: boolean;
    readonly savedMode: SavedChatTabScrollState["mode"] | null;
  }>(() => {
    const rowKeys = chatRows.map((row) => row.key);
    if (openConversationAtEnd) {
      return {
        restored: {
          mode: "following-end",
          anchorMessageId: null,
          anchorIndex: null,
          offset: 0,
        },
        raw: null,
        settled: true,
        savedMode: "following-end",
      };
    }
    const raw =
      placeInActivityLine(savedForView, activityTargets, rowKeys) ??
      savedForView;
    if (jumpAtMount !== null) {
      return {
        restored: jumpAtMount,
        raw,
        settled: false,
        savedMode: jumpAtMount.mode,
      };
    }
    if (raw !== null && hasDrawnReplacement(savedPlace, raw, rowKeys)) {
      return { restored: raw, raw, settled: true, savedMode: raw.mode };
    }
    const restored = restoreChatTabStateForMount(identity, rowKeys);
    if (waitingForActivity) {
      return {
        restored:
          restoreNeighboringChatAnchor(raw, restored, rowKeys) ?? restored,
        raw,
        settled: false,
        savedMode: "free-scrolling",
      };
    }
    if (phoneRestore && canParkSavedRow(raw, restored, chatRows, rowKeys)) {
      return {
        restored: {
          mode: restored.mode,
          anchorMessageId: null,
          anchorIndex: null,
          offset: 0,
        },
        raw,
        settled: false,
        savedMode: restored.mode,
      };
    }
    const neighbor = selectCompletedWindowRestoreNeighbor(
      raw,
      () => restored,
      rowKeys,
      transcriptWindow,
    );
    if (neighbor !== null) {
      return {
        restored: neighbor,
        raw: neighbor,
        settled: false,
        savedMode: neighbor.mode,
      };
    }
    if (raw === null || !savedAnchorTurnWasSplit(raw, rowKeys)) {
      return {
        restored,
        raw,
        settled: false,
        savedMode: raw?.mode ?? null,
      };
    }
    const split = restoreSplitTurnAnchorForMount(raw, restored, chatRows);
    return {
      restored: split.state,
      raw: split.settled ? split.state : raw,
      settled: split.settled,
      savedMode: raw.mode,
    };
  });
  const restoredTabState = mountRestore.restored;
  const rawSavedTabState = mountRestore.raw;
  const restoreSourceSnapshotRef = useRef(rawSavedTabState);
  // A saved place in the old conversation the closed fold holds: the mount
  // opens at the chat's head, on the fold, instead of parking at the tail
  // until the restore below sets the reader down there.
  const [opensOnFold] = useState(() =>
    foldHoldsSavedPlaceAt(
      rawSavedTabState,
      chatRows.map((row) => row.key),
      oldHistoryCutNow?.kind === "fold"
        ? { cut: oldHistoryCutNow, messages, window: transcriptWindow }
        : null,
    ),
  );
  // Per mounted transcript, exactly like the row-stability caches: row ids are
  // chat-scoped, and a memory that outlived its tile would hold heights
  // measured at a width this one may not share.
  // `useState` with a lazy initializer, not a ref: render READS this to hand it
  // to the timeline, and a ref read during render is exactly what
  // `react-hooks/refs` forbids. Same shape as `restoredTabState` above - a
  // value computed once for the mount and never set again.
  const [rowHeightMemory] = useState<ChatTranscriptRowHeightMemory>(() =>
    createChatTranscriptRowHeightMemory(),
  );
  const rowSkeleton = transcriptWindow?.skeleton ?? EMPTY_ROW_SKELETON;
  const connectionNotes = useNewestConnectionNotes(messages, transcriptWindow);
  const failureEnd = useMemo(
    () =>
      courierSkin && holdsTranscriptEnd(messages, transcriptWindow)
        ? failureAtEnd(renderedMessages)
        : null,
    [courierSkin, messages, renderedMessages, transcriptWindow],
  );
  // The slice of the chat the list holds (`transcript-row-slice.ts`): bounded
  // by the browser's height cap, which a long chat's rows exceed. The mount
  // seats it around the restored row, or at the tail.
  const heightCapOverride = use(ElementHeightCapOverrideContext);
  // A cold Focused end can have tens of thousands of unnamed slots.
  // Let the existing sliding slice expose those as the reader moves,
  // without measuring every slot before the first bubble can paint.
  const [openingTail] = useState(
    () =>
      !!transcriptWindow?.focused &&
      !transcriptWindow.skeletonComplete &&
      restoredTabState.mode !== "free-scrolling" &&
      !opensOnFold,
  );
  // Folding the unknown prefix locks the list's anchor for a frame.
  // Measure the rows just above the viewport before that lock, or the
  // anchor and end follow can both apply the same height change.
  const limitOpeningDraw =
    openingTail && (transcriptWindow?.openingSuffixFrom ?? 0) === 0;
  const [rowSlice, setRowSlice] = useState<TranscriptRowSlice>(() => {
    const cap = heightCapOverride ?? elementHeightCap();
    const budget = transcriptRowSliceBudget(
      openingTail ? Math.min(cap, 128 * 1024) : cap,
    );
    if (budget === null) return WHOLE_TRANSCRIPT_SLICE;
    const heightOf = (index: number): number =>
      estimatedTranscriptRowHeight(
        projectedRows[index],
        rowSkeleton,
        rowHeightMemory,
      );
    if (opensOnFold) {
      return seatTranscriptRowSliceAround(projectedRows, 0, heightOf, budget);
    }
    const anchorIndex =
      restoredTabState.mode === "free-scrolling" &&
      restoredTabState.anchorMessageId !== null
        ? projectedRows.findIndex(
            (row) => row.key === restoredTabState.anchorMessageId,
          )
        : -1;
    return anchorIndex === -1
      ? seatTranscriptRowSliceAtTail(projectedRows, heightOf, budget)
      : seatTranscriptRowSliceAround(
          projectedRows,
          anchorIndex,
          heightOf,
          budget,
        );
  });
  const resolvedRowSlice = useMemo(() => {
    // A live list with saved lines still needs the browser height cap.
    // Only a saved viewport has already been cut to size.
    if (!heldScreen?.viewportOnly) {
      if (!activityLines.size || (!rowSlice.first && !rowSlice.last))
        return resolveTranscriptRowSlice(chatRows, rowSlice);
      const edges = foldedSliceEdges(
        chatRows,
        rowSlice,
        rowSkeleton,
        activityTargets,
      );
      const resolved = resolveTranscriptRowSlice(chatRows, edges);
      if (resolved.touchesHead && resolved.touchesTail) return resolved;
      const budget = transcriptRowSliceBudget(
        heightCapOverride ?? elementHeightCap(),
      );
      if (!budget) return resolved;
      return fillFoldedSlice({
        rows: chatRows,
        resolved,
        budget,
        minimumRows: Math.ceil(
          (2 * window.innerHeight) / PLACEHOLDER_MIN_HEIGHT_PX,
        ),
        heightOf: (i) =>
          estimatedTranscriptRowHeight(
            chatRows[i],
            rowSkeleton,
            rowHeightMemory,
          ),
      });
    }
    return {
      start: 0,
      end: chatRows.length,
      touchesHead: heldScreen.atStart,
      touchesTail: heldScreen.atEnd,
    };
  }, [
    chatRows,
    rowSlice,
    heldScreen,
    activityLines.size,
    activityTargets,
    heightCapOverride,
    rowSkeleton,
    rowHeightMemory,
  ]);
  // The rows the list renders. Every list index below is an index into this.
  const listRows = useMemo(
    () => transcriptRowSliceRows(chatRows, resolvedRowSlice),
    [chatRows, resolvedRowSlice],
  );
  // A slice can start in the middle. Even at its true start the first
  // indexed row may still be a placeholder while the tail is hydrated.
  const first = listRows.at(0);
  const includesFirstMessage =
    resolvedRowSlice.start === 0 &&
    first?.kind === "hydrated" &&
    (transcriptWindow === null ||
      transcriptWindow.rowCount === 0 ||
      first.ordinal === 0);
  const listIndex = useMemo(() => {
    const next = indexTranscriptRows(
      listRows,
      lastListIndex.get(chatTimelineRef),
    );
    lastListIndex.set(chatTimelineRef, next);
    return next.byKey;
  }, [listRows]);
  // A restored row becomes LegendList's own `initialScrollIndex`
  // measurement bootstrap - the same self-correcting path
  // `initialScrollAtEnd` uses, carrying the saved pixel offset. `null` for a
  // fresh open, a saved bottom-following view (LegendList's own
  // `initialScrollAtEnd` covers those), or a saved row the list cannot name yet
  // (`initialParkAtEnd` covers that).
  const [initialScrollIndexAnchor] =
    useState<ChatTimelineInitialScrollAnchor | null>(() => {
      if (
        restoredTabState.mode !== "free-scrolling" ||
        restoredTabState.anchorMessageId === null
      ) {
        return null;
      }
      const index = listRows.findIndex(
        (row) => row.key === restoredTabState.anchorMessageId,
      );
      if (index === -1) return null;
      return { index, viewOffset: restoredTabState.offset, viewPosition: 0 };
    });
  // Read against the rows the mount drew, as the saved states above are.
  const [pendingHydrationRestoreAnchorId] = useState(() =>
    resolvePendingHydrationRestoreAnchorId(
      restoredTabState,
      rawSavedTabState,
      chatRows,
    ),
  );
  // A cold turn part, or a saved row drawn cold, must retain its exact
  // coordinate until it lands. A whole-row restore drawn warm keeps its
  // nearest-row normalization.
  const savedAnchorRowKey =
    rawSavedTabState?.anchorRowKey ?? restoredTabState.anchorRowKey ?? null;
  const isSavedTurnPart =
    savedAnchorRowKey !== null &&
    savedAnchorRowKey !== rawSavedTabState?.anchorMessageId;
  const holdsSavedCoordinate =
    isSavedTurnPart ||
    rawSavedTabState?.activityAnchor !== undefined ||
    (pendingHydrationRestoreAnchorId !== null &&
      (pendingHydrationRestoreAnchorId === restoredTabState.anchorMessageId ||
        (phoneRestore && restoredTabState.anchorMessageId === null)));
  // Non-null only when the mount-time restore above had to clamp away from
  // the true saved anchor, or landed in the saved row's placeholder - the
  // hydration-retry effect below (declared after `navigateToMessage`, which
  // it needs) resolves this against `messages` as it grows, then nulls it out
  // permanently, so an ordinary NEW live message arriving later can never
  // re-trigger a jump back here.
  const [openingIdentity] = useState(identity);
  const committedIdentity = useRef(identity);
  useInsertionEffect(() => {
    committedIdentity.current = identity;
  }, [identity]);
  const pendingHydrationRestoreAnchorIdRef = useRef<string | null>(
    pendingHydrationRestoreAnchorId,
  );
  // A view switch from an unloaded row has no paragraph to restore. Keep
  // the inset the message first paints with, even when another range
  // restarts the restore after moving its day heading to an earlier row.
  const coldHandoff =
    courierSkin &&
    rawSavedTabState?.standIns !== undefined &&
    !rawSavedTabState.readerAnchorReading
      ? pendingHydrationRestoreAnchorId
      : null;
  const handoffBodyRef = useRef<SavedCourierAnchorBodyInset | null>(null);
  const parkedRowRef = useRef<{
    key: string;
    ordinal: number;
    release: () => void;
  } | null>(null);
  const parkedProofRef = useRef<{ owner: object; release: () => void } | null>(
    null,
  );
  const releaseParkedRow = useCallback((): void => {
    const parked = parkedRowRef.current;
    parkedRowRef.current = null;
    const proof = parkedProofRef.current;
    parkedProofRef.current = null;
    parked?.release();
    proof?.release();
  }, []);
  useEffect(() => releaseParkedRow, [releaseParkedRow, holdTranscriptOrdinal]);
  const rememberVisibilityReplaySource = useCallback((): void => {
    // An unresolved part, or a saved row still cold, keeps its semantic
    // source across registry eviction. A whole-row fallback can publish a new
    // saved view while retrying its original row; a later replay owns that
    // published coordinate instead.
    if (
      holdsSavedCoordinate &&
      pendingHydrationRestoreAnchorIdRef.current !== null
    )
      return;
    restoreSourceSnapshotRef.current = peekSavedChatTabState(identity);
  }, [identity, holdsSavedCoordinate]);
  useLayoutEffect(() => {
    if (pendingHydrationRestoreAnchorId !== null && rawSavedTabState !== null) {
      rememberPendingHydrationRestore(openingIdentity, rawSavedTabState);
    }
  }, [openingIdentity, pendingHydrationRestoreAnchorId, rawSavedTabState]);
  // A pending coordinate that was replaced must not outlive this mount in the
  // registry: a same-instance remount prefers that entry over the position
  // this mount goes on to save, and would replay the pre-steer anchor over it.
  //
  // The cache is rewritten to the resolved coordinate in the same commit. The
  // persistence gate keeps the entry this mount read until the restore
  // validates, so a close before then saves nothing new; without this write
  // that entry would still name the retired row. Both dependencies are fixed
  // for the mount, so this never re-runs over a position the reader has since
  // scrolled to.
  useLayoutEffect(() => {
    if (!mountRestore.settled) return;
    forgetPendingHydrationRestore(openingIdentity);
    const commit = isEpicCanvasTileInstanceLive(openingIdentity.tileInstanceId)
      ? saveChatTabState
      : commitChatTabStateToDurable;
    commit({ identity: openingIdentity, ...mountRestore.restored });
  }, [openingIdentity, mountRestore]);
  const pendingMeasuredFreeRestoreRef =
    useRef<PendingMeasuredFreeRestore | null>(
      resolvePendingMeasuredFreeRestore(restoredTabState),
    );
  const resolvePendingRestoreEndLandingRef = useRef<(() => boolean) | null>(
    null,
  );
  // The skeleton is how a measured row is matched back to the `byteLength` it
  // was estimated from. A layout effect rather than a render-time call: this
  // writes, and the memory must not be advanced by a render React discards.
  // LegendList measures inside its OWN layout effect, which runs before this
  // one, so the first commit's measurements land before the memory has a
  // skeleton to match them against - `observeSkeleton` back-fills exactly
  // those on its next call, which is what that pass is for.
  useLayoutEffect(() => {
    rowHeightMemory.observeSkeleton(rowSkeleton);
  }, [rowHeightMemory, rowSkeleton]);
  // The effective root font size the rows lay out at - `theme-provider` writes
  // it to `document.documentElement.style.fontSize`, and this is the setting it
  // writes from. Read here rather than via `getComputedStyle` so a change is
  // reactive: the height memory has to be told, and nothing else would.
  const uiFontSize = useSettingsStore((state) => state.uiFontSize);
  const followLatchRef = useRef<ChatTimelineFollowLatch | null>(null);
  // A bot conversation's tapped message holds the view still while its
  // actions are open over it, as a finger resting on the transcript does in
  // both places that one holds it: the follow latch and the list's scroller.
  const holdCourierView = useCallback((): (() => void) => {
    const releaseLatch = followLatchRef.current?.holdContact() ?? null;
    const releaseList = chatTimelineRef.current?.holdTouchScroll() ?? null;
    return () => {
      releaseList?.();
      releaseLatch?.();
    };
  }, []);
  const [readerAnchorSource, setReaderAnchorSource] = useState<
    ChatTimelineFollowLatch["readerAnchor"] | null
  >(null);
  const readerSnapshot = useSyncExternalStore(
    readerAnchorSource?.subscribe ?? subscribeToNoReaderAnchor,
    readerAnchorSource?.getSnapshot ?? noReaderAnchor,
  );
  const readerCapture =
    visible && readerSnapshot?.detached ? readerSnapshot.capture : null;
  const sharedReaderSession = useExistingChatSessionHandle(
    epicId,
    taskId,
    hostId,
  );
  const readerSession =
    props.readerSession === undefined
      ? sharedReaderSession
      : props.readerSession;
  const restoreAuthorityRef = useRef({
    store: readerSession?.store,
    baselineEpoch,
  });
  useInsertionEffect(() => {
    restoreAuthorityRef.current = {
      store: readerSession?.store,
      baselineEpoch,
    };
  }, [readerSession, baselineEpoch]);
  // A held stream resumes with the same window and rows. This is what re-runs
  // a restore that waited on the baseline when its connection opens again.
  const subscribeToReaderSession = useCallback(
    (onChange: () => void): (() => void) =>
      readerSession?.store.subscribe(onChange) ?? (() => undefined),
    [readerSession],
  );
  const readerBaselineIsCurrent = useSyncExternalStore(
    subscribeToReaderSession,
    () =>
      hasCurrentFollowBaseline(readerSession?.store.getState(), baselineEpoch),
  );
  useEffect(() => {
    const proof = parkedProofRef.current;
    if (proof !== null && proof.owner !== readerSession?.store) {
      parkedProofRef.current = null;
      proof.release();
    }
  }, [readerSession]);
  const completeFollowProof = useCallback((): void => {
    readerSession?.store.getState().completePassiveFollowBodyProof(instanceId);
  }, [readerSession, instanceId]);
  useLayoutEffect(() => completeFollowProof, [completeFollowProof]);
  useLayoutEffect(
    () =>
      readerSession?.store.subscribe((next, previous) => {
        const layout = next.transcriptWindow.turnLayout;
        if (
          layout &&
          layout.rows !== previous.transcriptWindow.turnLayout?.rows
        ) {
          const visible = new Set(
            layout.rows.filter((row) => !row.hidden).map((row) => row.rowId),
          );
          followLatchRef.current?.captureBeforeTurnPublication((id) =>
            visible.has(id),
          );
          return;
        }
        if (
          next.history !== previous.history ||
          next.chatRole !== previous.chatRole ||
          next.transcriptWindow.epoch !== previous.transcriptWindow.epoch ||
          next.transcriptWindow.skeleton !==
            previous.transcriptWindow.skeleton ||
          next.transcriptWindow.spans !== previous.transcriptWindow.spans
        ) {
          followLatchRef.current?.captureBeforeTranscriptChange();
        }
      }),
    [readerSession],
  );
  // A restore writes the view for a detached reader: it owns the view until
  // it lands, so the reader's anchor is retired before its write.
  const noteRestoreIssued = useCallback((): void => {
    followLatchRef.current?.noteRestoreIssued();
  }, []);
  const minimapInViewRefreshRef = useRef<() => void>(() => undefined);
  const transcriptContainerRef = useRef<HTMLDivElement>(null);
  const { transcriptContainerRef: handoffContainer } = props;
  const attachTranscript = useCallback(
    (node: HTMLDivElement | null) => {
      transcriptContainerRef.current = node;
      handoffContainer.current = node;
    },
    [handoffContainer],
  );
  const fadeTarget = useTranscriptFadeTarget();
  useLayoutEffect(() => {
    if (fadeTarget === null) return undefined;
    fadeTarget(transcriptContainerRef.current);
    return () => {
      fadeTarget(null);
    };
  }, [fadeTarget]);
  // A hosted record conceals with its box kept (`ConcealmentKeepsBoxContext`):
  // the list stays laid out, so a hide reads no layout, and neither does a
  // show that finds the list where the reader left it - see
  // `closeKeptConcealment`. Open from that hide to its show.
  const keptBoxHasArea = use(ConcealmentKeepsBoxContext);
  const keptConcealmentRef = useRef<KeptConcealment | null>(null);
  // The open-as-chat view's scroll area while a card is open (`null` while the
  // transcript shows): the scroll keys and chat find address it instead of the
  // timeline it covers.
  const subagentViewScrollRef = useRef<HTMLDivElement | null>(null);
  // Whether the turn minimap's rail draws turns, which it reports itself: the
  // transcript keeps the rail's room beside its column only then.
  const [railDrawsTurns, setRailDrawsTurns] = useState(false);
  // Width AND typography invalidate every remembered height at once - see
  // `observeLayoutBasis`. A ResizeObserver on the container rather than React
  // state, for the reason the memory itself is not state: a resize must not
  // re-render a mounted transcript, and the basis is only wanted as a hint for
  // the placeholders that mount next. A layout effect for the same ordering as
  // the skeleton pass above - LegendList measures in its own, which runs first,
  // so the opening commit's heights are already recorded when the baseline is
  // adopted (and `observeLayoutBasis` deliberately keeps them).
  //
  // `uiFontSize` is a DEPENDENCY, not just a read: changing it re-flows every
  // row without necessarily changing the container's width, so the
  // ResizeObserver may never fire and this effect re-running is the only thing
  // that reports the new basis.
  //
  // The minimap's rail takes room beside the column without resizing the
  // container (`CHAT_TRANSCRIPT_RAIL_ROOM_CLASS`), so the width reported is
  // what the rows have left, and the rail coming or going is a new basis.
  useLayoutEffect(() => {
    const container = transcriptContainerRef.current;
    if (container === null) return;
    const railRoomPx = railDrawsTurns
      ? CHAT_TRANSCRIPT_RAIL_ROOM_REM * uiFontSize
      : 0;
    const report = (): void => {
      rowHeightMemory.observeLayoutBasis({
        width: container.getBoundingClientRect().width - railRoomPx,
        fontSizePx: uiFontSize,
      });
    };
    const observer = new ResizeObserver(report);
    observer.observe(container);
    report();
    return () => observer.disconnect();
  }, [railDrawsTurns, rowHeightMemory, uiFontSize]);
  const messagesRef = useRef(messages);
  const renderedMessagesRef = useRef(renderedMessages);
  const movedSandboxesRef = useRef(movedSandboxes);
  const listRowsRef = useRef(listRows);
  // Read through a ref for the same reason as `listRowsRef`: the visible-rows
  // callback below keeps one identity for LegendList's passive slot.
  const onTopMessageChangeRef = useRef(onTopMessageChange);
  const conversationViewportRef = useRef(conversationViewport);
  useInsertionEffect(() => {
    conversationViewportRef.current = conversationViewport;
  }, [conversationViewport]);
  const chatRowsRef = useRef(chatRows);
  // Where `listRows` stands in `chatRows`. Refreshed with `listRowsRef`, in the
  // insertion phase, because the follow latch reads it from layout callbacks.
  const resolvedRowSliceRef =
    useRef<ResolvedTranscriptRowSlice>(resolvedRowSlice);
  const listStartRef = useRef(resolvedRowSlice.start);
  // Navigation sees only committed list positions. The full chat can
  // contain both earlier and later rows outside this height-capped slice.
  const rowIndexByKeyRef = useRef(EMPTY_ROW_INDEX_BY_KEY);
  const scrollRequestRef = useRef(scrollRequest);
  const handledScrollRequestIdRef = useRef<number | null>(null);
  const pendingScrollRequestLandingRef =
    useRef<PendingScrollRequestLanding | null>(null);
  /** The pending request whose landing has been issued at least once. */
  const scrollRequestLandingIssuedRef = useRef<number | null>(null);
  /** The request that lands without a glide, in one frame as any other:
   *  one whose glide has been issued (a show or a retry lands it again), or
   *  one the slice had to re-seat for, whose rows were not in the list. */
  const glideSpentRequestIdRef = useRef<number | null>(null);
  /** Ends the running glide's landing as the reader's; set while one runs. */
  const endGlideForReaderRef = useRef<(() => void) | null>(null);
  const motionEnabled = useMotionEnabled();
  const motionEnabledRef = useRef(motionEnabled);
  useLayoutEffect(() => {
    motionEnabledRef.current = motionEnabled;
  }, [motionEnabled]);
  /**
   * Set while `landScrollRequestRow` supersedes its OWN earlier landing of
   * the same request (a `listRows` retry, a hidden→visible re-issue), so the
   * superseded landing's cleanup does not report the request `cancelled`.
   */
  const reissuingScrollRequestIdRef = useRef<number | null>(null);
  const onScrollRequestSettledRef = useRef(onScrollRequestSettled);
  const onReaderMovedRef = useRef(onReaderMoved);
  const backgroundToolBlockIdsRef = useRef<ReadonlySet<string>>(
    EMPTY_BACKGROUND_TOOL_BLOCK_IDS,
  );
  // Read only by find's coverage and placement suppliers, and through a ref
  // for the same reason `messages` is: the window changes identity on every
  // hydration, and a value dependency would re-register the find adapter each
  // time.
  const transcriptWindowRef = useRef<TranscriptWindow | null>(transcriptWindow);
  // LegendList's measured header size (the main
  // component of getTopOffsetAdjustment). Capture folds this into the saved
  // viewOffset so initialScrollIndex restore lands on the same pixel - bare
  // positionAtIndex - scroll under-counts by exactly this pad.
  const listTopOffsetAdjustmentRef = useRef(0);
  // The restored reading row (if any) is also the immediately-active minimap
  // row - no need to wait for the async viewport scan to catch up.
  const scrolledActiveUserMessageIdRef = useRef(
    restoredTabState.anchorMessageId,
  );
  const [navigationHighlight, setNavigationHighlight] =
    useState<ChatNavigationHighlightTarget | null>(null);
  const navigationHighlightTimeoutRef = useRef<number | null>(null);
  const navigationHighlightGenerationRef = useRef(0);
  const getScroller = useCallback(
    (): HTMLElement | null =>
      chatTimelineRef.current?.getScrollableNode() ?? null,
    [],
  );
  const blockReveal = useChatNavigationBlockReveal({
    getScroller,
    rowIndexByKeyRef,
  });
  const activeNavigationSettleCleanupRef =
    useRef<ActiveNavigationSettleCleanup | null>(null);
  // The cleanup above stays installed after its loop finishes, so it cannot
  // say whether a restore or navigation still has a command the list holds.
  // This does. A loop claims it once it has issued its first command. However
  // the loop ends - validated, exhausted, aborted or cancelled - its release
  // waits for the last command it issued to settle: the list holds a command
  // while the window paints no frames, past the timeout that gave up on it,
  // and settles one at once when it is cancelled or superseded. A release
  // clears only its own claim, so it never clears a newer loop's.
  const inFlightNavigationSettleRef = useRef<object | null>(null);
  const claimNavigationSettle = useCallback(
    (lastIssuedCommand: () => Promise<void>): (() => void) => {
      const claim = {};
      inFlightNavigationSettleRef.current = claim;
      const release = (): void => {
        if (inFlightNavigationSettleRef.current === claim) {
          inFlightNavigationSettleRef.current = null;
        }
      };
      return () => {
        void lastIssuedCommand().then(release, release);
      };
    },
    [],
  );
  const resolveSuppressedEndLanding = useCallback((): boolean => {
    const resolvePendingEndLanding = resolvePendingRestoreEndLandingRef.current;
    if (
      pendingMeasuredFreeRestoreRef.current === null ||
      resolvePendingEndLanding === null
    ) {
      return false;
    }
    const isPastTarget = resolvePendingEndLanding();
    // With every row loaded, a strict bottom the frozen target does not prove
    // the reader past is the restore's own landing on estimated sizes. It
    // keeps converging and releases the gate itself; stopping it here would
    // leave the gate armed for good.
    if (!isPastTarget && pendingHydrationRestoreAnchorIdRef.current === null) {
      return false;
    }
    // A partial transcript can clamp the measured bootstrap to its own end.
    // Stop that placeholder restore before its valid/exhausted callbacks
    // normalize durable state. The raw hydration coordinate stays armed
    // unless the frozen issued target proves the reader moved past it.
    activeNavigationSettleCleanupRef.current?.cancel();
    activeNavigationSettleCleanupRef.current = null;
    resolvePendingRestoreEndLandingRef.current = null;
    pendingMeasuredFreeRestoreRef.current = null;
    return isPastTarget;
  }, []);
  // Native smooth scrolling outlives the JavaScript call that starts it. Track
  // the exact animated imperative operation that currently owns that motion
  // so a physical reader gesture can freeze it without issuing disruptive
  // same-offset writes during ordinary, already-settled follow mode. A
  // generation token prevents an older settle callback from clearing a newer
  // overlapping operation's ownership.
  const imperativeScrollGenerationRef = useRef(0);
  const activeAnimatedImperativeScrollGenerationRef = useRef<number | null>(
    null,
  );
  const beginImperativeScrollOperation = useCallback(
    (animated: boolean): number => {
      const generation = imperativeScrollGenerationRef.current + 1;
      imperativeScrollGenerationRef.current = generation;
      activeAnimatedImperativeScrollGenerationRef.current = animated
        ? generation
        : null;
      return generation;
    },
    [],
  );
  const finishImperativeScrollOperation = useCallback(
    (generation: number): void => {
      if (activeAnimatedImperativeScrollGenerationRef.current === generation) {
        activeAnimatedImperativeScrollGenerationRef.current = null;
      }
    },
    [],
  );
  const persistCurrentScrollRef = useRef<() => void>(() => undefined);
  const clearNavigationHighlight = useCallback((): void => {
    if (navigationHighlightTimeoutRef.current !== null) {
      window.clearTimeout(navigationHighlightTimeoutRef.current);
      navigationHighlightTimeoutRef.current = null;
    }
    blockReveal.clearReveal();
    setNavigationHighlight(null);
  }, [blockReveal]);
  const showNavigationHighlight = useCallback(
    (messageId: string, blockId: string | null): void => {
      if (navigationHighlightTimeoutRef.current !== null) {
        window.clearTimeout(navigationHighlightTimeoutRef.current);
      }
      navigationHighlightGenerationRef.current += 1;
      setNavigationHighlight({
        messageId,
        blockId,
        generation: navigationHighlightGenerationRef.current,
      });
      navigationHighlightTimeoutRef.current = window.setTimeout(() => {
        navigationHighlightTimeoutRef.current = null;
        blockReveal.clearReveal();
        setNavigationHighlight(null);
      }, CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS);
    },
    [blockReveal],
  );
  useEffect(
    () => () => {
      if (navigationHighlightTimeoutRef.current !== null) {
        window.clearTimeout(navigationHighlightTimeoutRef.current);
      }
      // Detach the frozen geometry before cancelling the command so an
      // effect replay keeps the destination and measures it again.
      resolvePendingRestoreEndLandingRef.current = null;
      activeNavigationSettleCleanupRef.current?.cancel();
      activeNavigationSettleCleanupRef.current = null;
      activeAnimatedImperativeScrollGenerationRef.current = null;
    },
    [],
  );

  // --- Follow-vs-free scroll state (behavior contract: one edge, one rule) --
  //
  // Bottom permission is geometry, not a mode machine: `scrollMode` and
  // `isAtEndRef` are render/persistence mirrors of the latch's fresh-DOM
  // strict edge (the library's same 1px epsilon). Transient correction and
  // explicit-navigation ownership live only inside that latch.
  const initialIsAtEnd = restoredTabState.mode === "following-end";
  const [initialScrollAtEnd] = useState(initialIsAtEnd);
  // A saved position with no row to land on yet (a part of a turn the tail
  // snapshot no longer reaches) parks at the tail until the catch-up below
  // answers for it: the row arrives and the restore lands, or the transcript
  // proves the row gone and the reader follows the latest. One the closed
  // fold holds opens at the head instead (`opensOnFold`).
  const initialParkAtEnd =
    !initialIsAtEnd &&
    restoredTabState.anchorMessageId === null &&
    !opensOnFold;
  const initialScrollMode: ChatTimelineScrollMode = initialIsAtEnd
    ? "following-end"
    : "free-scrolling";
  const timelineScrollModeRef =
    useRef<ChatTimelineScrollMode>(initialScrollMode);
  const logMount = useEffectEvent((): void => {
    appLogger.info("[transcript] mounted", {
      epicId,
      chatId: taskId,
      mode: initialScrollMode,
      parkedAtEnd: initialParkAtEnd,
      savedMode: mountRestore.savedMode,
    });
  });
  useEffect(() => {
    logMount();
  }, []);
  // The one ref every imperative callback reads/writes synchronously;
  // `scrollMode` below is purely a render-time mirror of it.
  const isAtEndRef = useRef(initialIsAtEnd);
  const getTimelineScroller = useCallback(
    () => chatTimelineRef.current?.getScrollableNode() ?? null,
    [],
  );
  // A generation bump marks any in-flight settle/navigation loop (explicit
  // navigation, restoration convergence) superseded - decoupled from follow
  // ownership, which no longer exists as a separate concept.
  const anchorUserScrollGenerationRef = useRef(0);
  // The same for restoration convergence, bumped only by input that publishes
  // a reading position. A bare pointer preflight (a click, the first contact
  // of a touch) says nothing about where the reader wants to be, and the
  // restore it would abort is the only release of the persistence gate: the
  // view would stay on the mount's bootstrap frame with nothing saved after.
  const readerPositionGenerationRef = useRef(0);
  // A tap's indeterminate touch report can include the card's own reveal.
  // Only directional input (a key, wheel, or drag) replaces its saved view.
  const questionScrollGenerationRef = useRef(0);
  useMobileTranscriptQuestionView({
    session: activeTranscriptQuestion,
    getScroller: getTimelineScroller,
    isFollowingEndRef: isAtEndRef,
    readerPositionGenerationRef: questionScrollGenerationRef,
  });
  // Persistence is a publication step, not an unmount side effect that may
  // sample arbitrary bootstrap geometry. Until a saved pixel restore
  // validates, the cache entry read at mount remains the authoritative reader
  // state. This is essential under Strict Mode and rapid canvas switches: an
  // intermediate mount can unmount while Legend List is still unmeasured.
  const restorePersistencePendingRef = useRef(
    savedRestoreRequiresPersistenceGate(rawSavedTabState),
  );
  const navigationRestoreRecoveryRef = useRef<NavigationRestoreRecovery | null>(
    null,
  );
  const resumeSupersededRestoreRef = useRef<() => void>(() => undefined);
  // A restored free-reading chat can briefly report measurable strict-bottom
  // geometry when a hidden task canvas becomes visible, before LegendList has
  // reinflated its rows and applied the saved anchor. Maintenance callbacks in
  // that window are bootstrap layout, not evidence that the reader returned to
  // the tail. Keep follow reconciliation suppressed until the saved landing is
  // validated, as well as during the narrower partial-hydration transaction.
  const isFollowCorrectionSuppressed = useCallback(
    (): boolean =>
      restorePersistencePendingRef.current ||
      pendingHydrationRestoreAnchorIdRef.current !== null,
    [],
  );
  // Read through the mirrored ref, never render state: the latch consults it
  // from scroll and layout callbacks that no render accompanies.
  const pendingTranscriptJumpRef = useRef(transcriptJumpPending === true);
  useInsertionEffect(() => {
    pendingTranscriptJumpRef.current = transcriptJumpPending === true;
  }, [transcriptJumpPending]);
  // The request the person went to keeps its place while they answer it: the
  // chat does not follow its end until they are done with it.
  const openRequests = use(OpenRequestsShownContext);
  const isAtRequest = useCallback(
    (): boolean =>
      openRequests !== null &&
      isConversationAtRequest(openRequests.store.getState().place),
    [openRequests],
  );
  const isReattachSuppressed = useCallback(
    (): boolean =>
      pendingTranscriptJumpRef.current ||
      isTranscriptWindowRecovering(transcriptWindowRef.current) ||
      isAtRequest(),
    [isAtRequest],
  );
  useEffect(
    () =>
      openRequests?.store.subscribe((state, before) => {
        if (
          isConversationAtRequest(before.place) &&
          !isConversationAtRequest(state.place)
        ) {
          followLatchRef.current?.followEndIfPermitted();
        }
      }),
    [openRequests],
  );
  const isTailOutsideList = useCallback(
    (): boolean =>
      !resolvedRowSliceRef.current.touchesTail ||
      conversationViewportRef.current?.endOutsideRows === true,
    [],
  );
  const isFollowTailRowCurrent = useCallback(
    (row: TranscriptListRow): boolean => {
      const state = readerSession?.store.getState();
      if (
        state === undefined ||
        !hasCurrentFollowBaseline(state, baselineEpoch) ||
        pendingScrollRequestLandingRef.current !== null ||
        !resolvedRowSliceRef.current.touchesTail
      )
        return false;
      const rowIndex = rowIndexByKeyRef.current.get(row.key);
      const committedRow =
        rowIndex === undefined ? undefined : listRowsRef.current[rowIndex];
      if (
        committedRow === undefined ||
        committedRow.key !== row.key ||
        !isTranscriptListRowUnchanged(committedRow, row)
      )
        return false;
      return isFollowWindowRowCurrent({
        folded: followActivity,
        state,
        window: transcriptWindowRef.current,
        row,
        view: rowView,
        readerId: instanceId,
      });
    },
    [baselineEpoch, instanceId, readerSession, rowView, followActivity],
  );
  const isFollowIndexedGapOmitted = useCallback(
    (ordinal: number): boolean => {
      const state = readerSession?.store.getState();
      const window = transcriptWindowRef.current;
      if (
        state === undefined ||
        window === null ||
        window !== state.transcriptWindow ||
        !hasCurrentFollowBaseline(state, baselineEpoch) ||
        pendingScrollRequestLandingRef.current !== null ||
        !resolvedRowSliceRef.current.touchesTail
      )
        return false;
      if (currentFoldedOrdinal(window, ordinal, followActivity)) return true;
      return currentFollowIndexGapCanBeOmitted(
        window,
        ordinal,
        (entry) =>
          omitsReactionPlaceholder(
            window,
            ordinal,
            courierGreetingEndRowId(window),
          ) || rowView?.hidesIndexedRow?.(entry) === true,
        (fromOrdinal) =>
          state.requestPassiveFollowBodyProof(fromOrdinal, instanceId),
      );
    },
    [baselineEpoch, instanceId, readerSession, rowView, followActivity],
  );

  // --- The list's slice of the chat (`transcript-row-slice.ts`) -------------

  const readRowSliceBudget = useCallback(
    (): TranscriptRowSliceBudget | null =>
      transcriptRowSliceBudget(heightCapOverride ?? elementHeightCap()),
    [heightCapOverride],
  );
  // A chat row's height for slicing: what the list measured while the row is
  // in the slice, the height memory's estimate otherwise.
  const readRowSliceHeights = useCallback((): ((
    chatIndex: number,
  ) => number) => {
    const rows = chatRowsRef.current;
    const resolved = resolvedRowSliceRef.current;
    const state = chatTimelineRef.current?.getState();
    const skeleton =
      transcriptWindowRef.current?.skeleton ?? EMPTY_ROW_SKELETON;
    return (chatIndex: number): number => {
      if (
        state !== undefined &&
        chatIndex >= resolved.start &&
        chatIndex < resolved.end
      ) {
        const measured = state.sizeAtIndex(chatIndex - resolved.start);
        if (measured !== undefined) return measured;
      }
      return estimatedTranscriptRowHeight(
        rows[chatIndex],
        skeleton,
        rowHeightMemory,
      );
    };
  }, [rowHeightMemory]);
  // The navigation a re-seat was made for, run once the list holds the new
  // slice (the effect after `rowIndexByKeyRef`'s own refresh). Only the newest
  // re-seat's navigation runs: it is the newer intent, and any superseded or
  // gesture-cancelled continuation runs its `onCancel` hook.
  const afterRowSliceCommitRef = useRef<{
    readonly end?: "head" | "tail";
    readonly targetRow?: string;
    readonly run: () => void;
    readonly onCancel: (() => void) | null;
  } | null>(null);
  const cancelPendingRowSliceCommit = useCallback((): void => {
    const pending = afterRowSliceCommitRef.current;
    afterRowSliceCommitRef.current = null;
    pending?.onCancel?.();
  }, []);
  const restoreAfterRowSliceCommitRef =
    useRef<NavigationRestoreRecovery | null>(null);
  const resumeRestoreAfterCancellation = useCallback(
    (recovery: NavigationRestoreRecovery): void => {
      // A cancellation may be the prelude to a reader move or a new re-seat.
      // Let that action claim the viewport before deciding whether to retry.
      queueMicrotask(() => {
        if (
          transcriptContainerRef.current === null ||
          navigationRestoreRecoveryRef.current !== recovery
        ) {
          return;
        }
        resumeSupersededRestoreRef.current();
      });
    },
    [],
  );
  const reseatRowSlice = useCallback(
    (
      next: TranscriptRowSlice,
      pending: {
        readonly run: () => void;
        readonly onCancel: (() => void) | null;
      } | null,
    ): void => {
      cancelPendingRowSliceCommit();
      afterRowSliceCommitRef.current = pending;
      setRowSlice(next);
    },
    [cancelPendingRowSliceCommit, setRowSlice],
  );
  // A row with a fullscreen MCP App, expanded artifact, or open anchored
  // comment draft must stay mounted (`overlay-owner.ts`), so neither automatic
  // slides nor explicit reveals may unmount a pinned row in this list.
  const fullscreenPinnedRowKeys = useFullscreenPinnedRowKeys();
  const fullscreenPinnedRowKeysRef = useRef(fullscreenPinnedRowKeys);
  useLayoutEffect(() => {
    fullscreenPinnedRowKeysRef.current = fullscreenPinnedRowKeys;
  }, [fullscreenPinnedRowKeys]);
  /**
   * Re-seats the slice around a chat row the list does not hold, and runs
   * `then` once it does.
   *
   * - `"revealing"`: slice re-seated and `then` queued for commit.
   * - `"blocked"`: row sits outside this slice, and moving to it would unmount
   *   a pinned row held in this list (`overlay-owner.ts`), so the slice stays.
   * - `"unchanged"`: nothing to re-seat for (already in slice, uncapped list,
   *   or chat has no such row yet).
   */
  const revealRowInSlice = useCallback(
    (
      rowKey: string,
      then: () => void,
      onCancel: (() => void) | null,
    ): "revealing" | "blocked" | "unchanged" => {
      if (
        heldScreenRef.current &&
        !chatRowsRef.current.some((row) => row.key === rowKey)
      ) {
        cancelPendingRowSliceCommit();
        afterRowSliceCommitRef.current = {
          targetRow: rowKey,
          run: then,
          onCancel,
        };
        return "revealing";
      }
      const budget = readRowSliceBudget();
      if (budget === null) return "unchanged";
      const rows = chatRowsRef.current;
      const chatIndex = rows.findIndex((row) => row.key === rowKey);
      if (chatIndex === -1) return "unchanged";
      const resolved = resolvedRowSliceRef.current;
      if (chatIndex >= resolved.start && chatIndex < resolved.end) {
        return "unchanged";
      }
      const heights = readRowSliceHeights();
      const candidate = seatTranscriptRowSliceAround(
        rows,
        chatIndex,
        heights,
        budget,
      );
      const constrained = constrainTranscriptRowSliceForPinnedRows({
        rows,
        current: resolved,
        candidate,
        targetIndex: chatIndex,
        pinnedKeys: fullscreenPinnedRowKeysRef.current,
        heightOf: heights,
        budget,
      });
      if (constrained === null) return "blocked";
      reseatRowSlice(constrained, { run: then, onCancel });
      return "revealing";
    },
    [
      readRowSliceBudget,
      readRowSliceHeights,
      reseatRowSlice,
      cancelPendingRowSliceCommit,
    ],
  );
  const foldedReading = useMemo(
    () =>
      foldTookReading(
        readerCapture,
        oldHistoryCutNow?.kind === "fold" &&
          !oldHistoryOpen &&
          chatRows[0]?.kind === "fold"
          ? { cut: oldHistoryCutNow, messages, window: transcriptWindow }
          : null,
      ),
    [
      readerCapture,
      oldHistoryCutNow,
      oldHistoryOpen,
      chatRows,
      messages,
      transcriptWindow,
    ],
  );
  const placements = useMemo(
    () =>
      readerCapture === null
        ? []
        : placeChatReaderAnchor(
            readerCapture,
            {
              rows: chatRows,
              listIndex,
              activityTargets,
              focused: courierSkin,
              folded: foldedReading,
            },
            renderedMessages,
            splitLongTurns,
          ),
    [
      activityTargets,
      chatRows,
      foldedReading,
      listIndex,
      readerCapture,
      renderedMessages,
      splitLongTurns,
      courierSkin,
    ],
  );
  const inSlice = useMemo(
    () => placements.filter(({ key }) => listIndex.has(key)),
    [listIndex, placements],
  );
  const stablePlacements = useStableValue(inSlice, sameReaderAnchorPlacements);
  const preferredReaderKey = placements.at(0)?.key;
  const visibleReaderKey = stablePlacements.at(0)?.key;
  const readerGeneration = readerCapture?.generation;
  const [blockedReaderSlice, setBlockedReaderSlice] = useState<string | null>(
    null,
  );
  const sliceRequest =
    preferredReaderKey === undefined || preferredReaderKey === visibleReaderKey
      ? null
      : `${readerGeneration}:${preferredReaderKey}`;
  useLayoutEffect(() => {
    if (
      sliceRequest === null ||
      preferredReaderKey === undefined ||
      afterRowSliceCommitRef.current !== null ||
      inFlightNavigationSettleRef.current !== null
    ) {
      return;
    }
    // A requested navigation owns its slice until its landing settles.
    const outcome = revealRowInSlice(preferredReaderKey, () => undefined, null);
    let active = true;
    queueMicrotask(() => {
      if (active)
        setBlockedReaderSlice(outcome === "blocked" ? sliceRequest : null);
    });
    return () => {
      active = false;
    };
  }, [
    fullscreenPinnedRowKeys,
    preferredReaderKey,
    revealRowInSlice,
    sliceRequest,
  ]);
  // A history notice leaving above the pane changes the viewport origin.
  // Keep a detached reader at the same screen coordinate, not merely the
  // same distance from the new top. The end latch owns bottom readers.
  const priorHistory = useRef(historyState);
  const origin = readerCapture?.view;
  const [rebase, setRebase] = useState<{
    generation: number | undefined;
    delta: number;
  } | null>(null);
  useLayoutEffect(() => {
    const changed = historyState !== priorHistory.current;
    priorHistory.current = historyState;
    if (!origin || (!changed && origin.focused === courierSkin)) return;
    const node = chatTimelineRef.current?.getScrollableNode();
    if (!node) return;
    const delta = origin.top - node.getBoundingClientRect().top;
    setRebase({ generation: readerGeneration, delta });
  }, [origin, courierSkin, readerGeneration, historyState]);
  const shift =
    origin && rebase && rebase.generation === readerGeneration
      ? rebase.delta
      : 0;
  const readerAnchor = useMemo(() => {
    if (
      readerGeneration === undefined ||
      stablePlacements.length === 0 ||
      (sliceRequest !== null && blockedReaderSlice !== sliceRequest)
    ) {
      return undefined;
    }
    return {
      generation: readerGeneration,
      candidates: stablePlacements.map(
        ({ key, captureKey, reading, offsetInRow, screenOffset }) => ({
          key,
          captureKey,
          retainOnReplacement: reading?.holdRowTop === true,
          node:
            reading === null || reading.holdRowTop
              ? null
              : () =>
                  resolveReaderAnchorNode(
                    chatTimelineRef.current,
                    key,
                    reading,
                  ),
          offsetInRow,
          screenOffset: screenOffset + shift,
        }),
      ),
    };
  }, [
    blockedReaderSlice,
    readerGeneration,
    sliceRequest,
    stablePlacements,
    shift,
  ]);
  const retainedReaderAnchorGeneration = readerAnchor?.generation;
  const heldOrdinal = useMemo(() => {
    if (preferredReaderKey === undefined) return null;
    const index = listIndex.get(preferredReaderKey);
    if (index !== undefined && listIndex.size === chatRows.length) {
      return chatRows[index].ordinal;
    }
    return (
      chatRows.find((row) => row.key === preferredReaderKey)?.ordinal ?? null
    );
  }, [chatRows, listIndex, preferredReaderKey]);
  useLayoutEffect(() => {
    if (heldOrdinal === null || !readerSession) return;
    return readerSession.store
      .getState()
      .holdReaderTranscriptOrdinal(heldOrdinal);
  }, [heldOrdinal, readerSession]);

  /**
   * Re-seats the slice at the chat's first or latest row, and runs `then` once
   * the list holds it.
   *
   * - `"in-slice"`: the list already reaches that end.
   * - `"revealing"`: slice re-seated and `then` queued for commit.
   * - `"blocked"`: moving to that end would unmount a pinned row held in this
   *   list, so callers must neither replace the slice nor treat the slice edge
   *   as the chat's end.
   */
  const revealChatEnd = useCallback(
    (
      end: "head" | "tail",
      then: () => void,
      onCancel: (() => void) | null,
    ): "in-slice" | "revealing" | "blocked" => {
      // A newer destination supersedes a queued reveal even when it is
      // already in this slice and will never trigger another slice commit.
      cancelPendingRowSliceCommit();
      const resolved = resolvedRowSliceRef.current;
      if (end === "tail" ? resolved.touchesTail : resolved.touchesHead) {
        return "in-slice";
      }
      if (heldScreenRef.current) {
        afterRowSliceCommitRef.current = { end, run: then, onCancel };
        return "revealing";
      }
      const rows = chatRowsRef.current;
      const budget = readRowSliceBudget();
      if (budget === null) {
        // With no cap the list holds the whole chat (including any pinned row).
        reseatRowSlice(WHOLE_TRANSCRIPT_SLICE, { run: then, onCancel });
        return "revealing";
      }
      const heights = readRowSliceHeights();
      const candidate =
        end === "tail"
          ? seatTranscriptRowSliceAtTail(rows, heights, budget)
          : seatTranscriptRowSliceAtHead(rows, heights, budget);
      const constrained = constrainTranscriptRowSliceForPinnedRows({
        rows,
        current: resolved,
        candidate,
        targetIndex: end === "tail" ? rows.length - 1 : 0,
        pinnedKeys: fullscreenPinnedRowKeysRef.current,
        heightOf: heights,
        budget,
      });
      if (constrained === null) return "blocked";
      reseatRowSlice(constrained, { run: then, onCancel });
      return "revealing";
    },
    [
      readRowSliceBudget,
      readRowSliceHeights,
      reseatRowSlice,
      cancelPendingRowSliceCommit,
    ],
  );
  const cancelRowSliceRestWaitRef = useRef<(() => void) | null>(null);
  // The latest `checkRowSlice`, for the rest wait it arms to call back into.
  const checkRowSliceRef = useRef<(atRest: boolean) => void>(() => undefined);
  /**
   * Moves the slice when the reader nears an edge of it that is not an edge
   * of the chat, or when it has outgrown the budget. A move waits for the
   * scroll to rest unless the reader is already at that edge: a slide above
   * the viewport makes the list write the scroll position, and a write during
   * a touch fling ends the fling.
   */
  const checkRowSlice = useCallback(
    (atRest: boolean): void => {
      const cancelRestWait = (): void => {
        cancelRowSliceRestWaitRef.current?.();
        cancelRowSliceRestWaitRef.current = null;
      };
      // A navigation, or the re-seat it asked for, owns the view until it
      // lands; so does a restore still waiting for its row.
      if (
        heldScreenRef.current !== null ||
        afterRowSliceCommitRef.current !== null ||
        inFlightNavigationSettleRef.current !== null ||
        pendingHydrationRestoreAnchorIdRef.current !== null ||
        hasPinnedRowInTranscriptRowSlice(
          chatRowsRef.current,
          resolvedRowSliceRef.current,
          fullscreenPinnedRowKeysRef.current,
        )
      ) {
        cancelRestWait();
        return;
      }
      const budget = readRowSliceBudget();
      const list = chatTimelineRef.current;
      if (budget === null || list === null) return;
      const node = getScrollableNodeOrNull(list);
      if (!isLaidOutScrollNode(node)) return;
      const state = list.getState();
      const resolved = resolvedRowSliceRef.current;
      const length = resolved.end - resolved.start;
      // Until the list has taken the slice it was last given, what it
      // reports describes another one.
      if (length === 0 || state.data.length !== length) return;
      const heights = readRowSliceHeights();
      // The scroll node's own geometry: the list computes row positions only
      // near what it renders, so it cannot say how tall the slice is. The
      // header, footer and composer inset ride along, a few hundred pixels
      // against a budget of millions.
      const plan = planTranscriptRowSlice({
        rows: chatRowsRef.current,
        resolved,
        view: {
          scroll: node.scrollTop,
          viewportHeight: node.clientHeight,
          contentHeight: node.scrollHeight,
          firstVisibleIndex: Math.max(0, Math.min(state.start, length - 1)),
        },
        heightOf: heights,
        budget,
        following: timelineScrollModeRef.current === "following-end",
      });
      if (plan === null) {
        cancelRestWait();
        return;
      }
      if (plan.urgent || atRest) {
        cancelRestWait();
        reseatRowSlice(plan.slice, null);
        return;
      }
      // Already waiting: the wait re-plans from where the scroll rests.
      if (cancelRowSliceRestWaitRef.current !== null) return;
      // At rest: the scroll's own end, or a quiet spell for an engine without
      // `scrollend`, restarted by every scroll in between. The scroll node
      // carries `data-row-slice-rest-wait` while the move waits, so whatever
      // reads the list can tell when it has come to rest.
      let timer = 0;
      const stop = (): void => {
        window.clearTimeout(timer);
        node.removeEventListener("scrollend", rest);
        node.removeEventListener("scroll", restart);
        delete node.dataset.rowSliceRestWait;
      };
      function rest(): void {
        stop();
        cancelRowSliceRestWaitRef.current = null;
        checkRowSliceRef.current(true);
      }
      function restart(): void {
        window.clearTimeout(timer);
        timer = window.setTimeout(rest, CHAT_ANCHOR_SETTLE_FALLBACK_MS);
      }
      node.addEventListener("scrollend", rest);
      node.addEventListener("scroll", restart, { passive: true });
      node.dataset.rowSliceRestWait = "";
      restart();
      cancelRowSliceRestWaitRef.current = stop;
    },
    [readRowSliceBudget, readRowSliceHeights, reseatRowSlice],
  );
  useLayoutEffect(() => {
    checkRowSliceRef.current = checkRowSlice;
  }, [checkRowSlice]);
  useEffect(
    () => () => {
      cancelRowSliceRestWaitRef.current?.();
    },
    [],
  );
  // Mirror the last measurable position on scroll and when the reading
  // row finishes loading without another scroll event. A
  // top-level pane hide zeroes this tile's scroll container's measured
  // geometry in the SAME commit as the `visible` prop flipping false - a
  // hide-time read would already observe zeroed geometry, so the
  // visibility-handoff effect publishes THIS ref's last-good value instead
  // of reading live DOM at that moment. See
  // `hooks/scroll/use-scroll-restoration.ts`'s doc comment for the same
  // hazard already solved this way for other tile kinds.
  const lastVisibleScrollSnapshotRef = useRef<Omit<
    SaveChatTabStateInput,
    "identity"
  > | null>(null);
  const lastVisibleCourierBodyInsetRef =
    useRef<SavedCourierAnchorBodyInset | null>(null);
  // The raw `scrollTop` the last `scroll` event reported while this surface
  // was visible and measurable. A collapse (`display:none`, a zeroed hosted
  // rect) resets `scrollTop` WITHOUT a scroll event, so a hide-time read that
  // disagrees with this is the collapse itself, already applied in the hide
  // commit - the hazard above, read from the other side. Consumed by the
  // visibility handoff through `readIntactConcealedGeometry`.
  const lastVisibleScrollTopRef = useRef<number | null>(null);
  const wasSurfaceVisibleRef = useRef(visible);
  // The scroll node's raw geometry at the moment it was concealed, or `null`
  // when the hide had already collapsed it (a `display:none` top-level tab;
  // `readIntactConcealedGeometry` says how that is read). A retained in-pane
  // chat's hosted record keeps its rect while it is hidden and is laid out
  // after every change (`stable-tile-surface-host.tsx`), so the list
  // never stops measuring and `scrollTop` survives. Replaying the saved anchor
  // over that intact list is not a no-op: LegendList's `scrollToOffset` /
  // `scrollToEnd` re-resolve unmeasured rows from an average-size snapshot
  // while a scroll is in flight, so the viewport visibly jumps through an
  // estimated layout and converges back over several frames (rows from the
  // mis-landed window painted over the rows the reader was looking at). The
  // show branch below compares the live node against this record and leaves
  // an undisturbed list alone; a collapsed or moved one still takes the replay.
  const concealedScrollGeometryRef = useRef<ConcealedScrollGeometry | null>(
    null,
  );
  // Mirrors `timelineScrollModeRef.current` into render - the pill formula
  // and `data-scroll-mode` derive from this single value. The ref above
  // stays the authoritative value every imperative callback reads/writes
  // synchronously; this is purely a render-time mirror of it.
  const [scrollMode, setScrollMode] =
    useState<ChatTimelineScrollMode>(initialScrollMode);
  useLayoutEffect(() => {
    if (visible && scrollMode === "free-scrolling")
      return holdChatNotificationPresence(instanceId);
  }, [instanceId, scrollMode, visible]);
  const [showScrollToBottom, setShowScrollToBottom] = useState(!initialIsAtEnd);
  // A connector arrival remains news even while the bot starts another
  // turn. An ordinary completion still yields to the working indicator.
  const [unseenUpdate, setUnseenUpdate] = useState<
    "completion" | "arrival" | null
  >(null);
  const [unreadReport, setUnreadReport] = useState<CourierUnreadReport>(null);
  const unreadLine = unreadReport?.rowKey === null ? null : unreadReport;
  const unreadLineRef = useRef(unreadLine);
  useLayoutEffect(() => {
    unreadLineRef.current = unreadLine;
  }, [unreadLine]);
  // The side of the view the chip points to; `null` while it is not drawn.
  const [unreadChipSide, setUnreadChipSide] = useState<UnreadLineSide | null>(
    null,
  );
  // The chip is owed until the reader has had the New line in view, and again
  // only when the line moves to a reply they have not.
  const unreadChipArmedRef = useRef(false);
  // The reply whose line has been in view over work that opens its turn, and
  // that has not been in view itself.
  const unreadReplyOwedRef = useRef<string | null>(null);
  // The other way round: a reply in view before its line was.
  const unreadReplyPassedRef = useRef<string | null>(null);
  const isUnreadReplyWatched = useCallback(
    (): boolean =>
      unreadChipArmedRef.current || unreadReplyOwedRef.current !== null,
    [],
  );
  // The arrow's jump to the latest message can pass the line on the way down,
  // which is not reading it: the line in view retires no chip until the jump
  // has ended.
  const unreadChipHeldRef = useRef(false);
  // An end the owner sent the reader to retires the chip for the showing.
  const unreadChipRetiredRef = useRef(false);
  // Ref-only (no React state): the minimap derives in-view highlighting from
  // list state, not a stored active id, so nothing renders off this value
  // anymore - only the unmount-save effect reads it imperatively. A
  // state setter here would just re-render the whole component on every
  // scroll tick for no observable effect.
  const setScrolledActiveUserMessageIdIfChanged = useCallback(
    (next: string | null): void => {
      scrolledActiveUserMessageIdRef.current = next;
    },
    [],
  );

  // `releasePersistenceGate` decouples "publish following-end" from "the
  // saved coordinate is resolved". A temporary
  // landing at the strict edge while `pendingHydrationRestoreAnchorIdRef` is
  // still unresolved is not reader intent and must not release the
  // persistence gate - every caller that already represents a real gesture
  // or explicit navigation passes `true` (their own code already cleared the
  // pending id before reaching here, or never gated it in the first place).
  const setTimelineMode = useCallback(
    (next: ChatTimelineScrollMode, releasePersistenceGate: boolean): void => {
      followLatchRef.current?.setFollowIntent(next === "following-end");
      timelineScrollModeRef.current = next;
      isAtEndRef.current = next === "following-end";
      // At the end the rail marks the last turn. A flip with no scroll of its
      // own (the pill's go-live, a settle's verdict, a turn coming to rest)
      // moves that tick too.
      minimapInViewRefreshRef.current();
      if (next === "following-end") {
        lastVisibleCourierBodyInsetRef.current = null;
        if (releasePersistenceGate) {
          restorePersistencePendingRef.current = false;
        }
        if (pendingHydrationRestoreAnchorIdRef.current === null) {
          pendingMeasuredFreeRestoreRef.current = null;
        }
        setShowScrollToBottom(false);
        // Reaching the tail "sees" everything.
        setUnseenUpdate(null);
      }
      setScrollMode(next);
    },
    [],
  );

  // Geometry-only mode reconciliation - the sole caller is the latch's
  // strict-end intent report. Must NOT clear `pendingHydrationRestoreAnchorIdRef`:
  // a temporary hydration-clamp restore landing at the current (still
  // partial) end reports the same `isAtEnd=true` as a genuine reader
  // reaching the tail, but is not reader intent and must not discard an
  // unresolved saved coordinate. That ref is cleared only by an actual
  // reader gesture or explicit navigation (`cancelTimelineLiveFollowForUser
  // Navigation`'s `publishesReaderPosition` branch, `navigateToMessage`,
  // `releaseForExplicitNavigation`) or once the hydration-retry effect
  // itself resolves the coordinate. Same reasoning gates the persistence
  // release below: a passive geometry report must not publish the temporary
  // tail as durably authoritative while that coordinate is still pending.
  const setFollowingEndFromTimelinePosition = useCallback((): void => {
    if (pendingHydrationRestoreAnchorIdRef.current !== null) {
      resolveSuppressedEndLanding();
    }
    // Nor does a reader at an open request follow: a wheel or Page Down at the
    // very end moves nothing, and the next reply would carry the card away.
    if (pendingHydrationRestoreAnchorIdRef.current !== null || isAtRequest()) {
      setTimelineMode("free-scrolling", false);
      setShowScrollToBottom(true);
      return;
    }
    setTimelineMode("following-end", true);
  }, [isAtRequest, resolveSuppressedEndLanding, setTimelineMode]);

  // Find's hand-off after it navigated to an older index hit: the landed row
  // is hydrated, so the client scan can take the exact highlight from there.
  // Assigned from the find controller, which is created further down.
  const findLandingSettledRef = useRef<
    (rowMessageId: string, outcome: ChatScrollRequestOutcome) => void
  >(() => undefined);
  const settleScrollRequest = useCallback(
    (requestId: number, outcome: ChatScrollRequestOutcome): void => {
      const pending = pendingScrollRequestLandingRef.current;
      if (pending === null || pending.requestId !== requestId) return;
      pendingScrollRequestLandingRef.current = null;
      // An unissued request can hold off recovery but has no landing
      // loop to hand it back on withdrawal or loss of its target.
      const recovery = navigationRestoreRecoveryRef.current;
      if (
        recovery !== null &&
        scrollRequestLandingIssuedRef.current !== requestId
      ) {
        resumeRestoreAfterCancellation(recovery);
      }
      pending.stopJump?.();
      pending.holdAt?.(null);
      if (pending.kind === "message" && pending.source === "owner")
        findLandingSettledRef.current(pending.messageId, outcome);
      if (pending.source === "owner")
        onScrollRequestSettledRef.current?.(requestId, outcome);
    },
    [resumeRestoreAfterCancellation],
  );
  useLayoutEffect(
    () => () => {
      const pending = pendingScrollRequestLandingRef.current;
      if (pending?.stopJump) {
        pendingScrollRequestLandingRef.current = null;
        pending.stopJump();
        pending.holdAt?.(null);
      } else if (
        pending?.unread ||
        pending?.holdAt ||
        pending?.waitingForUnread
      )
        settleScrollRequest(pending.requestId, "cancelled");
    },
    [settleScrollRequest],
  );
  /** Tells the tile a request this list never took as its pending landing
   *  is cancelled. */
  const reportScrollRequestCancelled = useCallback(
    (requestId: number): void => {
      onScrollRequestSettledRef.current?.(requestId, "cancelled");
    },
    [],
  );
  // An unissued cross-tile scroll request (held back by a pinned row or still
  // waiting for its row to enter the slice) has no settle loop of its own yet,
  // so generation bumps cannot abort it. Callers where the reader takes over
  // or starts a newer explicit navigation cancel it directly. Suspended
  // landings stay parked across a collapsed hide: the browser zeroing scrollTop
  // on display:none can emit an unannounced departure while concealed.
  const cancelUnissuedScrollRequest = useCallback((): void => {
    const pending = pendingScrollRequestLandingRef.current;
    if (
      pending !== null &&
      pending.state !== "suspended" &&
      scrollRequestLandingIssuedRef.current !== pending.requestId
    ) {
      settleScrollRequest(pending.requestId, "cancelled");
    }
  }, [settleScrollRequest]);

  // Reader input freezes an in-flight native smooth-scroll
  // and re-syncs ownership against the actual physical position. Transcript
  // pointerdown is a preflight because a disclosure click can resize content
  // without publishing a reading position; wheel/touch/keyboard and scrollbar
  // input publish, so their subsequent scroll report may detach the latch.
  const handleTimelineReaderGesture = useCallback(
    ({
      direction,
      freezeInFlightScroll,
      publishesReaderPosition,
      viewportCanAnswer,
      listCommandAlreadyCancelled,
    }: ChatTimelineReaderGesture): void => {
      clearNavigationHighlight();
      const hadActiveAnimatedImperativeScroll =
        activeAnimatedImperativeScrollGenerationRef.current !== null;
      // This cancel supersedes the operation immediately. Its eventual settle
      // callback is generation-guarded and cannot clear ownership belonging
      // to a newer operation.
      activeAnimatedImperativeScrollGenerationRef.current = null;
      anchorUserScrollGenerationRef.current += 1;
      // Supersede any reveal continuation still waiting for a slice commit so
      // it does not jump the list after the reader has already interacted, and
      // let callers like Find retire their pending-navigation bookkeeping.
      cancelPendingRowSliceCommit();
      // A bare pointer preflight is not yet a published reading position: the
      // restore converging keeps its measured target, so a subsequent
      // strict-bottom landing can still prove it moved past that frozen target
      // atomically. Explicit navigation retires that target when its own loop
      // replaces the restore's.
      if (publishesReaderPosition) {
        reportConversationScrollDirection(
          conversationViewportRef.current,
          direction,
        );
        cancelUnissuedScrollRequest();
        // Only a gesture the viewport could answer moved the reader. One it
        // could not - a wheel up while a fresh mount still sits at offset 0 -
        // left them exactly where they already were, which is nowhere they
        // chose: a restore that has not placed them yet still owns the
        // landing they asked for by reopening, and its measured loop is the
        // only thing that converges on it, `initialScrollIndex` being an
        // estimate-driven bootstrap that clamps to an estimated end.
        if (viewportCanAnswer) {
          readerPositionGenerationRef.current += 1;
          if (direction !== "indeterminate")
            questionScrollGenerationRef.current += 1;
          if (heldScreenRef.current) movingInPicture.current = true;
          navigationRestoreRecoveryRef.current = null;
          noteReaderIntent();
          onReaderMovedRef.current?.();
          noteReaderMoved(openRequests);
          releaseParkedRow();
          pendingMeasuredFreeRestoreRef.current = null;
          pendingHydrationRestoreAnchorIdRef.current = null;
          forgetPendingHydrationRestore(identity);
          restorePersistencePendingRef.current = false;
        }
        // The restore or navigation this ends may have a command the list
        // still holds until its layout settles; it would land after the
        // reader's own scroll and undo it. A gesture the viewport could not
        // answer ends one too: a command held past a loop that has given up
        // is re-issued by nothing and lands whenever the layout settles,
        // while a loop still converging issues its own next command and
        // loses nothing to this. It stays after the retirement above, whose
        // generation bump must land before the cancel settles the command's
        // promise - reversed, that settle would re-issue into a loop the bump
        // is about to abort.
        if (
          !listCommandAlreadyCancelled &&
          inFlightNavigationSettleRef.current !== null
        ) {
          chatTimelineRef.current?.cancelPendingScroll();
        }
      }
      // A preflight is not a departure. The latch remains authoritative and
      // publishes a mode change only after the gesture/navigation produces a
      // measurable scroll, so a disclosure click cannot detach a reader and
      // an owned under-landing cannot be mistaken for reader motion.
      // A real gesture (or a fresh navigation, which calls this first) wins
      // immediately over a still-in-flight programmatic-scroll operation,
      // regardless of what that operation was in the middle of doing.
      // `freezeInFlightScroll` additionally cancels the browser's native
      // smooth-scroll animation in place. Every real reader gesture passes
      // `true`; only programmatic navigation that immediately replaces the
      // operation with its own scroll passes `false`.
      if (freezeInFlightScroll && hadActiveAnimatedImperativeScroll) {
        const list = chatTimelineRef.current;
        const currentScroll = list?.getScrollableNode().scrollTop;
        if (list && typeof currentScroll === "number") {
          void list.scrollToOffset({ offset: currentScroll, animated: false });
        }
      }
    },
    [
      cancelPendingRowSliceCommit,
      cancelUnissuedScrollRequest,
      noteReaderIntent,
      clearNavigationHighlight,
      releaseParkedRow,
      identity,
      openRequests,
    ],
  );
  const cancelTimelineLiveFollowForUserNavigation = useCallback(
    (intent: ChatTimelineReaderGestureIntent): void => {
      const followLatch = followLatchRef.current;
      if (followLatch) {
        followLatch.noteReaderGesture(intent);
      } else {
        // No latch, so nothing has read the geometry: the gesture is taken to
        // have moved the reader, as it was before the latch said otherwise.
        handleTimelineReaderGesture({ ...intent, viewportCanAnswer: true });
      }
    },
    [handleTimelineReaderGesture],
  );
  const handleTranscriptPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      // Inline artifact/A2A navigation starts with pointerdown and can unmount
      // this tile before a later passive scroll snapshot runs. Capture the
      // exact source viewport synchronously, before cancellation changes mode.
      persistCurrentScrollRef.current();
      const scrollNode = chatTimelineRef.current?.getScrollableNode();
      // A disclosure/card click is only a correction-cancelling preflight: its
      // ensuing ResizeObserver/MVCP movement is layout-owned and must not
      // detach follow. Pointer input targeting the scroll node itself is the
      // scrollbar interaction shape; it publishes the ensuing scroll position.
      // So does a middle-button press, which starts the browser's autoscroll.
      const publishesReaderPosition =
        event.target === scrollNode || event.button === 1;
      cancelTimelineLiveFollowForUserNavigation({
        direction: "indeterminate",
        freezeInFlightScroll: true,
        publishesReaderPosition,
      });
    },
    [cancelTimelineLiveFollowForUserNavigation],
  );

  // ChatTimeline unmounts LegendList entirely for an empty transcript
  // (ChatEmptyState instead), so this - not just `messages` identity - is
  // the signal that tracks whether a real scroll node can exist right now.
  const hasContent = chatRows.length > 0;

  const reconcileInvalidTimelineLanding = useCallback((): void => {
    setTimelineMode("free-scrolling", true);
    setShowScrollToBottom(true);
  }, [setTimelineMode]);

  const logEndNavigation = useCallback(
    (cause: ChatEndNavigationCause): void => {
      const node = chatTimelineRef.current?.getScrollableNode();
      appLogger.info("[transcript] end navigation", {
        epicId,
        chatId: taskId,
        cause,
        fromMode: timelineScrollModeRef.current,
        scrollTop: node?.scrollTop ?? null,
        scrollHeight: node?.scrollHeight ?? null,
        clientHeight: node?.clientHeight ?? null,
      });
    },
    [epicId, taskId],
  );

  // scrollToEnd reset (pill click / any future explicit "go live" action).
  // This is an explicit user action - the `setTimelineMode`
  // call below is decision-sanctioned and unconditional, same as before;
  // the settle/re-issue only corrects the LANDING it produces, never
  // re-decides whether the click counts as "following". Pill action is an
  // explicit supersession, so the pending
  // hydration id is cleared above and the gate always releases.
  const scrollListToEnd = useCallback(
    (animated: boolean, cause: ChatEndNavigationCause): void => {
      logEndNavigation(cause);
      releaseParkedRow();
      navigationRestoreRecoveryRef.current = null;
      activeNavigationSettleCleanupRef.current?.cancel();
      activeNavigationSettleCleanupRef.current = null;
      clearNavigationHighlight();
      pendingHydrationRestoreAnchorIdRef.current = null;
      forgetPendingHydrationRestore(identity);
      setTimelineMode("following-end", true);
      const generationAtIssue = anchorUserScrollGenerationRef.current;
      const list = chatTimelineRef.current;
      if (!list) return;
      if (cause === "pill" && unreadLineRef.current !== null) {
        unreadChipHeldRef.current = true;
      }
      const imperativeScrollGeneration =
        beginImperativeScrollOperation(animated);
      followLatchRef.current?.beginOwnedEndNavigation();
      let pendingEndScroll = list.scrollToEnd({ animated });
      const releaseClaim = claimNavigationSettle(() => pendingEndScroll);
      const releaseSettle = (): void => {
        unreadChipHeldRef.current = false;
        releaseClaim();
      };
      const scrollNode = list.getScrollableNode();
      const cancelSettle = settleChatTimelineNavigation({
        awaitSettle: (onSettle) =>
          awaitScrollSettle(
            scrollNode,
            onSettle,
            CHAT_ANCHOR_SETTLE_FALLBACK_MS,
          ),
        isAborted: () =>
          anchorUserScrollGenerationRef.current !== generationAtIssue,
        // The pill-click "go live" path has no reader-departure detection of
        // its own - a real gesture already bumps the generation and is
        // caught by `isAborted` above.
        shouldYieldToReader: () => false,
        isStillSettling: () => false,
        // While the reader still follows, a landing short of the end is a
        // tail that outgrew it - a streaming reply can grow past every retry
        // before its `scrollend` - and the latch's own corrections chase it.
        validate: () =>
          followLatchRef.current?.isAtStrictEnd() === true ||
          timelineScrollModeRef.current === "following-end",
        reissue: () => {
          finishImperativeScrollOperation(imperativeScrollGeneration);
          followLatchRef.current?.beginOwnedEndNavigation();
          pendingEndScroll = list.scrollToEnd({ animated: false });
        },
        onSettledValid: () => {
          releaseSettle();
          finishImperativeScrollOperation(imperativeScrollGeneration);
          followLatchRef.current?.completeOwnedEndNavigation(true);
          // Completion cancels the owned correction; a tail that has stopped
          // growing short of the landing is reached by maintenance instead.
          followLatchRef.current?.followEndIfPermitted();
        },
        // Free-scrolling with the pill visible beats silently
        // claiming ownership from an invalid landing.
        onSettledInvalid: () => {
          releaseSettle();
          finishImperativeScrollOperation(imperativeScrollGeneration);
          followLatchRef.current?.completeOwnedEndNavigation(false);
          reconcileInvalidTimelineLanding();
        },
        onAborted: releaseSettle,
        maxRetries: CHAT_TIMELINE_NAVIGATION_MAX_RETRIES,
      });
      activeNavigationSettleCleanupRef.current = {
        owner: "navigation",
        cancel: (): void => {
          cancelSettle();
          releaseSettle();
        },
      };
    },
    [
      beginImperativeScrollOperation,
      claimNavigationSettle,
      clearNavigationHighlight,
      finishImperativeScrollOperation,
      identity,
      logEndNavigation,
      reconcileInvalidTimelineLanding,
      releaseParkedRow,
      setTimelineMode,
    ],
  );
  const noteExplicitNavigation = useCallback((): void => {
    // A jump supersedes the answer's saved position before focus leaves it.
    questionScrollGenerationRef.current += 1;
    dismissQuestionForNavigation(getTimelineScroller());
    noteReaderIntent();
  }, [getTimelineScroller, noteReaderIntent]);

  // The latest is the chat's last row, which a slice seated further up does
  // not hold: the slice moves to the tail first. Not animated then - the rows
  // the list scrolled through are gone, so there is nothing to scroll past.
  const scrollToEnd = useCallback(
    (
      animated: boolean,
      cause: ChatEndNavigationCause,
      isCurrent: (() => boolean) | undefined,
      onTaken: (() => void) | undefined,
    ): boolean => {
      if (cause === "pill" || cause === "end-key" || cause === "end-request")
        noteExplicitNavigation();
      cancelUnissuedScrollRequest();
      // The reader asked for the newest message, so they are done with the
      // request they were at.
      if (cause === "pill" || cause === "end-request")
        leaveRequests(openRequests);
      const take = (animate: boolean) => {
        if (isCurrent?.() === false) return;
        scrollListToEnd(animate, cause);
        onTaken?.();
      };
      const placement = revealChatEnd("tail", () => take(false), null);
      if (placement === "in-slice") take(animated);
      return placement !== "blocked";
    },
    [
      cancelUnissuedScrollRequest,
      noteExplicitNavigation,
      openRequests,
      revealChatEnd,
      scrollListToEnd,
    ],
  );

  // Render/persistence mirror of the latch's ONE live follow authority.
  // LegendList's cached `isAtEnd` never writes this state.
  const onFollowIntentChange = useCallback(
    (isFollowing: boolean): void => {
      const grant = followLatchRef.current?.takeFollowGrant() ?? null;
      if (isFollowing && grant !== null) {
        appLogger.info("[transcript] follow granted", {
          epicId,
          chatId: taskId,
          ...grant,
        });
      }
      // Cross-check the rendered mode, not just the cached ref, before
      // taking the fast path: `setTimelineMode` always keeps both in sync,
      // but this guards against any future path that could otherwise leave
      // them briefly out of step (behavior contract: an equality fast path
      // must never let `{mode: free-scrolling, isAtEnd: true}` stand).
      const modeAlreadyMatches =
        (timelineScrollModeRef.current === "following-end") === isFollowing;
      if (isAtEndRef.current === isFollowing && modeAlreadyMatches) return;
      if (isFollowing) {
        setFollowingEndFromTimelinePosition();
        const list = chatTimelineRef.current;
        const node = list === null ? null : getScrollableNodeOrNull(list);
        if (
          timelineScrollModeRef.current === "following-end" &&
          wasSurfaceVisibleRef.current &&
          node !== null &&
          node.clientHeight > 0
        ) {
          // A grant at the current end may emit no scroll event. Keep the
          // visible snapshot's mode current before a same-tick hide.
          lastVisibleScrollSnapshotRef.current = {
            mode: "following-end",
            anchorMessageId: null,
            anchorRowKey: null,
            anchorIndex: null,
            offset: 0,
          };
          lastVisibleScrollTopRef.current = node.scrollTop;
        }
      } else {
        // A following-to-free transition is NOT necessarily reader intent -
        // it is also the expected geometry of the hydration catch-up's OWN
        // programmatic scroll away from a temporary tail landing, reported
        // via the browser `scroll` event BEFORE that operation's bounded
        // settle has validated (`restorePersistedTimelineLocation`).
        // Clearing the pending coordinate here would resolve the
        // transaction before validation and defeat the whole point of
        // routing hydration catch-up through a validated retry. Bare edge
        // geometry must never supersede - only a validated landing or a
        // recognized reader/explicit-navigation path (their own direct
        // clears) may.
        setTimelineMode("free-scrolling", true);
        setShowScrollToBottom(true);
      }
    },
    [epicId, setFollowingEndFromTimelinePosition, setTimelineMode, taskId],
  );

  // --- Keyboard scrolling (existing window-level claiming survives) ---------

  const handleKeyDownCapture = useCallback(
    (event: globalThis.KeyboardEvent): void => {
      const scrollAction = chatKeyboardScrollAction(event);
      if (scrollAction === null) return;
      // An open-as-chat view covers the timeline: the keys scroll the
      // conversation the reader is looking at, and the timeline's follow state
      // is left exactly as it was.
      const drillInScroller = subagentViewScrollRef.current;
      if (drillInScroller !== null) {
        event.preventDefault();
        event.stopPropagation();
        applyChatKeyboardScroll(
          drillInScroller,
          scrollAction,
          Math.max(
            0,
            drillInScroller.scrollHeight - drillInScroller.clientHeight,
          ),
        );
        return;
      }
      if (!chatTimelineRef.current?.getScrollableNode()) return;
      // A scroll key ends a running glide before it moves the list, as the
      // reader's other input does (`watchReaderInput`).
      endGlideForReaderRef.current?.();
      event.preventDefault();
      event.stopPropagation();
      // The reader asked for the newest message, as with its arrow.
      if (scrollAction === "bottom") {
        const newest = conversationViewportRef.current?.requestNewest;
        if (newest) {
          newest();
          return;
        }
        leaveRequests(openRequests);
      }
      // End is the chat's last row and Home its first, which a slice seated
      // elsewhere does not hold.
      if (
        scrollAction === "bottom" &&
        !resolvedRowSliceRef.current.touchesTail
      ) {
        scrollToEnd(false, "end-key", undefined, undefined);
        return;
      }
      const towardEnd =
        scrollAction === "page-down" ||
        scrollAction === "space-down" ||
        scrollAction === "line-down" ||
        scrollAction === "bottom";
      const applyToTimeline = (): void => {
        const timeline = chatTimelineRef.current;
        const scroller = timeline?.getScrollableNode();
        if (!timeline || !scroller) return;
        // Freeze an owned native smooth-scroll at its current pixel first,
        // then apply this key's deterministic step as the replacement
        // movement. A step that moves the view decides follow at its native
        // `scroll` event, via the latch's geometry observer.
        cancelTimelineLiveFollowForUserNavigation({
          direction: towardEnd ? "toward-end" : "away-from-end",
          stepPx: chatKeyboardScrollDelta(scroller, scrollAction),
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        const scrollTopBefore = scroller.scrollTop;
        const endScrollTop = chatTimelineEndScrollTop(timeline, scroller);
        applyChatKeyboardScroll(scroller, scrollAction, endScrollTop);
        const atIntendedEdge = towardEnd
          ? scrollTopBefore >=
            endScrollTop - CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX
          : scrollTopBefore <= CHAT_TIMELINE_STRICT_BOTTOM_EPSILON_PX;
        const movedNothing = isSmoothKeyboardScroll(scrollAction)
          ? atIntendedEdge
          : scroller.scrollTop === scrollTopBefore;
        // A step that moved nothing sends no scroll event. At the end, as a
        // wheel down there, it is the reader asking for the end; at an edge
        // of the slice it is the reader asking for the rows beyond it.
        if (movedNothing) {
          if (towardEnd && resolvedRowSliceRef.current.touchesTail)
            followLatchRef.current?.noteReaderKeyAtEnd();
          checkRowSlice(true);
        }
      };
      if (
        scrollAction === "top" &&
        revealChatEnd("head", applyToTimeline, null) !== "in-slice"
      ) {
        return;
      }
      applyToTimeline();
    },
    [
      cancelTimelineLiveFollowForUserNavigation,
      checkRowSlice,
      openRequests,
      revealChatEnd,
      scrollToEnd,
    ],
  );

  const isPaneFocusedNow = usePaneFocusProbe();
  useLayoutEffect(() => {
    const tile = transcriptContainerRef.current?.closest(
      "[data-chat-keyboard-scroll-scope]",
    );
    if (!(tile instanceof HTMLElement)) return;
    const handleWindowKeyDown = (event: globalThis.KeyboardEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (tile.contains(target)) {
        handleKeyDownCapture(event);
        return;
      }
      // A chat behind another task's tab stays mounted, and stays the active
      // tile of its own canvas. A key pressed on the page is not for it.
      if (tile.dataset.active !== "true" || !isPaneFocusedNow()) return;
      if (!target.contains(tile) && !sharesCanvasPane(tile, target)) return;
      handleKeyDownCapture(event);
    };
    window.addEventListener("keydown", handleWindowKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown, {
        capture: true,
      });
    };
  }, [handleKeyDownCapture, isPaneFocusedNow]);

  // --- Bookkeeping refs kept fresh post-render -------------------------------

  useLayoutEffect(() => {
    messagesRef.current = messages;
    const previousWindow = transcriptWindowRef.current;
    const wasRecovering = isTranscriptWindowRecovering(previousWindow);
    transcriptWindowRef.current = transcriptWindow;
    // The timeline's maintenance for this commit ran in its own layout
    // effect, before this one, against the window still recovering. Reconcile
    // once now so a reader the finished recovery left at the strict bottom is
    // granted follow under the ordinary clamp contract.
    if (
      (wasRecovering && !isTranscriptWindowRecovering(transcriptWindow)) ||
      followWindowEvidenceChanged(previousWindow, transcriptWindow)
    ) {
      followLatchRef.current?.followEndIfPermitted();
    }
  }, [messages, transcriptWindow]);

  const visibleTailTranscriptRef = useRef(transcriptWindow);
  const dependentOmittedRowIdsRef = useRef(dependentOmittedRowIds);
  const activityPiecesRef = useRef(activityPieces);
  const activityTargetsRef = useRef(activityTargets);
  const closedOutsideRowsRef = useRef(closedOutsideRows);
  const exchangePeersRef = useRef(exchangePeers);
  const lineEndsRef = useRef(lineEnds);

  useInsertionEffect(() => {
    renderedMessagesRef.current = renderedMessages;
    movedSandboxesRef.current = movedSandboxes;
    listRowsRef.current = listRows;
    onTopMessageChangeRef.current = onTopMessageChange;
    chatRowsRef.current = chatRows;
    resolvedRowSliceRef.current = resolvedRowSlice;
    listStartRef.current = resolvedRowSlice.start;
    visibleTailTranscriptRef.current = transcriptWindow;
    dependentOmittedRowIdsRef.current = dependentOmittedRowIds;
    activityTargetsRef.current = activityTargets;
    activityPiecesRef.current = activityPieces;
    closedOutsideRowsRef.current = closedOutsideRows;
    exchangePeersRef.current = exchangePeers;
    lineEndsRef.current = lineEnds;
  }, [
    chatRows,
    activityTargets,
    activityPieces,
    closedOutsideRows,
    dependentOmittedRowIds,
    exchangePeers,
    lineEnds,
    listRows,
    movedSandboxes,
    onTopMessageChange,
    renderedMessages,
    resolvedRowSlice,
    transcriptWindow,
  ]);

  useLayoutEffect(() => {
    rowIndexByKeyRef.current = listIndex;
  }, [listIndex]);

  // Navigation retries after each disclosure has committed. An old-history
  // fold can hide the entire line from the current projection.
  const openFoldOverRow = useCallback(
    (messageId: string, rowKey: string): boolean => {
      if (
        oldHistoryCutNow?.kind === "fold" &&
        !oldHistoryOpen &&
        foldHoldsRowId(
          {
            cut: oldHistoryCutNow,
            messages: messagesRef.current,
            window: transcriptWindowRef.current,
          },
          messageId,
        )
      ) {
        setOldHistoryOpen(true);
        return true;
      }
      const target = activityTargetsRef.current.get(rowKey);
      if (
        !target ||
        target.key !== rowKey ||
        !closedOutsideRowsRef.current.has(rowKey)
      )
        return false;
      const state = activityGroupOpenStore.getState();
      state.setOpen(target.line, true);
      state.setOpen(target.conversation, true);
      return true;
    },
    [activityGroupOpenStore, oldHistoryCutNow, oldHistoryOpen],
  );

  // The navigation a re-seat was made for runs once the list holds the new
  // slice: LegendList took the rows in its own layout effect, which runs
  // before this one, and the key index above is already refreshed.
  useLayoutEffect(() => {
    if (heldScreen) return;
    const pending = afterRowSliceCommitRef.current;
    afterRowSliceCommitRef.current = null;
    const recovery = restoreAfterRowSliceCommitRef.current;
    restoreAfterRowSliceCommitRef.current = null;
    if (pending?.end) {
      // This was deferred before choosing a slice. Check the real edge and
      // the current pins first, just as for a new request.
      const placement = revealChatEnd(
        pending.end,
        pending.run,
        pending.onCancel,
      );
      if (placement === "in-slice") pending.run();
      if (placement === "blocked") pending.onCancel?.();
    } else if (pending?.targetRow) {
      const placement = revealRowInSlice(
        pending.targetRow,
        pending.run,
        pending.onCancel,
      );
      if (placement === "unchanged") pending.run();
      if (placement === "blocked") pending.onCancel?.();
    } else pending?.run();
    if (recovery !== null) resumeRestoreAfterCancellation(recovery);
  }, [
    resumeRestoreAfterCancellation,
    rowSlice,
    heldScreen,
    revealChatEnd,
    revealRowInSlice,
  ]);

  useLayoutEffect(() => {
    scrollRequestRef.current = scrollRequest;
  }, [scrollRequest]);

  useLayoutEffect(() => {
    onScrollRequestSettledRef.current = onScrollRequestSettled;
  }, [onScrollRequestSettled]);

  useLayoutEffect(() => {
    onReaderMovedRef.current = onReaderMoved;
  }, [onReaderMoved]);

  const backgroundToolBlockIds = useMemo<ReadonlySet<string>>(() => {
    if (backgroundItems === undefined || backgroundItems.length === 0) {
      return EMPTY_BACKGROUND_TOOL_BLOCK_IDS;
    }
    return new Set(
      backgroundItems
        .filter((item) => item.kind !== "subagent")
        .map((item) => item.blockId),
    );
  }, [backgroundItems]);

  useLayoutEffect(() => {
    backgroundToolBlockIdsRef.current = backgroundToolBlockIds;
  }, [backgroundToolBlockIds]);

  // Tool/subagent open state now survives a chat tile's remount
  // (module-scope stores scoped by `instanceId` - see `tool-open-store.ts` /
  // `subagent-open-store.ts`), so mount no longer resets it. A permanently
  // closed tab's entries are reclaimed by the canvas store's tile-removal
  // subscriber (`stores/epics/canvas/store.ts`) instead.

  // The coherent-snapshot capture used by BOTH this component's
  // own unmount-cleanup save below AND the pre-structural-mutation viewport
  // handoff (`chat-tab-viewport-handoff.ts`) a canvas-store action creator
  // flushes just before a drag/split-wrap/dissolve/tear-off commits a move
  // that retains this SAME instanceId under a NEW React parent. Without the
  // proactive flush, React would mount the replacement fiber's
  // `restoreChatTabState` render-time state initializer BEFORE this
  // component's own unmount cleanup ever runs - render happens before ANY
  // commit-phase effect, including a removed fiber's layout-effect cleanup
  // (a disposable probe recorded
  // `initialize:stale` then `cleanup:fresh`). One function backs both call
  // sites so the coherent-snapshot invariant below can never drift into two
  // independently maintained copies.
  const captureLiveChatTabScrollSnapshot = useCallback((): Omit<
    SaveChatTabStateInput,
    "identity"
  > | null => {
    if (
      restorePersistencePendingRef.current ||
      (holdsSavedCoordinate &&
        pendingHydrationRestoreAnchorIdRef.current !== null)
    )
      return null;
    // A bounded picture can end in the middle of the chat. Its native
    // scroll extent is not evidence that the reader chose to follow.
    if (
      followsArtificialEdge(
        heldScreenRef.current,
        timelineScrollModeRef.current,
      )
    )
      return null;
    const list = chatTimelineRef.current;
    if (list === null) return null;
    const scrollableNode = getScrollableNodeOrNull(list);
    // A collapsed surface reports row zero, not the reader's position.
    // Leave the last laid-out capture intact for every lifecycle writer.
    if (!isLaidOutScrollNode(scrollableNode)) return null;
    const conversation = conversationViewportRef.current;
    const mode = resolvePersistedChatTabScrollMode(
      timelineScrollModeRef.current,
      conversation,
    );
    // Confirmed regression:
    // `scrolledActiveUserMessageIdRef` is an rAF-throttled mirror
    // (`scheduleActiveViewportUpdate`) of "which row is at the reading
    // line" - it can lag a scroll that happened in the same tick as this
    // capture (rAF never runs for a backgrounded/closing tab, but the race
    // exists in a visible renderer too: scroll then close/move before the
    // pending frame). The offset captured below reads the CURRENT live
    // `scroll` unconditionally - pairing that with a STALE anchor row
    // produces an internally-inconsistent {anchorMessageId, anchorIndex,
    // offset} triple (a huge/negative offset relative to the wrong row),
    // which restore then clamps to nonsense. Recompute the anchor row
    // SYNCHRONOUSLY from the SAME live list snapshot the offset capture
    // below reads, so both halves of the pair are drawn from one
    // coherent, never-mixed-time snapshot - restoring the invariant the
    // pre-LegendList `chat-scroll-state-cache.ts` `saveChatScrollState`
    // documented ("captures any reading position the last animation-frame
    // update had not yet committed"). The rAF mirror is only a fallback
    // when a laid-out list cannot resolve a reading row yet.
    //
    // `list.getState().scroll` is ITSELF a candidate for the same class
    // of lag (its own doc comment two blocks below: "LegendList's tracked
    // scroll can lag the DOM while an animated navigation is still
    // settling") - overridden here with `getScrollableNode().scrollTop`
    // (the RAW, always-current DOM value, same source the offset capture
    // below uses) so the anchor computation cannot reintroduce a mismatch
    // through LegendList's own internal state lagging instead of React's.
    const liveViewportAnchorMessageId = viewportAnchorRowKey(
      {
        ...list.getState(),
        scroll: scrollableNode.scrollTop,
        topOffsetAdjustment: listTopOffsetAdjustmentRef.current,
      },
      listRowsRef.current,
    );
    const resolvedAnchorMessageId =
      mode === "free-scrolling"
        ? (liveViewportAnchorMessageId ??
          scrolledActiveUserMessageIdRef.current)
        : null;
    // A placeholder the skeleton has not described yet has a SYNTHESIZED key -
    // an ordinal, with no row identity and no epoch (`isUnplacedRowKey`). It is
    // fine to scroll by and useless to persist: reindex the transcript before
    // the tab is reopened and that same key names a different row, which
    // `restoreChatTabState` accepts as an exact match and restores to. Saving
    // no anchor at all is the better answer - with no row to restore to, the
    // reopened tab follows the latest content.
    const anchorMessageId =
      resolvedAnchorMessageId !== null &&
      isUnplacedRowKey(resolvedAnchorMessageId)
        ? null
        : resolvedAnchorMessageId;
    const anchorIndex =
      anchorMessageId === null
        ? undefined
        : rowIndexByKeyRef.current.get(anchorMessageId);
    const anchorRow =
      anchorIndex === undefined ? null : listRowsRef.current[anchorIndex];
    // Narrow measurement source so capture can fold in the live header pad
    // (list.getState() does not expose headerSize; metrics keep it current).
    const measurementSource = {
      getState: () => ({
        positionAtIndex: (index: number) =>
          list.getState().positionAtIndex(index),
        // LegendList's tracked scroll can lag the DOM while an
        // animated navigation is still settling. Persist the pixels
        // the reader can actually see right now; row positions still
        // come from the library's measured state.
        scroll: scrollableNode.scrollTop,
        topOffsetAdjustment: listTopOffsetAdjustmentRef.current,
      }),
    };
    return {
      mode,
      anchorMessageId,
      ...savedConversationPositionFields(conversation, anchorRow),
      ...savedReaderAnchorFields({
        mode,
        row: anchorRow ?? null,
        list,
        node: scrollableNode,
        capture: followLatchRef.current?.readerAnchor.getSnapshot().capture,
        key: anchorMessageId,
      }),
      // Saved as an index into the CHAT's rows, which the restore resolves
      // against: a list index means a different row once the slice moves.
      anchorIndex:
        anchorIndex === undefined
          ? null
          : anchorIndex + resolvedRowSliceRef.current.start,
      offset: captureChatFreeScrollingOffset(measurementSource, anchorIndex),
    };
  }, [holdsSavedCoordinate]);

  // A mounted list keeps the account it was made for. If it outlives
  // sign-out, its place must not enter the anonymous session's cache.
  const [readingAccountId] = useState(() =>
    accountUserId(useAuthStore.getState()),
  );
  const canSaveReadingPosition = useCallback(
    () => accountUserId(useAuthStore.getState()) === readingAccountId,
    [readingAccountId],
  );

  // Persist the reading position on unmount and synchronously on transcript
  // pointerdown. This tile can still be unmounted without warning (evicted past
  // its pane's chat retention cap or with its top-level surface, closed, or its
  // hosted eligibility flipped - no longer merely an inner tab switch), and
  // inline artifact/A2A navigation can hand control to browser history in the
  // same interaction; the eager capture guarantees Back observes the source
  // viewport even if unmount ordering changes. The unmount capture remains
  // authoritative and overwrites it whenever a later position exists.
  //
  // Liveness-guarded: a permanent tab
  // close removes the tile from the canvas FIRST, synchronously - which
  // fires the canvas store's tile-removal subscriber that evicts the
  // tab-key entry - before this unmount cleanup runs, so
  // `isEpicCanvasTileInstanceLive` already reads false by the time we get
  // here. Writing the tab-key unconditionally would resurrect the entry
  // that sweep just cleared (mirrors `use-scroll-restoration.ts`'s
  // `commitIfTileLive` guard) - but skipping the save ENTIRELY on a
  // non-live unmount was the bug: it is the field symptom's actual trigger,
  // since a genuine direct close (no prior switch-away) then wrote NOTHING
  // anywhere, and a reopen either got no saved state or - worse - a STALE
  // durable entry from some earlier session. Live -> `saveChatTabState`
  // (both keys, tab-key legitimately restores a same-instanceId remount).
  // Not live -> `commitChatTabStateToDurable` (durable only - this is the
  // one and only chance this closing view's position reaches durable
  // storage at all).
  useLayoutEffect(() => {
    const persistCurrentScroll = (): void => {
      if (!canSaveReadingPosition()) return;
      // On an in-place handoff the live DOM already belongs to the next view.
      if (committedIdentity.current !== identity) return;
      const isLive = isEpicCanvasTileInstanceLive(instanceId);
      if (
        restorePersistencePendingRef.current ||
        (holdsSavedCoordinate &&
          pendingHydrationRestoreAnchorIdRef.current !== null)
      ) {
        // A live tab already has both cache entries that this mount read. Do
        // not overwrite them from a transient bootstrap viewport. A permanent
        // close may have synchronously evicted the tab entry before cleanup;
        // keep the semantic source of the current restore durable. A later
        // visibility replay may own a newer position than this mount opened at.
        const restoreSource = restoreSourceSnapshotRef.current;
        if (!isLive && restoreSource !== null) {
          commitChatTabStateToDurable({ identity, ...restoreSource });
        }
        return;
      }
      // A still-mounted tile whose top-level pane is currently
      // hidden/zero-sized (concealed via the geometry coordinator, not
      // unmounted) reports zeroed geometry here just like it would to any
      // other live read - sampling it would overwrite the already-published
      // `lastVisibleScrollSnapshotRef` value (published by the
      // visibility-handoff effect on the earlier hide transition) with
      // row-zero/clamped garbage. Fall back to that already-known-good
      // mirror instead of a live read whenever the surface cannot be
      // measured right now.
      // Following the end has no anchor or offset. When both sources
      // agree on it, neither a collapsed box nor a live read can change
      // the saved position. Free readers still need the latest DOM scroll,
      // which may have moved before the browser dispatched a scroll event.
      const mirror = lastVisibleScrollSnapshotRef.current;
      const snapshot =
        timelineScrollModeRef.current === "following-end" &&
        mirror?.mode === "following-end"
          ? mirror
          : (captureLiveChatTabScrollSnapshot() ?? mirror);
      if (snapshot === null) return;
      if (isLive) return saveChatTabState({ identity, ...snapshot });
      const saved = commitChatTabStateToDurable({ identity, ...snapshot });
      rememberClosedCourierPosition(instanceId, identity, saved);
      if (snapshot !== mirror)
        rememberClosedReading(
          saved,
          transcriptWindowRef.current,
          chatTimelineRef.current,
          {
            inset: committedEndInsetRef.current,
            adjustment: listTopOffsetAdjustmentRef.current,
            items: listRowsRef.current,
          },
        );
    };
    persistCurrentScrollRef.current = persistCurrentScroll;
    return (): void => {
      if (persistCurrentScrollRef.current === persistCurrentScroll) {
        persistCurrentScrollRef.current = () => undefined;
      }
      persistCurrentScroll();
    };
  }, [
    canSaveReadingPosition,
    captureLiveChatTabScrollSnapshot,
    identity,
    instanceId,
    holdsSavedCoordinate,
  ]);

  // Structural moves can mount the replacement fiber before this fiber's
  // unmount cleanup. Publish the same coherent snapshot synchronously so the
  // replacement restores current geometry, while the restore gate still
  // rejects transient bootstrap measurements.
  useLayoutEffect(
    () =>
      registerChatTabViewportCapture(
        instanceId,
        () => {
          if (!canSaveReadingPosition()) return;
          const snapshot = captureLiveChatTabScrollSnapshot();
          if (snapshot === null) return;
          const mirror = lastVisibleScrollSnapshotRef.current;
          if (
            !wasSurfaceVisibleRef.current &&
            concealedScrollGeometryRef.current !== null
          ) {
            // An intact hidden tile can move. A structural flush deliberately
            // saves that newer coordinate, which takes priority on reveal.
            if (
              mirror !== null &&
              snapshot.mode === mirror.mode &&
              snapshot.anchorMessageId === mirror.anchorMessageId &&
              snapshot.anchorRowKey === mirror.anchorRowKey &&
              snapshot.anchorIndex === mirror.anchorIndex &&
              snapshot.offset === mirror.offset
            ) {
              saveChatTabState({ identity, ...mirror });
              return;
            }
            concealedScrollGeometryRef.current = null;
          }
          saveChatTabState({ identity, ...snapshot });
        },
        readingPositionIdentityForChat(identity),
      ),
    [
      canSaveReadingPosition,
      captureLiveChatTabScrollSnapshot,
      identity,
      instanceId,
    ],
  );

  // The chat's other view opens where the reader is in this one.
  const placeForOtherView = useEffectEvent(
    (): SavedChatTabScrollState | null => {
      // A view still on its way to its saved place hands that one on.
      const place =
        captureLiveChatTabScrollSnapshot() ?? peekSavedChatTabState(identity);
      const others = courierSkin ? messages : projectForBotView();
      return (
        place &&
        placeInOtherView(place, renderedMessages, others, {
          index: rowSkeleton,
          held: messages,
        })
      );
    },
  );
  const placeForOtherViewRef = useRef<() => SavedChatTabScrollState | null>(
    () => null,
  );
  useLayoutEffect(() => {
    placeForOtherViewRef.current = () => placeForOtherView();
  }, []);
  const handPlaceOver = useEffectEvent((): void => {
    if (!canSaveReadingPosition()) return;
    followLatchRef.current?.captureBeforeTranscriptChange();
    const handed = placeForOtherView();
    if (handed === null) return;
    const otherView = chatViewPersistenceIdentity(
      { ...identity, tileInstanceId: instanceId, chatId: taskId },
      !courierSkin,
    );
    forgetPendingHydrationRestore(otherView);
    saveChatTabState({ ...handed, identity: otherView });
  });
  useLayoutEffect(
    () => subscribeCourierViewPick(taskId, () => handPlaceOver()),
    [taskId],
  );

  const onListMetricsChange = useCallback(
    (metrics: { readonly topOffsetAdjustment: number }): void => {
      // The list header's size (the timeline sets no stylePaddingTop and no
      // alignItemsAtEnd): the getTopOffsetAdjustment pad restore re-adds.
      listTopOffsetAdjustmentRef.current = metrics.topOffsetAdjustment;
    },
    [],
  );
  const onTimelineItemSizeChanged = useCallback((): void => {
    minimapInViewRefreshRef.current();
  }, []);

  const minimapSide = useArrangementValue("minimapSide");
  const marksAtRight = railDrawsTurns && minimapSide === "right";
  // The rows' column reads the wide reading width from the transcript, to
  // know the gutter it leaves (`chat-transcript-column` in `index.css`).
  const readingWidth = useReadingWidthStyle();
  // This tile's `minimap` region, registered here because this is the
  // component that draws it. Whether the registration actually reaches the
  // editor is `useLayoutRegion`'s own pane-visibility gate to decide and not
  // this file's - while a session is live the sample workspace is the only
  // visible top-level surface, so every epic surface's
  // `PaneVisibilityContext` is false and nothing here registers. The ref is
  // handed to the rail unconditionally: `ChatTurnMinimap` renders nothing
  // (and so attaches nothing) unless the rail is actually running.
  const { ref: minimapHotspotRef, ghost: minimapGhost } = useLayoutRegion({
    regionId: "minimap",
    instanceId: taskId,
  });
  // A hidden minimap materialises in place while the editor points at it
  // (L-14). It is a pure view over rows the transcript already has, so
  // drawing one costs nothing the chat was not already paying.
  const minimapShown = useRegionShown("minimap") || minimapGhost;
  const quoteAreaActive = visible && !systemOverlayActive;

  // Dual-keys the global tool/subagent open
  // stores for this tab - seeds this tab's expanded cards from the durable
  // chat-key snapshot on a genuinely fresh (never-initialized) scope only.
  // The durable commit moved to the canvas sweep's promotion
  // choke point - see the hook's own doc comment.
  useChatScopedOpenStoreDualKeySeed(
    useToolOpenStore,
    identity,
    toolOpenDurableCache,
    toolOpenInitializedScopes,
  );
  useChatScopedOpenStoreDualKeySeed(
    useSubagentOpenStore,
    identity,
    subagentOpenDurableCache,
    subagentOpenInitializedScopes,
  );

  // Where the New line stands from the view. A mounted row answers by its
  // drawn line; one the list has not mounted, or does not hold, only by its
  // side. `null` while nothing can answer: no list, a box with no room, a
  // row with no position yet.
  const unreadLinePlacement = useCallback(
    (
      rowKey: string,
      target: CourierUnreadLine["target"],
    ): UnreadLineSide | "in-view" | null => {
      const list = chatTimelineRef.current;
      if (list === null) return null;
      const scrollNode = list.getScrollableNode();
      const view = scrollNode.getBoundingClientRect();
      // Under the message box nothing is in view, so a box it covers whole
      // has no in view to be off.
      const viewBottom = view.bottom - committedEndInsetRef.current;
      if (viewBottom <= view.top) return null;
      const index = rowIndexByKeyRef.current.get(rowKey);
      if (index === undefined) {
        const at = chatRowsRef.current.findIndex((row) => row.key === rowKey);
        if (at === -1)
          return unreadSideOutsideScreen(
            target,
            heldScreenRef.current?.demand,
            transcriptWindowRef.current,
          );
        return at < listStartRef.current ? "above" : "below";
      }
      const row = queryMountedChatRowRoot(scrollNode, rowKey);
      if (row === null) {
        const top = list.getState().positionAtIndex(index);
        if (typeof top !== "number" || !Number.isFinite(top)) return null;
        return top + listTopOffsetAdjustmentRef.current < scrollNode.scrollTop
          ? "above"
          : "below";
      }
      const line =
        row.querySelector<HTMLElement>("[data-unread-divider]") ?? row;
      const bounds = line.getBoundingClientRect();
      if (bounds.bottom <= view.top) return "above";
      if (bounds.top >= viewBottom) return "below";
      return "in-view";
    },
    [],
  );
  // Notes a provisional line's reply that is in view in a row below the line.
  const noteUnreadReplyInView = useCallback((): void => {
    if (!isUnreadReplyWatched() || unreadChipHeldRef.current) return;
    const list = chatTimelineRef.current;
    const line = unreadLineRef.current;
    if (list === null || line === null || line.target !== null) return;
    if (isUnreadLineSeen(line, chatRowsRef.current)) return;
    const rowKey = loadedUnreadReplyRowKey(line, chatRowsRef.current);
    if (rowKey === null || rowKey === line.rowKey) return;
    const scrollNode = list.getScrollableNode();
    const row = queryMountedChatRowRoot(scrollNode, rowKey);
    if (row === null) return;
    const view = scrollNode.getBoundingClientRect();
    const { top } = row.getBoundingClientRect();
    if (top < view.top || top >= view.bottom - committedEndInsetRef.current)
      return;
    const blockId = loadedReplyBlockId(line);
    unreadReplyPassedRef.current = blockId;
    if (unreadReplyOwedRef.current !== blockId) return;
    markUnreadLineSeen(line, chatRowsRef.current);
    unreadReplyOwedRef.current = null;
  }, [isUnreadReplyWatched]);
  const syncUnreadChip = useCallback((): void => {
    noteUnreadReplyInView();
    const line = unreadLineRef.current;
    const rows = chatRowsRef.current;
    if (
      line !== null &&
      unreadChipArmedRef.current &&
      isUnreadLineSeen(line, rows)
    ) {
      unreadChipArmedRef.current = false;
      if (line.target !== null) markUnreadLineSeen(line, rows);
    }
    if (line === null || !unreadChipArmedRef.current) {
      setUnreadChipSide(null);
      return;
    }
    const placement =
      unreadLinePlacement(line.rowKey, line.target) ??
      (line.target && line.target.ordinal !== null
        ? unreadLinePlacement(unplacedRowKey(line.target.ordinal), null)
        : null);
    if (placement === "in-view" && !unreadChipHeldRef.current) {
      // A heading or placeholder can show New while the reply is hidden.
      const revealed = rows.some(
        (row) =>
          row.key === line.rowKey &&
          row.kind === "hydrated" &&
          row.activity?.content.kind !== "head",
      );
      if (revealed) {
        unreadChipArmedRef.current = false;
        if (lineStandsAtReply(line, rows, unreadReplyPassedRef.current))
          markUnreadLineSeen(line, rows);
        else unreadReplyOwedRef.current = loadedReplyBlockId(line);
      }
    }
    setUnreadChipSide(placement === "in-view" ? null : placement);
  }, [noteUnreadReplyInView, unreadLinePlacement]);
  const scheduleUnreadChipSync = useAnimationFrameThrottle(
    useCallback(
      (_: undefined): void => {
        syncUnreadChip();
      },
      [syncUnreadChip],
    ),
  );

  // Recompute the free-scrolling save anchor (nearest human user
  // message to the reading line) from LegendList's own measured positions -
  // no DOM rect probing - coalesced to one read per frame.
  const scheduleActiveViewportUpdate = useAnimationFrameThrottle(
    useCallback(
      (atBottom: boolean): void => {
        if (atBottom) {
          // Same zero-human-row fallback as `viewportActiveUserMessageId`
          // (see its own doc comment) - an A2A-only transcript has no
          // candidate for the human-only gate, so at the tail the natural
          // role-agnostic anchor is simply the last row, any role.
          setScrolledActiveUserMessageIdIfChanged(
            selectActiveUserMessageId(renderedMessages, null, true) ??
              renderedMessages.at(-1)?.id ??
              null,
          );
          return;
        }
        const rawState = chatTimelineRef.current?.getState();
        if (rawState === undefined) return;
        // list.getState() does not expose headerSize/topOffsetAdjustment -
        // fold in the live measured value, same as the
        // save path's measurementSource below.
        const state = {
          ...rawState,
          topOffsetAdjustment: listTopOffsetAdjustmentRef.current,
        };
        const nextActiveUserMessageId = viewportActiveUserMessageId(
          state,
          listRows,
          renderedMessages,
        );
        if (nextActiveUserMessageId !== null) {
          setScrolledActiveUserMessageIdIfChanged(nextActiveUserMessageId);
        }
      },
      [listRows, renderedMessages, setScrolledActiveUserMessageIdIfChanged],
    ),
  );

  const recordVisibleScrollSnapshot = useCallback(
    (snapshot: Omit<SaveChatTabStateInput, "identity">): void => {
      lastVisibleScrollSnapshotRef.current = snapshot;
      conversationViewportRef.current?.onSnapshot?.(snapshot);
      lastVisibleCourierBodyInsetRef.current = captureCourierAnchorBodyInset({
        courierSkin,
        list: chatTimelineRef.current,
        mode: snapshot.mode,
        key: snapshot.anchorMessageId,
        outerOffset: snapshot.offset,
      });
    },
    [courierSkin],
  );

  // Must run SYNCHRONOUSLY inside the scroll event handler, never
  // rAF-throttled. A reader who scrolls then immediately switches away
  // hides the pane in the SAME tick the scroll event was dispatched - a
  // throttled capture scheduled for the next frame never runs before the
  // hide-time effect below reads the mirror, which would publish the
  // previous (stale) position instead of the new one.
  const captureLastVisibleScrollSnapshot = useCallback((): void => {
    const list = chatTimelineRef.current;
    // A concealed container reports a zero-height box; ignore so a
    // hidden-state read never clobbers the last known-good snapshot
    // (same guard `use-native-div-scroll-restoration.ts` uses).
    if (list === null || list.getScrollableNode().clientHeight === 0) {
      return;
    }
    const snapshot = captureLiveChatTabScrollSnapshot();
    if (snapshot !== null) {
      recordVisibleScrollSnapshot(snapshot);
    }
  }, [captureLiveChatTabScrollSnapshot, recordVisibleScrollSnapshot]);

  const handleScroll = useCallback((): void => {
    // Listener consolidation: drives the minimap's in-view highlighting
    // off THIS existing LegendList scroll callback instead of a second
    // scroll-listener lifecycle the minimap used to attach itself
    // (rAF-polling attach + native listener + detach). Called unconditionally,
    // ahead of the `visible` early-return below - the minimap's own previous
    // native listener never gated on this component's `visible` prop either,
    // and there is no reason a background/not-yet-selected tile's scroll
    // (e.g. a restore still settling on a tile never selected yet - a tile
    // hidden AFTER being visible has no settling restore, since the hide ends
    // it) should leave its in-view dots stale.
    minimapInViewRefreshRef.current();
    if (!visible) {
      const kept = keptConcealmentRef.current;
      if (kept !== null) kept.scrolled = true;
      return;
    }
    // A scroll can reach an edge of the slice without changing which rows
    // are visible, which is the other thing that checks it.
    checkRowSlice(false);
    const scrollNode = chatTimelineRef.current?.getScrollableNode();
    if (scrollNode !== undefined && scrollNode.clientHeight > 0) {
      const oldTop = lastVisibleScrollTopRef.current;
      const viewport = conversationViewportRef.current;
      if (
        viewport?.endOutsideRows &&
        oldTop !== null &&
        oldTop !== scrollNode.scrollTop &&
        timelineScrollModeRef.current === "free-scrolling" &&
        pendingScrollRequestLandingRef.current === null
      )
        viewport.onScrollDirection(
          scrollNode.scrollTop > oldTop,
          followLatchRef.current?.isScrollbarPressed() === true,
        );
      lastVisibleScrollTopRef.current = scrollNode.scrollTop;
    }
    scheduleActiveViewportUpdate(
      timelineScrollModeRef.current === "following-end",
    );
    captureLastVisibleScrollSnapshot();
    if (isUnreadReplyWatched()) scheduleUnreadChipSync(undefined);
  }, [
    captureLastVisibleScrollSnapshot,
    checkRowSlice,
    isUnreadReplyWatched,
    scheduleActiveViewportUpdate,
    scheduleUnreadChipSync,
    visible,
  ]);

  // Saved-position restore can continue after a slice re-seat or a failed jump.
  const restorePersistedTimelineLocationRef = useRef<
    (
      messageId: string,
      viewOffset: number,
      policy: PersistedTimelineRestorePolicy,
    ) => boolean
  >(() => false);

  const resumeSupersededRestore = useCallback((): boolean => {
    if (pendingScrollRequestLandingRef.current !== null) return false;
    if (
      !restorePersistencePendingRef.current ||
      pendingHydrationRestoreAnchorIdRef.current !== null
    ) {
      navigationRestoreRecoveryRef.current = null;
      return false;
    }

    if (navigationRestoreRecoveryRef.current?.ownedByRequest === true) {
      return true;
    }

    if (afterRowSliceCommitRef.current !== null) {
      // A newer continuation owns the slice. Retry after it has a chance
      // to take over the restore; its target can disappear before issue.
      restoreAfterRowSliceCommitRef.current =
        navigationRestoreRecoveryRef.current;
      return true;
    }

    const recovery = { blockingPins: null };
    navigationRestoreRecoveryRef.current = recovery;
    if (!wasSurfaceVisibleRef.current) return true;

    const rowKeys = chatRowsRef.current.map((row) => row.key);
    const replacement = projectedRestoreReplacement(
      identity,
      rowKeys,
      activityTargetsRef.current,
      transcriptWindowRef.current,
    );
    const saved = replacement ?? restoreChatTabState(identity, rowKeys);
    const retryCancelledPlacement = (): void =>
      resumeRestoreAfterCancellation(recovery);
    const stillOwnsRestore = (): boolean =>
      navigationRestoreRecoveryRef.current === recovery &&
      pendingScrollRequestLandingRef.current === null;
    const deferForPins = (): void => {
      if (navigationRestoreRecoveryRef.current === recovery) {
        // Keep the saved position protected while the pin owns this slice.
        navigationRestoreRecoveryRef.current = {
          blockingPins: fullscreenPinnedRowKeysRef.current,
        };
      }
    };
    const canFollowLatest = (): boolean =>
      stillOwnsRestore() &&
      restorePersistencePendingRef.current &&
      wasSurfaceVisibleRef.current;
    const followLatest = (): void => {
      if (!canFollowLatest()) return;
      const placeAtTail = (): void => {
        if (canFollowLatest()) scrollListToEnd(false, "saved-restore-failed");
      };
      const placement = revealChatEnd(
        "tail",
        placeAtTail,
        retryCancelledPlacement,
      );
      if (placement === "in-slice") placeAtTail();
      if (placement === "blocked") deferForPins();
    };
    if (
      saved.mode === "following-end" ||
      saved.anchorMessageId === null ||
      !restorePersistedTimelineLocationRef.current(
        saved.anchorMessageId,
        saved.offset,
        {
          reading:
            replacement === null &&
            saved.anchorMessageId ===
              restoreSourceSnapshotRef.current?.anchorMessageId
              ? (saved.readerAnchorReading ?? null)
              : null,
          isAborted: () => !stillOwnsRestore(),
          onValidated: () => {
            if (navigationRestoreRecoveryRef.current === recovery) {
              navigationRestoreRecoveryRef.current = null;
            }
          },
          onExhausted: followLatest,
          onBlocked: deferForPins,
          onSliceCancelled: retryCancelledPlacement,
          acceptEdgeClamp: true,
        },
      )
    ) {
      followLatest();
    }
    return true;
  }, [
    identity,
    resumeRestoreAfterCancellation,
    revealChatEnd,
    scrollListToEnd,
  ]);
  useLayoutEffect(() => {
    resumeSupersededRestoreRef.current = resumeSupersededRestore;
  }, [resumeSupersededRestore]);

  // Explicit navigation (find/minimap/deep-link/restoration) is programmatic,
  // not a gesture. It declares a free-scrolling destination before moving;
  // a landing at the strict bottom resumes follow through the latch's ordinary
  // strict-end report. Bare scrollTop direction is never used as intent
  // because MVCP and layout compensation produce the same browser signal.
  //
  // Settle/re-issue against the CURRENT geometry - an ANIMATED
  // long jump targets ESTIMATED heights; no mid-flight retargeting in the
  // installed LegendList.
  //
  // `afterSettle` runs once the ROW landing is accepted, so
  // a block-level `scrollIntoView` cannot fight the 1px row-top re-issue.
  // Find and `navigateToMessage` both request the inner reveal here.
  //
  // It settles on the list's own promise, never a `scrollend` race: a landing
  // that needs no scroll fires no `scrollend`, and the list can hold the
  // command behind its own readiness for longer than any fallback. The
  // navigation owns the view until its last command has run - completing
  // first would let that command land with nobody owning it.
  const issueFreeTimelineNavigation = useCallback(
    (
      location:
        | ChatTimelineNavigationLocation
        | {
            readonly index: 0;
            readonly viewOffset: number;
            readonly animated: boolean;
          },
      afterSettle: (() => void) | null,
      onCancelled: (() => void) | null,
    ): void => {
      const list = chatTimelineRef.current;
      const currentIndex = (): number | undefined => {
        // The fold and scroll-to-top actions target the first row by position.
        if (!("rowKey" in location)) return location.index;
        const index = rowIndexByKeyRef.current.get(location.rowKey);
        return index !== undefined &&
          listRowsRef.current[index]?.key === location.rowKey
          ? index
          : undefined;
      };
      const initialIndex = currentIndex();
      if (!list || initialIndex === undefined) {
        onCancelled?.();
        return;
      }
      activeNavigationSettleCleanupRef.current?.cancel();
      const generationAtIssue = anchorUserScrollGenerationRef.current;
      const inheritedRestore =
        restorePersistencePendingRef.current &&
        pendingHydrationRestoreAnchorIdRef.current === null
          ? { blockingPins: null }
          : null;
      navigationRestoreRecoveryRef.current = inheritedRestore;
      followLatchRef.current?.beginOwnedFreeNavigation();
      const imperativeScrollGeneration = beginImperativeScrollOperation(
        location.animated,
      );
      const scrollNode = list.getScrollableNode();
      const scrollTopBeforeFirstIssue = scrollNode.scrollTop;
      let maxScrollAtLastIssue: number | null = null;
      const targetClampsToTail = (
        index: number | undefined,
      ): { clamps: boolean; maxScroll: number; mounted: boolean } => {
        const maxScroll = Math.max(
          0,
          scrollNode.scrollHeight - scrollNode.clientHeight,
        );
        // The fold and scroll-to-top both target the head. Before rows
        // measure, the tail can also be at zero. Remembering it as the
        // destination would follow the replies as soon as they fill the list.
        if (
          !("rowKey" in location) ||
          index === undefined ||
          !isLaidOutScrollNode(scrollNode)
        ) {
          return { clamps: false, maxScroll, mounted: false };
        }
        const state = list.getState();
        const position = state.positionAtIndex(index);
        if (typeof position !== "number" || !Number.isFinite(position)) {
          return { clamps: false, maxScroll, mounted: false };
        }
        const target =
          position + listTopOffsetAdjustmentRef.current - location.viewOffset;
        return {
          clamps:
            target >= maxScroll - CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX,
          maxScroll,
          mounted: state.elementAtIndex(index) instanceof HTMLElement,
        };
      };
      const landedAtCurrentLocation = (): boolean => {
        if (!isLaidOutScrollNode(scrollNode)) return false;
        const index = currentIndex();
        if (index === undefined) return false;
        const state = list.getState();
        const maxScroll = Math.max(
          0,
          scrollNode.scrollHeight - scrollNode.clientHeight,
        );
        const position = state.positionAtIndex(index);
        if (typeof position !== "number" || !Number.isFinite(position)) {
          return false;
        }
        const target =
          position + listTopOffsetAdjustmentRef.current - location.viewOffset;
        const clampsToTail = target > maxScroll;
        // A minimap jump off the tail hands the row directly to a detached
        // reader. Its offset can still change during hydration, before the
        // latch can take an anchor. Find instead hands off to its own inner
        // reveal, and a jump clamped to the tail grants follow with no anchor.
        if (
          !clampsToTail &&
          "rowKey" in location &&
          afterSettle === null &&
          state.readerAnchorCaptureBlocked
        )
          return false;
        if (
          chatTimelineNavigationSettledAtLocation(
            {
              positionAtIndex: (rowIndex) => state.positionAtIndex(rowIndex),
              scroll: scrollNode.scrollTop,
              topOffsetAdjustment: listTopOffsetAdjustmentRef.current,
            },
            maxScroll,
            { index, viewOffset: location.viewOffset },
            CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX,
          )
        ) {
          return true;
        }
        // When a row in the last screenful clamps to the tail and streaming
        // grows `maxScroll` before the settle check, reaching the tail that
        // stood when the command was issued already landed it: the latch's
        // completion reconciles and catches up to the streaming tail instead
        // of burning non-animated retries against an active stream.
        return (
          clampsToTail &&
          maxScrollAtLastIssue !== null &&
          maxScroll >= maxScrollAtLastIssue &&
          scrollNode.scrollTop >=
            maxScrollAtLastIssue - CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX
        );
      };
      const initialTail = targetClampsToTail(initialIndex);
      let settledAtClampedTailBeforeIssue =
        initialTail.clamps &&
        initialTail.mounted &&
        scrollNode.scrollTop >=
          initialTail.maxScroll - CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX;
      const issue = (index: number, animated: boolean): Promise<void> => {
        const tail = targetClampsToTail(index);
        maxScrollAtLastIssue = tail.maxScroll;
        followLatchRef.current?.noteOwnedFreeNavigationTargetEnd(
          tail.clamps ? tail.maxScroll : null,
        );
        if (settledAtClampedTailBeforeIssue) {
          return list.scrollToEnd({ animated });
        }
        return list.scrollToIndex({
          index,
          animated,
          viewPosition: 0,
          viewOffset: location.viewOffset,
        });
      };
      let pendingScroll = issue(initialIndex, location.animated);
      const releaseSettle = claimNavigationSettle(() => pendingScroll);
      let lastSettleTimedOut = false;
      let cancelled = false;
      let completed = false;
      const notifyCancelled = (): void => {
        if (completed) return;
        completed = true;
        onCancelled?.();
      };
      const finishFreeNavigation = (): void => {
        if (completed) return;
        completed = true;
        if (navigationRestoreRecoveryRef.current === inheritedRestore) {
          navigationRestoreRecoveryRef.current = null;
        }
        releaseSettle();
        finishImperativeScrollOperation(imperativeScrollGeneration);
        followLatchRef.current?.completeOwnedFreeNavigation(undefined);
        afterSettle?.();
      };
      const cancelFreeNavigation = (): void => {
        releaseSettle();
        finishImperativeScrollOperation(imperativeScrollGeneration);
        followLatchRef.current?.cancelOwnedFreeNavigation();
        notifyCancelled();
      };
      const resumeIfStillOwned = (): void => {
        if (
          !cancelled &&
          inheritedRestore !== null &&
          navigationRestoreRecoveryRef.current === inheritedRestore
        ) {
          resumeSupersededRestore();
        }
      };
      const abandonFreeNavigation = (): void => {
        releaseSettle();
        notifyCancelled();
        if (cancelled || inheritedRestore === null) return;
        // Wait for the command to drain before taking over from a jump
        // aborted by a pointer preflight that did not move the reader.
        void pendingScroll.then(resumeIfStillOwned, resumeIfStillOwned);
      };
      const cancelSettle = settleChatTimelineNavigation({
        awaitSettle: (onSettle) =>
          awaitChatTimelineScrollPromiseSettle(
            () => pendingScroll,
            (timedOut) => {
              lastSettleTimedOut = timedOut;
              onSettle();
            },
            CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
            () => {
              const wasSettledAtTail = settledAtClampedTailBeforeIssue;
              settledAtClampedTailBeforeIssue = false;
              return (
                wasSettledAtTail &&
                scrollNode.scrollTop === scrollTopBeforeFirstIssue &&
                landedAtCurrentLocation()
              );
            },
          ),
        isAborted: () =>
          anchorUserScrollGenerationRef.current !== generationAtIssue,
        // No reader-departure detection here - a real gesture already bumps
        // the generation and is caught above.
        shouldYieldToReader: () => false,
        isStillSettling: () => false,
        validate: () => !lastSettleTimedOut && landedAtCurrentLocation(),
        reissue: () => {
          settledAtClampedTailBeforeIssue = false;
          const index = currentIndex();
          // A missing row cannot supersede the last command. Keep waiting
          // on its actual promise while the list may still run it.
          if (index === undefined) return;
          finishImperativeScrollOperation(imperativeScrollGeneration);
          pendingScroll = issue(index, false);
        },
        onSettledValid: () => {
          finishFreeNavigation();
          restorePersistencePendingRef.current = false;
        },
        onSettledInvalid: () => {
          const finishAfterAttempts = (landed: boolean): void => {
            // A message or card reveal requires a verified keyed landing.
            // The positional top/fold jump keeps its bounded settle policy.
            if (!landed && ("rowKey" in location || lastSettleTimedOut)) {
              cancelFreeNavigation();
              resumeIfStillOwned();
              return;
            }
            finishFreeNavigation();
            acceptExhaustedPersistedRestoreFallback(
              restorePersistencePendingRef,
              pendingMeasuredFreeRestoreRef,
            );
          };
          if (!lastSettleTimedOut) {
            finishAfterAttempts(false);
            return;
          }
          // The last command is still queued (a window that paints no
          // frames runs none of the list's readiness checks): wait for it to
          // run, or for a newer command to supersede it.
          const finishTrailing = (): void => {
            if (
              cancelled ||
              anchorUserScrollGenerationRef.current !== generationAtIssue
            ) {
              abandonFreeNavigation();
              return;
            }
            finishAfterAttempts(landedAtCurrentLocation());
          };
          void pendingScroll.then(finishTrailing, finishTrailing);
        },
        onAborted: abandonFreeNavigation,
        maxRetries: CHAT_TIMELINE_NAVIGATION_MAX_RETRIES,
      });
      // A cancelled navigation has no landing of its own to decide: it only
      // stops owning the view, which whatever cancelled it now decides.
      activeNavigationSettleCleanupRef.current = {
        owner: "navigation",
        cancel: (): void => {
          cancelled = true;
          cancelSettle();
          releaseSettle();
          followLatchRef.current?.cancelOwnedFreeNavigation();
          notifyCancelled();
        },
      };
    },
    [
      beginImperativeScrollOperation,
      claimNavigationSettle,
      finishImperativeScrollOperation,
      resumeSupersededRestore,
    ],
  );

  // No visible traversal is allowed: `animated` is an explicit
  // caller intent, not a hardcoded constant - minimap/deep-link navigation
  // (this function's other two callers below) are real (if programmatic)
  // user-triggered jumps, animated by design (manual-navigation
  // cancellation already treats them as navigations the
  // reader should perceive happening). Find does NOT go through this
  // function at all - `use-chat-find-controller.ts`'s own
  // `scrollToMessageForFind` independently builds its location with
  // `animated: false` already. The late-hydration
  // catch-up effect below is different from either: it is a RESTORE landing
  // where the transcript simply grew to finally contain a position already
  // decided at mount, not a fresh navigation the reader initiated - it must
  // reposition in a single frame like any other mount-time restore, never
  // visibly scroll/animate to get there.
  /**
   * Restoration is a measured convergence operation, not a one-shot index
   * guess. LegendList's mount bootstrap gives the first paint a useful seed;
   * this pass validates the exact row + pixel offset after measurements and
   * reissues the same semantic target, bounded, if geometry moved underneath
   * it. A reader gesture bumps the shared generation and wins immediately.
   *
   * `isAborted`/`onValidated`/`onExhausted` are caller-supplied
   * because the two callers below need different
   * failure policy: the reserve-convergence caller (below) accepts the
   * browser-clamped landing as its new fallback truth on exhaustion, while
   * the late-hydration catch-up caller must instead retain the original
   * coordinate and persistence gate so a later eligible retry can still
   * land it - only a validated success may resolve that one. `onValidated`
   * runs only after the shared success bookkeeping below.
   */
  const restorePersistedTimelineLocation = useCallback(
    (
      messageId: string,
      viewOffset: number,
      policy: PersistedTimelineRestorePolicy,
    ): boolean => {
      const { isAborted, onValidated, onExhausted, reading } = policy;
      const list = chatTimelineRef.current;
      const initialIndex = rowIndexByKeyRef.current.get(messageId);
      if (!list) return false;
      if (initialIndex === undefined) {
        // A row of the chat outside the list's slice: re-seat around it and
        // restore from there. Issued, as far as the caller is concerned.
        const placement = revealRowInSlice(
          messageId,
          () => {
            if (isAborted()) return;
            if (
              !restorePersistedTimelineLocationRef.current(
                messageId,
                viewOffset,
                policy,
              )
            ) {
              onExhausted();
            }
          },
          policy.onSliceCancelled ?? null,
        );
        if (placement === "blocked" && policy.onBlocked !== undefined) {
          policy.onBlocked();
          return true;
        }
        return placement === "revealing";
      }

      activeNavigationSettleCleanupRef.current?.cancel();
      const generationAtIssue = readerPositionGenerationRef.current;
      const scrollNode = list.getScrollableNode();
      const targetIndex = (): number | null =>
        rowIndexByKeyRef.current.get(messageId) ?? null;
      const restoringHandoff =
        coldHandoff === messageId &&
        pendingHydrationRestoreAnchorIdRef.current === messageId &&
        reading === null;
      // Keep the paragraph where it was read, or the newly loaded body
      // where it first appeared if the other view only had a placeholder.
      const targetViewOffset = (): number =>
        reading === null
          ? courierReplayViewOffset(
              list,
              messageId,
              viewOffset,
              policy.courierBodyInset ??
                (restoringHandoff ? handoffBodyRef.current?.insetPx : null),
            )
          : readingViewOffset(list, messageId, viewOffset, reading);
      const landedAtSavedLocation = (): boolean => {
        const index = targetIndex();
        if (index === null) return false;
        if (
          policy.acceptEdgeClamp === true &&
          !isLaidOutScrollNode(scrollNode)
        ) {
          return false;
        }
        const geometry = {
          positionAtIndex: (positionIndex: number) =>
            list.getState().positionAtIndex(positionIndex),
          scroll: scrollNode.scrollTop,
          topOffsetAdjustment: listTopOffsetAdjustmentRef.current,
        };
        const location = { index, viewOffset: targetViewOffset() };
        const epsilon = CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX;
        if (
          chatTimelineNavigationLandedAtLocation(geometry, location, epsilon)
        ) {
          return true;
        }
        return (
          policy.acceptEdgeClamp === true &&
          queryMountedChatRowRoot(scrollNode, messageId) !== null &&
          chatTimelineNavigationSettledAtLocation(
            geometry,
            Math.max(0, scrollNode.scrollHeight - scrollNode.clientHeight),
            location,
            epsilon,
          )
        );
      };
      // By row, not by a precomputed offset: the list then renders the saved
      // row and places it from its position when the command runs. A row
      // deep in a long reply would otherwise be targeted from that reply's
      // estimated height, clamp at an estimated end, and never render to be
      // measured.
      const issue = (index: number): Promise<void> => {
        noteRestoreIssued();
        return list.scrollToIndex({
          index,
          animated: false,
          viewPosition: 0,
          viewOffset: targetViewOffset(),
        });
      };

      let pendingRestoreScrollPromise = issue(initialIndex);
      const releaseSettle = claimNavigationSettle(
        () => pendingRestoreScrollPromise,
      );
      // New pages can move the message between two command completions.
      // The list writes the new positions to its containers' styles and
      // can recycle the target's container. Read the current one after
      // those writes, before paint, only while this restore owns the view.
      const correctHandoff = (): void => {
        if (
          readerPositionGenerationRef.current !== generationAtIssue ||
          pendingHydrationRestoreAnchorIdRef.current !== messageId ||
          !handoffBodyRef.current ||
          !isLaidOutScrollNode(scrollNode)
        )
          return;
        const state = list.getState();
        const index = state.indexByKey(messageId);
        const row: unknown =
          index === undefined ? null : state.elementAtIndex(index);
        if (!(row instanceof HTMLElement) || !scrollNode.contains(row)) return;
        const top =
          row.getBoundingClientRect().top -
          scrollNode.getBoundingClientRect().top;
        const delta = top - targetViewOffset();
        if (!Number.isFinite(delta) || Math.abs(delta) <= 0.5) return;
        const target = scrollNode.scrollTop + delta;
        moveChatTimelineScroller(scrollNode, target, () => {
          scrollNode.scrollTop = target;
        });
      };
      // Let the list finish accounting for its own write before correcting it.
      // Its last offset adjustment can come after all the style writes, and
      // waiting for native scroll would risk a paint and include reader input.
      let queued = false;
      const afterListMove = (): void => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          if (!queued) return;
          correctHandoff();
          queued = false;
        });
      };
      const observer = restoringHandoff
        ? new MutationObserver(correctHandoff)
        : null;
      if (observer) {
        observer.observe(scrollNode, {
          subtree: true,
          attributeFilter: ["style"],
        });
        scrollNode.addEventListener(
          CHAT_TIMELINE_SCROLLER_MOVED_EVENT,
          afterListMove,
        );
        // A page can restart the restore in the same commit that moved
        // the row. Disconnecting drops the previous observer's pending
        // records, and the new observer only sees subsequent writes.
        afterListMove();
      }
      const releaseRestore = (): void => {
        if (observer) {
          queued = false;
          observer.disconnect();
          scrollNode.removeEventListener(
            CHAT_TIMELINE_SCROLLER_MOVED_EVENT,
            afterListMove,
          );
        }
        releaseSettle();
      };
      const endRestore = (): void => {
        releaseRestore();
        followLatchRef.current?.noteRestoreEnded();
      };
      let lastRestoreSettleTimedOut = false;
      // The saved row's own position as of the PREVIOUS settle, for the
      // still-settling check below. A closure local, not a ref: it belongs to
      // this one restore, and a newer restore or navigation gets a fresh one
      // after superseding this loop through the cleanup above. `null` means no
      // settle has read it yet.
      let rowPositionAtPreviousSettle: number | null = null;
      const cancelSettle = settleChatTimelineNavigation({
        awaitSettle: (onSettle) =>
          awaitChatTimelineScrollPromiseSettle(
            () => pendingRestoreScrollPromise,
            (timedOut) => {
              lastRestoreSettleTimedOut = timedOut;
              onSettle();
            },
            CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
            null,
          ),
        // The caller's own predicate must run FIRST. A scrollbar
        // pointerdown bumps `readerPositionGenerationRef` and can go on to
        // scroll past this restore's issued target to true bottom - with
        // the generation check first, `||` short-circuits and the caller's
        // atomic frozen-target predicate (which performs the
        // pending-id/registry/gate clear as a side effect when it resolves)
        // never runs at all, leaving all three pieces armed after a
        // pointer-driven reach-the-edge.
        isAborted: () =>
          isAborted() ||
          readerPositionGenerationRef.current !== generationAtIssue,
        shouldYieldToReader: () => false,
        // The saved row's position is a sum over the rows ABOVE it, which
        // resolve from estimates to real heights over several commits, so it
        // keeps moving while the transcript measures - and the landing check
        // compares it against a `scrollTop` those same estimates produced.
        // Both sides then read one number and agree with each other wherever
        // it happens to point: observed on CI accepting the saved row at 4430
        // on a half-measured transcript that settled with the row at ~10250,
        // leaving the reader a screenful away with the row never mounted and
        // the restore reporting a valid landing. Require the position to have
        // HELD STILL since the previous settle before the landing check is
        // allowed to speak. Growth below the row - a streaming reply arriving
        // under the reader - cannot move a row above it, so it never defers
        // acceptance here.
        isStillSettling: () => {
          // A wait that EXPIRED never settled, so the position it would read
          // says nothing about whether the target is still moving - the
          // command behind it may not have run at all. An expiry is the
          // abnormal case the retry budget already exists for: leave it to
          // `validate`, which fails it, and to the budget, which bounds it.
          if (lastRestoreSettleTimedOut) return false;
          const index = targetIndex();
          if (index === null) return false;
          const livePosition = measureFreeRestoreGeometry(
            list,
            index,
          ).rowPosition;
          // The list withholds this reading for a row it has not measured, as
          // `null` or as nothing at all - `expectedTimelineScrollTop` guards
          // the same call the same way. An unknown reading says nothing about
          // whether the target moved, and subtracting it yields `NaN`, which
          // fails the comparison below and would be read as having HELD STILL:
          // the restore would then accept an unmeasured row, the very landing
          // this check exists to defer. Nor is it stored, or it would poison
          // the next comparison too. `typeof` rather than a `null` test, so a
          // withheld reading narrows out here instead of reaching the
          // arithmetic below typed as a number it is not.
          if (
            typeof livePosition !== "number" ||
            !Number.isFinite(livePosition)
          ) {
            return true;
          }
          const previousPosition = rowPositionAtPreviousSettle;
          rowPositionAtPreviousSettle = livePosition;
          if (previousPosition === null) {
            // The first settle has nothing to compare against, so it cannot
            // tell a landed restore from one whose target is still moving.
            // Re-issue once and judge the position against this reading.
            return true;
          }
          return (
            Math.abs(livePosition - previousPosition) >
            CHAT_TIMELINE_RESTORE_POSITION_HELD_EPSILON_PX
          );
        },
        validate: () => !lastRestoreSettleTimedOut && landedAtSavedLocation(),
        reissue: () => {
          const index = targetIndex();
          if (index !== null) {
            pendingRestoreScrollPromise = issue(index);
          }
        },
        onSettledValid: () => {
          releaseRestore();
          // This operation restores a persisted free-reading coordinate.
          // Publish that semantic result through the latch explicitly so a
          // temporary partial-transcript end report cannot remain the live
          // follow authority after the saved row has actually landed.
          setTimelineMode("free-scrolling", false);
          onValidated();
          // Positioning a placeholder (a part's owner, or the saved row drawn
          // cold) is only a bootstrap. Only the exact coordinate's validated
          // callback clears the hydration transaction.
          if (
            !holdsSavedCoordinate ||
            pendingHydrationRestoreAnchorIdRef.current === null
          ) {
            acceptExhaustedPersistedRestoreFallback(
              restorePersistencePendingRef,
              pendingMeasuredFreeRestoreRef,
            );
            followLatchRef.current?.noteRestoreLanded();
          } else {
            pendingMeasuredFreeRestoreRef.current = null;
          }
          // Warm the visibility-handoff mirror IMMEDIATELY on every
          // validated convergence (mount-time reserve, hydration catch-up,
          // and the visibility-replay below all route through here) rather
          // than waiting on the next native `scroll` event. Without this, a
          // rapid hide landing between "restoration just validated" and
          // "the next scroll-driven capture" would find the mirror still
          // unwarmed and fall back to the last-persisted value - harmless
          // (still never a jump to row 0), but not the freshest coherent
          // snapshot the acceptance criterion asks for.
          const settledSnapshot = captureLiveChatTabScrollSnapshot();
          if (settledSnapshot !== null) {
            recordVisibleScrollSnapshot(settledSnapshot);
          }
        },
        onSettledInvalid: () => {
          endRestore();
          onExhausted();
        },
        onAborted: endRestore,
        maxRetries: CHAT_TIMELINE_NAVIGATION_MAX_RETRIES,
      });
      activeNavigationSettleCleanupRef.current = {
        owner: "restore",
        cancel: (): void => {
          cancelSettle();
          endRestore();
        },
      };
      return true;
    },
    [
      captureLiveChatTabScrollSnapshot,
      claimNavigationSettle,
      coldHandoff,
      holdsSavedCoordinate,
      recordVisibleScrollSnapshot,
      revealRowInSlice,
      noteRestoreIssued,
      setTimelineMode,
    ],
  );
  useLayoutEffect(() => {
    restorePersistedTimelineLocationRef.current =
      restorePersistedTimelineLocation;
  }, [restorePersistedTimelineLocation]);
  // A saved position, restored by the row it names: its offset, and the
  // paragraph the reader was reading in it (`readingViewOffset`).
  const restoreSavedPosition = useCallback(
    (
      messageId: string,
      saved: SavedChatTabScrollState | null,
      policy: Omit<PersistedTimelineRestorePolicy, "reading">,
    ): boolean =>
      restorePersistedTimelineLocation(messageId, saved?.offset ?? 0, {
        ...policy,
        reading: saved?.readerAnchorReading ?? null,
      }),
    [restorePersistedTimelineLocation],
  );

  // A block can be one of several pieces of a turn, separated by a card.
  // Retry after disclosure or hydration before resolving its nested content.
  const resolveScrollTarget = useCallback(
    (request: PendingScrollRequestLanding) => {
      if (request.waitingForUnread) return null;
      const target = request.messageId;
      const address = request.unread?.blockId ?? request.blockId;
      const partKey = chatTimelineRowKeyForBlock(
        renderedMessagesRef.current,
        target,
        address,
        splitLongTurns,
      );
      const piece =
        address === null
          ? undefined
          : activityPiecesRef.current
              .get(partKey)
              ?.find((row) =>
                row.model.segments.some((segment) =>
                  segmentContainsBlockId(segment, address),
                ),
              );
      const rowKey = piece?.key ?? partKey;
      if (openFoldOverRow(target, rowKey)) return null;
      if (
        request.unread &&
        loadedUnreadKey(target, address, chatRowsRef.current, undefined) ===
          null
      )
        return null;
      return { target, address, piece, rowKey };
    },
    [openFoldOverRow, splitLongTurns],
  );

  const revealScrollTarget = useCallback(
    (request: PendingScrollRequestLanding) => {
      const resolved = resolveScrollTarget(request);
      if (resolved === null) return null;
      const { target, address, piece, rowKey } = resolved;
      // Hydration can reveal nested cards that were unknown at issue time.
      const owner = piece?.model.id ?? target;
      const requestedBlock = piece ? address : request.blockId;
      const containers = containersOfBlock(
        piece ? [piece.model] : renderedMessagesRef.current,
        owner,
        address,
        backgroundToolBlockIdsRef.current,
      );
      for (const container of containers) {
        if (container.kind === "subagent")
          useSubagentOpenStore
            .getState()
            .setOpen(instanceId, container.id, true);
        else activityGroupOpenStore.getState().setOpen(container.id, true);
      }
      const { messageId, blockId } = drawnChatBlock(
        renderedMessagesRef.current,
        {
          // A row whose sandboxes an earlier row's line took in may not be
          // drawn itself.
          messageId: rowDrawing(
            movedSandboxesRef.current,
            renderedMessagesRef.current,
            owner,
            requestedBlock,
          ),
          blockId: requestedBlock,
        },
      );
      return {
        messageId,
        // A boundary uses the block to open its conversation. Centering it
        // afterwards would move the New divider off its landing.
        blockId: request.kind === "message" ? blockId : null,
        fixedRowKey: piece || request.unread ? rowKey : null,
      };
    },
    [resolveScrollTarget, activityGroupOpenStore, instanceId],
  );

  /**
   * Lands a cross-tile / panel scroll request's row. Same semantic-key,
   * promise-settled, NON-animated mechanics as the reading-position restore
   * above, because that is the path already proven across unmeasured rows on
   * the windowed line: the row is placed where its position was computed
   * from, so the first frame is right by construction, and the re-issue loop
   * only absorbs the remeasurement of what just came into view. An ANIMATED
   * `scrollToIndex` targets estimated geometry for the whole flight and the
   * library never retargets mid-way, which is how a cold tile landed a
   * viewport short with nothing to correct it.
   *
   * Success is the HYDRATED target row mounted at the navigation offset - a
   * placeholder at the right pixel is still pending, since nothing can ring
   * or center inside it. The row's index is re-read on every issue and check
   * so a reindex mid-flight is followed rather than fought.
   *
   * Returns `false` when it could not issue at all (no list, or the row key
   * is not in the rendered index yet); the request then stays pending and the
   * `listRows` effect below re-attempts it. Navigation ownership and the
   * reader-gesture generation are the same as `navigateToMessage`'s.
   */
  const landScrollRequestRow = useCallback(
    (request: PendingScrollRequestLanding): boolean => {
      const { requestId } = request;
      const revealed = revealScrollTarget(request);
      if (revealed === null) return false;
      const { messageId, blockId, fixedRowKey } = revealed;
      const list = chatTimelineRef.current;
      const lookup = createLandingRowLookup(messageId, blockId, splitLongTurns);
      const landingRow = () => {
        if (fixedRowKey !== null) {
          return {
            rowKey: fixedRowKey,
            index: rowIndexByKeyRef.current.get(fixedRowKey),
          };
        }
        return lookup(renderedMessagesRef.current, rowIndexByKeyRef.current);
      };
      const { rowKey: initialKey, index: initialIndex } = landingRow();
      if (!list) return false;
      if (initialIndex === undefined) {
        // A row of the chat outside the list's slice: re-seat around it. The
        // request stays pending, and the `listRows` effect below lands it
        // once the list holds the row.
        if (revealRowInSlice(initialKey, () => undefined, null) === "revealing")
          glideSpentRequestIdRef.current = requestId;
        return false;
      }

      if (request.unread)
        releaseScreenForJump(
          screenOwner,
          identity,
          transcriptWindowRef.current,
          initialKey,
        );

      // Superseding an earlier landing of THIS request is a re-issue, not a
      // cancellation; any other active navigation is torn down as cancelled.
      reissuingScrollRequestIdRef.current = requestId;
      activeNavigationSettleCleanupRef.current?.cancel();
      reissuingScrollRequestIdRef.current = null;
      const inheritedRestore: NavigationRestoreRecovery | null =
        restorePersistencePendingRef.current &&
        pendingHydrationRestoreAnchorIdRef.current === null
          ? { blockingPins: null, ownedByRequest: true }
          : null;
      navigationRestoreRecoveryRef.current = inheritedRestore;
      const generationAtIssue = anchorUserScrollGenerationRef.current;
      followLatchRef.current?.beginOwnedFreeNavigation();
      const glide =
        request.glide &&
        motionEnabledRef.current &&
        glideSpentRequestIdRef.current !== requestId;
      if (glide) glideSpentRequestIdRef.current = requestId;
      // Not owned as an animated scroll even when it glides: a glide is
      // frame-driven and stops itself on the reader's gesture (`glideOver`),
      // so the gesture must not freeze it with a command of its own.
      const imperativeScrollGeneration = beginImperativeScrollOperation(false);
      const scrollNode = list.getScrollableNode();
      // The day heading and New can leave this reply before its landing
      // settles. Keep the body at the same position through a retry.
      let boundary: SavedCourierAnchorBodyInset | null = null;
      const pendingDay = dayHeadingMayMove(
        request,
        courierSkin,
        glide,
        listRowsRef.current[initialIndex - 1],
      );
      const viewOffset = (): number => {
        if (request.viewOffset !== undefined) return request.viewOffset;
        if (request.kind === "message") {
          const offset = CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX;
          if (!pendingDay) return offset;
          const row = queryMountedChatRowRoot(scrollNode, landingRow().rowKey);
          const heading = row?.querySelector("[data-courier-day-heading]");
          return offset - (heading?.getBoundingClientRect().height ?? 0);
        }
        const { rowKey } = landingRow();
        const row = queryMountedChatRowRoot(scrollNode, rowKey);
        const divider = row?.querySelector<HTMLElement>(
          "[data-unread-divider]",
        );
        if (!row || !divider) {
          return boundary?.key === rowKey
            ? courierReplayViewOffset(
                list,
                rowKey,
                boundary.outerOffset,
                boundary.insetPx,
              )
            : CHAT_TIMELINE_UNREAD_LINE_PEEK_PX;
        }
        const outerOffset =
          CHAT_TIMELINE_UNREAD_LINE_PEEK_PX +
          row.getBoundingClientRect().top -
          divider.getBoundingClientRect().top;
        // In Detailed the divider is always the first child, with no day
        // heading or folded lines. Its bottom is the content's new top.
        boundary = courierSkin
          ? captureCourierAnchorBodyInset({
              courierSkin,
              list,
              mode: "free-scrolling",
              key: rowKey,
              outerOffset,
            })
          : {
              key: rowKey,
              outerOffset: outerOffset + divider.getBoundingClientRect().height,
              insetPx: 0,
            };
        return outerOffset;
      };
      const targetIndex = (): number | null => landingRow().index ?? null;
      // Idempotent: the cleanup below runs `finish` again after a landing
      // that already settled, and ownership must be released exactly once.
      let landingFinished = false;
      const issueTarget = (index: number): number | null =>
        expectedTimelineScrollTop(
          list,
          index,
          viewOffset(),
          listTopOffsetAdjustmentRef.current,
        );
      let issuedTarget: number | null = null;
      const issue = (index: number): Promise<void> => {
        const target = issueTarget(index);
        issuedTarget = target;
        if (target === null) return Promise.resolve();
        return list.scrollToOffset({ offset: target, animated: false });
      };
      // Where a glide ends, read from the laid-out rows: the card centred
      // where `blockReveal` would leave it for a card quote, else the row's
      // landing. `null` while the row (or card) is not mounted, so a glide
      // never runs toward an estimate.
      const glideDestination = (): number | null => {
        const { rowKey, index } = landingRow();
        if (
          index === undefined ||
          queryMountedChatRowRoot(scrollNode, rowKey) === null
        )
          return null;
        return blockId !== null
          ? chatBlockCenteredScrollTop(
              scrollNode,
              messageId,
              blockId,
              rowIndexByKeyRef.current,
            )
          : issueTarget(index);
      };
      // The furthest a card's centre can be, on the reader's side `from`,
      // while only its row's position and size are known.
      const unmeasuredCardBound = (
        index: number,
        rowLanding: number,
        from: 1 | -1,
      ): number => {
        const rowTop = rowLanding + viewOffset();
        const half = scrollNode.clientHeight / 2;
        if (from === -1) return rowTop - half;
        const state = list.getState();
        const next = state.positionAtIndex(index + 1);
        const top = state.positionAtIndex(index);
        const span =
          state.sizeAtIndex(index) ??
          (typeof next === "number" && typeof top === "number"
            ? next - top
            : 0);
        return rowTop + span - half;
      };
      // A glide's landing, corrected in one frame: the same destination.
      const issueLanding = (index: number): Promise<void> => {
        const destination = glide ? glideDestination() : null;
        return destination === null
          ? issue(index)
          : list.scrollToOffset({ offset: destination, animated: false });
      };
      // Set once the settle loop re-issues the landing: a continuation of the
      // first command still waiting then neither writes nor glides.
      let glideSuperseded = false;
      const glideOver = (): boolean =>
        landingFinished ||
        glideSuperseded ||
        !motionEnabledRef.current ||
        anchorUserScrollGenerationRef.current !== generationAtIssue;
      // Each write is reported to the follow latch as it is made, so a
      // reader's scroll that ends the glide is measured from where the glide
      // left the view, not from a report of the glide arriving after it.
      const writeView = (offset: number): void => {
        scrollNode.scrollTop = offset;
        followLatchRef.current?.observeLiveGeometry();
      };
      const runGlide = (): Promise<void> =>
        glideScrollNode({
          node: scrollNode,
          destination: glideDestination,
          over: glideOver,
          write: writeView,
        });
      // The first command only; every re-issue after it corrects in one
      // frame, as a landing that does not glide always does.
      const issueGlide = (index: number): Promise<void> => {
        const viewport = scrollNode.clientHeight;
        const destination = glideDestination();
        if (
          destination !== null &&
          Math.abs(destination - scrollNode.scrollTop) <=
            QUOTE_GLIDE_NEAR_VIEWPORTS * viewport
        ) {
          return runGlide();
        }
        const rowLanding = issueTarget(index);
        if (rowLanding === null) return issue(index);
        // The side the reader comes from: below an older message, judged
        // against the laid-out destination when there is one (a tall row's
        // card can sit on the other side of its row's top).
        const from = sideOf(scrollNode.scrollTop - (destination ?? rowLanding));
        // Unmeasured, a card's centre is only known to lie within its row:
        // the step is taken from the row's far edge on the reader's side, so
        // once it is measured the view is never past it.
        const estimate =
          destination ??
          (blockId === null
            ? rowLanding
            : unmeasuredCardBound(index, rowLanding, from));
        const approachTo = (to: number): number =>
          Math.min(
            Math.max(0, to + from * QUOTE_GLIDE_APPROACH_VIEWPORTS * viewport),
            Math.max(0, scrollNode.scrollHeight - viewport),
          );
        return list
          .scrollToOffset({ offset: approachTo(estimate), animated: false })
          .then(() =>
            awaitSteadyValue(
              glideDestination,
              glideOver,
              QUOTE_GLIDE_MEASURE_MAX_FRAMES,
            ),
          )
          .then(() => {
            if (glideOver()) return undefined;
            const measured = glideDestination();
            // Still not laid out: no glide at all, the landing is made in
            // one frame as without one, at the row's index now. A row the
            // transcript no longer holds is left to the settle loop.
            if (measured === null) {
              const current = targetIndex();
              return current === null ? undefined : issue(current);
            }
            // Placed again only when the step's estimate left the view on the
            // wrong side of the measured destination, so the glide always
            // moves the way the reader is going.
            if ((scrollNode.scrollTop - measured) * from <= 0)
              writeView(approachTo(measured));
            return runGlide();
          });
      };
      const landedOnHydratedRow = (): boolean => {
        const { rowKey, index } = landingRow();
        if (index === undefined) return false;
        if (
          !chatTimelineNavigationLandedAtLocation(
            {
              positionAtIndex: (positionIndex) =>
                list.getState().positionAtIndex(positionIndex),
              scroll: scrollNode.scrollTop,
              topOffsetAdjustment: listTopOffsetAdjustmentRef.current,
            },
            { index, viewOffset: viewOffset() },
            CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX,
          )
        ) {
          return false;
        }
        return queryMountedChatRowRoot(scrollNode, rowKey) !== null;
      };

      const landedOnGlideBlock = (): boolean => {
        const landing = glide && blockId !== null ? glideDestination() : null;
        return (
          landing !== null &&
          Math.abs(scrollNode.scrollTop - landing) <=
            CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX
        );
      };
      let pendingScrollPromise = glide
        ? issueGlide(initialIndex)
        : issue(initialIndex);
      const releaseSettle = claimNavigationSettle(() => pendingScrollPromise);
      // Removes the reader-input listeners of a gliding landing.
      let stopWatchingReader: (() => void) | null = null;
      let dividerObserver: ResizeObserver | undefined;
      const finish = (reconcileFollow: boolean): boolean => {
        if (landingFinished) return false;
        landingFinished = true;
        dividerObserver?.disconnect();
        stopWatchingReader?.();
        releaseSettle();
        finishImperativeScrollOperation(imperativeScrollGeneration);
        if (reconcileFollow) {
          // The New line lands below an ordinary jump. Reading at the usual
          // offset can anchor a skill summary that folds into the next page.
          followLatchRef.current?.completeOwnedFreeNavigation(
            request.kind === "boundary"
              ? CHAT_TIMELINE_UNREAD_LINE_PEEK_PX + 1
              : undefined,
          );
        } else followLatchRef.current?.cancelOwnedFreeNavigation();
        // A landing at the end follows it, and one the reader's press cuts
        // short follows as before. At a request the chat does neither.
        if (isAtRequest()) setTimelineMode("free-scrolling", false);
        return true;
      };
      const acceptLanding = (): void => {
        finish(true);
        if (navigationRestoreRecoveryRef.current === inheritedRestore) {
          navigationRestoreRecoveryRef.current = null;
        }
      };
      const cancelLanding = (
        reportCancellation: boolean,
        reconcileFollow: boolean,
      ): void => {
        if (!finish(reconcileFollow)) return;
        if (reportCancellation) settleScrollRequest(requestId, "cancelled");
        if (inheritedRestore === null) return;
        // The wait may abort before the actual list command settles.
        const handBack = (): void => {
          if (navigationRestoreRecoveryRef.current !== inheritedRestore) return;
          const recovery = { blockingPins: null };
          navigationRestoreRecoveryRef.current = recovery;
          resumeRestoreAfterCancellation(recovery);
        };
        void pendingScrollPromise.then(handBack, handBack);
      };
      // Retargeting New shares the first command's wait. Even a divider
      // that keeps moving must eventually use the bounded retry path.
      const retargetUntil =
        performance.now() + CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS;
      let waitMs = CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS;
      let lastSettleTimedOut = false;
      const cancelLandingLoop = settleChatTimelineNavigation({
        awaitSettle: (onSettle) =>
          awaitChatTimelineScrollPromiseSettle(
            () => pendingScrollPromise,
            (timedOut) => {
              lastSettleTimedOut = timedOut;
              onSettle();
            },
            waitMs,
            null,
          ),
        isAborted: () =>
          anchorUserScrollGenerationRef.current !== generationAtIssue,
        shouldYieldToReader: () => false,
        isStillSettling: () => {
          if (request.source !== "new-line") return false;
          waitMs = CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS;
          const remaining = retargetUntil - performance.now();
          if (lastSettleTimedOut || issuedTarget === null || remaining <= 0)
            return false;
          const index = targetIndex();
          const target = index === null ? null : issueTarget(index);
          // A changed heading or a measured neighbour can move the divider
          // between issue and validation. A miss at the old offset says
          // nothing about whether the new offset is reachable.
          if (
            target === null ||
            Math.abs(target - issuedTarget) <=
              CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX ||
            Math.abs(target - scrollNode.scrollTop) <=
              CHAT_TIMELINE_NAVIGATION_LANDING_EPSILON_PX
          )
            return false;
          waitMs = remaining;
          return true;
        },
        validate: () =>
          !lastSettleTimedOut &&
          // A reindexed reply can be aligned against the old row sizes.
          // Hand it to the reader only when the list can take its anchor.
          (request.source !== "new-line" ||
            !list.getState().readerAnchorCaptureBlocked) &&
          (landedOnHydratedRow() || landedOnGlideBlock()),
        reissue: () => {
          glideSuperseded = true;
          const index = targetIndex();
          if (index !== null) pendingScrollPromise = issueLanding(index);
        },
        onSettledValid: () => {
          acceptLanding();
          restorePersistencePendingRef.current = false;
          // Re-arm from the real landing so the 3s is measured from when the
          // reader can actually see the target; an already-in-view row
          // rang at issue and simply keeps ringing.
          if (request.kind === "message")
            showNavigationHighlight(messageId, blockId);
          // A glide that already left the card centred needs no reveal: the
          // card would otherwise move once more after the glide.
          if (blockId !== null && !landedOnGlideBlock()) {
            // Inner card centering only after the row landing is done: a
            // `scrollIntoView` during the settle window would fail the 1px
            // row-top check and be snapped back to the turn header.
            blockReveal.requestReveal(
              messageId,
              blockId,
              request.jump?.takenBack,
            );
          }
          settleScrollRequest(requestId, "landed");
        },
        onSettledInvalid: () => {
          acceptExhaustedPersistedRestoreFallback(
            restorePersistencePendingRef,
            pendingMeasuredFreeRestoreRef,
          );
          // The offset can be unreachable - a transcript shorter than the
          // viewport, or a target in the last screenful - while the row is
          // nonetheless mounted where the browser clamped. That is a landing
          // the reader can see, so it still rings and reveals its card.
          // Overscan can keep a row mounted far outside the viewport.
          const { rowKey, index } = landingRow();
          const row =
            index === undefined
              ? null
              : queryMountedChatRowRoot(scrollNode, rowKey);
          const viewport = scrollNode.getBoundingClientRect();
          const bounds = row?.getBoundingClientRect();
          if (
            bounds !== undefined &&
            Math.max(bounds.top, viewport.top) <
              Math.min(
                bounds.bottom,
                viewport.bottom - committedEndInsetRef.current,
              ) &&
            Math.max(bounds.left, viewport.left) <
              Math.min(bounds.right, viewport.right)
          ) {
            acceptLanding();
            if (request.kind === "message")
              showNavigationHighlight(messageId, blockId);
            if (blockId !== null) {
              blockReveal.requestReveal(
                messageId,
                blockId,
                request.jump?.takenBack,
              );
            }
            settleScrollRequest(requestId, "landed");
            return;
          }
          finish(false);
          if (navigationRestoreRecoveryRef.current === inheritedRestore) {
            navigationRestoreRecoveryRef.current = null;
          }
          settleScrollRequest(requestId, "exhausted");
        },
        onAborted: () => cancelLanding(true, false),
        maxRetries: CHAT_TIMELINE_NAVIGATION_MAX_RETRIES,
      });
      if (glide) {
        // The reader's own input in the list ends a glide before anything
        // else hears it: no glide frame writes over their scroll (a write
        // stops the browser's smooth wheel scroll short), and the landing
        // gives the view back first, without reconciling follow against it,
        // so a scroll to the end mid-glide follows again.
        const endForReader = (): void => {
          cancelLandingLoop();
          cancelLanding(true, false);
        };
        endGlideForReaderRef.current = endForReader;
        const stopWatching = watchReaderInput(scrollNode, endForReader);
        stopWatchingReader = (): void => {
          stopWatching();
          if (endGlideForReaderRef.current === endForReader)
            endGlideForReaderRef.current = null;
        };
      }
      // Another navigation (`scrollToEnd`, find, a restore, unmount) tears
      // this landing down through the shared cleanup without bumping the
      // reader generation, so `isAborted` never sees it. Report `cancelled`
      // from here instead - otherwise the request stays pending, a later
      // hidden→visible transition re-issues the stale landing over the tail,
      // and the tile keeps the target row's hydration hold until its TTL.
      activeNavigationSettleCleanupRef.current = {
        owner: "request",
        // A cold row first reveals its day heading when it mounts. The
        // heading or divider can then leave when adjacent rows arrive.
        // Use the actual inset at each layout, before the next paint.
        onDividerLayout: (key, mounted) => {
          if (
            landingFinished ||
            (request.source !== "new-line" && !pendingDay) ||
            anchorUserScrollGenerationRef.current !== generationAtIssue ||
            (boundary !== null && boundary.key !== key)
          )
            return;
          const { rowKey, index } = landingRow();
          if (rowKey !== key || index === undefined) return;
          if (pendingDay) measureDividerRow(list, key);
          // Measuring the neighbours can move the list again after React
          // layout. Only watch this jump's row until navigation settles.
          if (mounted && courierSkin) {
            dividerObserver?.disconnect();
            dividerObserver = new ResizeObserver(() => {
              if (
                !landingFinished &&
                anchorUserScrollGenerationRef.current === generationAtIssue &&
                !landedOnHydratedRow()
              ) {
                const current = targetIndex();
                if (current !== null) pendingScrollPromise = issue(current);
              }
            });
            dividerObserver.observe(mounted);
          }
          pendingScrollPromise = issue(index);
        },
        cancel: (): void => {
          cancelLandingLoop();
          // An explicit teardown reconciles against the viewport it owns,
          // including the zeroed position of a collapsed hide.
          cancelLanding(
            reissuingScrollRequestIdRef.current !== requestId,
            true,
          );
        },
      };
      return true;
    },
    [
      revealScrollTarget,
      beginImperativeScrollOperation,
      blockReveal,
      courierSkin,
      claimNavigationSettle,
      finishImperativeScrollOperation,
      identity,
      isAtRequest,
      resumeRestoreAfterCancellation,
      revealRowInSlice,
      screenOwner,
      setTimelineMode,
      settleScrollRequest,
      showNavigationHighlight,
      splitLongTurns,
    ],
  );

  // A failed measurement leaves the reader at the clamped position.
  // A placeholder still owes its exact coordinate when the body arrives.
  const acceptFailedRestoreLanding = useCallback((): void => {
    resolvePendingRestoreEndLandingRef.current = null;
    restorePersistencePendingRef.current =
      holdsSavedCoordinate &&
      pendingHydrationRestoreAnchorIdRef.current !== null;
    pendingMeasuredFreeRestoreRef.current = null;
    reconcileInvalidTimelineLanding();
  }, [holdsSavedCoordinate, reconcileInvalidTimelineLanding]);

  useLayoutEffect(() => {
    const pending = pendingMeasuredFreeRestoreRef.current;
    if (pending === null) return;
    if (timelineScrollModeRef.current !== "free-scrolling") return;

    // Freeze the target and the content/geometry fingerprint actually
    // issued below - `isAborted` must compare against THESE frozen values,
    // never recompute them, or automatic content/layout movement during
    // settle (append, in-place growth, reorder) could be misread as reader
    // motion: recomputing from the LATEST list state would follow that same
    // movement and always agree with wherever the geometry currently sits.
    const list = chatTimelineRef.current;
    const issuedIndex = rowIndexByKeyRef.current.get(pending.messageId);
    const issuedTarget: IssuedFreeRestoreTarget = {
      targetScrollTop:
        list === null || issuedIndex === undefined
          ? null
          : expectedTimelineScrollTop(
              list,
              issuedIndex,
              readingViewOffset(
                list,
                pending.messageId,
                restoredTabState.offset,
                restoredTabState.readerAnchorReading ?? null,
              ),
              listTopOffsetAdjustmentRef.current,
            ),
      rows: listRowsRef.current,
      geometry: measureFreeRestoreGeometry(list, issuedIndex),
    };
    const resolvePendingEndLanding = (): boolean => {
      const isPastTarget = isDemonstrablyPastIssuedFreeRestoreTarget(
        issuedTarget,
        listRowsRef.current,
        measureFreeRestoreGeometry(chatTimelineRef.current, issuedIndex),
      );
      if (isPastTarget) {
        pendingHydrationRestoreAnchorIdRef.current = null;
        forgetPendingHydrationRestore(identity);
        restorePersistencePendingRef.current = false;
      }
      return isPastTarget;
    };
    resolvePendingRestoreEndLandingRef.current = resolvePendingEndLanding;

    // `initialScrollIndex` is only an estimate-driven first-paint bootstrap.
    // The React commit that mounts restored reserve geometry owns the final
    // measured landing synchronously; correctness cannot depend on rAF, which
    // is legitimately paused for background/unfocused Electron renderers.
    const issued = restoreSavedPosition(pending.messageId, restoredTabState, {
      isAborted: () => {
        // A scrollbar/manual strict-end landing can be observed by the
        // restoration settle before the browser publishes its native scroll
        // event. Reconcile that fresh DOM geometry through the latch (the
        // sole authority) before deciding whether the restore still owns the
        // viewport.
        followLatchRef.current?.observeLiveGeometry();
        if (timelineScrollModeRef.current === "free-scrolling") return false;
        // `settleChatTimelineNavigation`'s own abort path (`if
        // (input.isAborted()) return;`) calls neither `onSettledValid`
        // nor `onSettledInvalid`, so nothing else would ever release the
        // persistence gate for this mount if a saved free-scrolling
        // restore was still converging when the timeline reported
        // following-end - every later scroll-mirror capture and the
        // eventual unmount save would silently no-op forever
        // (`captureLiveChatTabScrollSnapshot`'s own gate check), leaving
        // a stale free-scrolling cache entry across the next same-pane
        // remount. But hydration-transaction (chat-messages.test.tsx
        // "close-before-hydration"/"bare pointerdown... before
        // hydration") needs the OPPOSITE outcome for a tail-only partial
        // snapshot, whose clamped restore target IS the current tail -
        // that landing reports following-end purely because not enough
        // content has hydrated yet, not because the reader moved
        // anywhere, and must NOT release the gate (a later remount still
        // needs the ORIGINAL saved row, not this transient tail).
        // `isDemonstrablyPastIssuedFreeRestoreTarget` distinguishes the
        // two against the frozen `issuedTarget` above, not a recomputed
        // one.
        const isPastTarget = resolvePendingEndLanding();
        if (isPastTarget) {
          // Atomic reader-supersession: resolve the WHOLE pending
          // hydration transaction as one transition, not just the
          // persistence gate. A missing raw coordinate also lives in the
          // module-level pending registry (`pendingHydrationRestoreByTabKey`),
          // which a same-instance remount's `rawSavedTabState` initializer
          // prefers over the ordinary cache, and which the hydration-retry
          // effect below still watches. Leaving either armed after a
          // proven reader move would let a later arrival of the formerly
          // missing row yank the reader back off the bottom they
          // deliberately reached, or let a permanent close before that
          // arrival re-commit the stale coordinate to durable storage.
          pendingHydrationRestoreAnchorIdRef.current = null;
          forgetPendingHydrationRestore(identity);
          restorePersistencePendingRef.current = false;
        }
        resolvePendingRestoreEndLandingRef.current = null;
        pendingMeasuredFreeRestoreRef.current = null;
        return true;
      },
      onValidated: () => {
        resolvePendingRestoreEndLandingRef.current = null;
      },
      onExhausted: acceptFailedRestoreLanding,
      onSliceCancelled: acceptFailedRestoreLanding,
    });
    if (!issued) {
      acceptFailedRestoreLanding();
      return;
    }
    // The frozen target belongs to this loop. A loop that replaces it (the
    // hydration catch-up, a visibility replay, a navigation) is not judged
    // against it: a strict bottom resolved against this target would cancel
    // that loop instead.
    const settleCleanup = activeNavigationSettleCleanupRef.current;
    if (settleCleanup !== null) {
      activeNavigationSettleCleanupRef.current = {
        owner: settleCleanup.owner,
        cancel: (): void => {
          settleCleanup.cancel();
          if (
            resolvePendingRestoreEndLandingRef.current ===
            resolvePendingEndLanding
          ) {
            resolvePendingRestoreEndLandingRef.current = null;
            pendingMeasuredFreeRestoreRef.current = null;
          }
        },
      };
    }
  }, [
    acceptFailedRestoreLanding,
    identity,
    restoredTabState,
    restoreSavedPosition,
  ]);

  // `ChatMessages` stays mounted while its top-level task/epic pane hides
  // (`TopLevelTabHost`'s keep-alive). A same-pane inner chat-tab switch now
  // takes THIS path too (pane chat retention);
  // the mount-time path above is reached only by a real remount -
  // retention-cap or top-level eviction, a close, or a hosted-eligibility
  // flip. A hide eventually zeroes this tile's measured geometry
  // (`PaneVisibilityContext`'s own doc comment: "size-measuring surfaces...
  // read a 0x0 box while hidden"), so this effect never TRUSTS a live DOM
  // read on the transition - it publishes through the SAME
  // chat-tab-state-cache/restoration seam mount-time restore uses, not a
  // second store or a new automatic-scroll policy. On show, re-deriving via
  // `restoreChatTabState` (not the frozen mount-time `restoredTabState`)
  // picks up the SAME clamp-to-surviving-neighbor/natural-clamp fallback a
  // destructive mutation while hidden already gets on an ordinary remount.
  // Ends the navigation settle loop a hide leaves behind. Only a hide that
  // COLLAPSED the box makes that loop unfinishable, so only that hide calls
  // this: the collapse zeroes this tile's measured geometry, every further
  // settle reads a viewport that cannot answer, and a re-issue the loop makes
  // from a continuation resolving after the hide writes the saved position back
  // onto a concealed node - over the reset a collapsing tab host just
  // performed. A box that survives concealment keeps measuring, so its loop is
  // left to finish. For the collapsed hide the
  // show branch is then the only placement a hidden tile takes, and it
  // re-derives the anchor from the state cache rather than from wherever this
  // loop had reached - which is also what gives a row destroyed while hidden
  // its clamp-to-neighbour fallback.
  //
  // Skips a loop a cross-tile scroll request owns, because cancelling that one
  // reports the request `cancelled` (`landScrollRequestRow` registers it so)
  // while it is still live. `suspendScrollRequestLandingForCollapse` below is
  // what a collapsed hide uses for that loop instead: it parks the landing
  // without reporting any outcome, so the request stays the live intent.
  //
  // The test is the registered OWNER, never whether a request is pending: a
  // request whose row is not in the rendered index yet is pending with no loop
  // of its own, so a hide reading pending-ness would leave the restore running,
  // which is the bug this helper exists to prevent.
  //
  // A named callback rather than the guard inline, because inlining it puts the
  // effect below at `eslint(complexity)` 17 against a cap of 16. The show branch
  // does not share it: a pending request there is not a no-op, it re-issues
  // against the now-measurable geometry first.
  const endNavigationSettleForConcealment = useCallback((): void => {
    const active = activeNavigationSettleCleanupRef.current;
    if (active === null || active.owner === "request") return;
    if (
      active.owner === "navigation" &&
      inFlightNavigationSettleRef.current !== null &&
      restorePersistencePendingRef.current &&
      pendingHydrationRestoreAnchorIdRef.current === null
    ) {
      navigationRestoreRecoveryRef.current = { blockingPins: null };
    }
    active.cancel();
    activeNavigationSettleCleanupRef.current = null;
  }, []);
  /**
   * Set by THIS tile's own hide, and only when that hide collapsed the box;
   * cleared at its show. A request arriving while the tile is concealed reads
   * it to decide whether its landing may be issued at all.
   *
   * Recorded rather than derived. `concealedScrollGeometryRef.current === null`
   * would read the same for a collapsed hide and for a tile that was simply
   * MOUNTED hidden - null is also that ref's initial value - and a
   * mounted-hidden tile has no last visible `scrollTop` for the predicate to
   * judge against. So a tile that never ran a hide keeps the unsuspended
   * behaviour, and so does one whose hide left the box measurable.
   */
  const concealedWithCollapsedBoxRef = useRef(false);
  // A pending request gets first use of the newly visible list. If it
  // cannot issue, remember the interrupted restore until it lands or retires.
  const resumeRequestOnShow = useEffectEvent(
    (wasCollapsed: boolean): boolean => {
      const pending = pendingScrollRequestLandingRef.current;
      if (pending === null) return false;
      // The reader was not watching it set out. Resume without a glide and
      // let the row-change effect retry if the target is still missing.
      const resumed: PendingScrollRequestLanding =
        pending.state === "suspended"
          ? { ...pending, glide: false, state: "pending" }
          : pending;
      pendingScrollRequestLandingRef.current = resumed;
      if (landScrollRequestRow(resumed)) {
        scrollRequestLandingIssuedRef.current = resumed.requestId;
      } else if (wasCollapsed && restorePersistencePendingRef.current) {
        navigationRestoreRecoveryRef.current = { blockingPins: null };
      }
      return true;
    },
  );
  // Parks a cross-tile scroll request's landing across a hide that COLLAPSED
  // the box. Only that hide: a box which survives concealment keeps measuring,
  // so its landing settles while hidden - invisibly, and finished before the
  // show - and parking it instead would move that placement in front of the
  // reader on show, where concealment had taken none.
  //
  // Left to run against a collapsed box, the loop keeps writing onto a
  // zero-sized node and, worse, can reach a TERMINAL outcome there: it reports
  // `landed`, the terminal callback clears the pending landing, and the show's
  // re-issue branch is then unreachable - the reader's navigation is consumed
  // by a viewport that could not answer. A truly zero-sized box spends the
  // retry budget to `exhausted` and consumes it the same way.
  //
  // So the loop is torn down WITHOUT reporting an outcome, through the same
  // `reissuingScrollRequestIdRef` escape the cleanup already honours for a
  // landing that supersedes itself. The request stays pending, marked
  // `suspended`, and the show branch re-issues it against geometry that can
  // answer. `scrollRequestLandingIssuedRef` is cleared with it so that if the
  // show's own re-issue still cannot find the row, the `listRows` re-attempt
  // owns it again rather than treating it as already issued.
  const suspendScrollRequestLandingForCollapse = useCallback((): void => {
    const pending = pendingScrollRequestLandingRef.current;
    if (pending === null || pending.state === "suspended") return;
    pendingScrollRequestLandingRef.current = {
      ...pending,
      state: "suspended",
    };
    const issued = scrollRequestLandingIssuedRef.current === pending.requestId;
    scrollRequestLandingIssuedRef.current = null;
    // Parking the landing is unconditional; tearing a loop down is not. A
    // request whose row was never in the rendered index is pending with no
    // loop of its own, and a loop another owner holds is not this request's to
    // end - `endNavigationSettleForConcealment` has already dealt with that
    // one.
    const active = activeNavigationSettleCleanupRef.current;
    if (!issued || active?.owner !== "request") return;
    reissuingScrollRequestIdRef.current = pending.requestId;
    active.cancel();
    reissuingScrollRequestIdRef.current = null;
    if (activeNavigationSettleCleanupRef.current === active) {
      activeNavigationSettleCleanupRef.current = null;
      chatTimelineRef.current?.cancelPendingScroll();
    }
  }, []);
  // Ahead of the show replay below, which may restore the view: the latch
  // must already know the tile is shown.
  useLayoutEffect(() => {
    followLatchRef.current?.setConcealed(!visible);
  }, [visible]);
  // What a hide records for its show. A list in a kept box that has an area
  // answers from what it already knows rather than from the node: the box is
  // not collapsing, so the node would answer the same at the cost of laying
  // the document out. It is `null` exactly where the node read is - a free
  // reader with no reported position - and otherwise opens the kept
  // concealment. A box that may collapse or is already 0x0, or a transcript
  // with no list (an empty chat draws none), is read as before.
  const concealScrollGeometry =
    useCallback((): ConcealedScrollGeometry | null => {
      if (
        keptBoxHasArea === null ||
        !keptBoxHasArea() ||
        chatTimelineRef.current === null
      ) {
        return readIntactConcealedGeometry(
          chatTimelineRef.current?.getScrollableNode(),
          lastVisibleScrollTopRef.current,
        );
      }
      const follows = timelineScrollModeRef.current === "following-end";
      const scrollTop = lastVisibleScrollTopRef.current;
      if (!follows && scrollTop === null) return null;
      keptConcealmentRef.current = { follows, scrolled: false };
      return { scrollTop };
    }, [keptBoxHasArea]);
  // Closes the kept concealment at a show, answering - without laying the
  // document out - what the live check would: whether the list is where the
  // reader left it. `scrollTop` moves only with a scroll report, so a list
  // that saw none since the hide is where it was hidden; one that did - new
  // rows followed, an animated jump still landing, a resize corrected - takes
  // the live check, and so does one whose navigation is still landing - its
  // next report may not have come yet. A follower must also still follow with
  // nothing holding its correction back, so the latch keeps it at the end once
  // it is shown, and the mode it was hidden in must be the one its saved
  // position replays.
  const closeKeptConcealment = useCallback((): boolean => {
    const kept = keptConcealmentRef.current;
    keptConcealmentRef.current = null;
    if (kept === null || kept.scrolled) return false;
    if (
      inFlightNavigationSettleRef.current !== null ||
      followLatchRef.current?.hasPendingEndCorrection() === true
    ) {
      return false;
    }
    const savedFollows = savedChatTabScrollMode(identity) === "following-end";
    if (kept.follows !== savedFollows) return false;
    if (!kept.follows) return true;
    return (
      timelineScrollModeRef.current === "following-end" &&
      !isFollowCorrectionSuppressed() &&
      !isReattachSuppressed()
    );
  }, [identity, isFollowCorrectionSuppressed, isReattachSuppressed]);
  // Whether a show finds the list where it was hidden, so it needs no replay
  // (see `concealedScrollGeometryRef`). Never while a restore is still pending:
  // its gate is what suppresses scroll capture, and skipping the replay would
  // leave it armed with nothing left to release it until the next publishing
  // reader gesture; the replay re-issues and owns the release instead. A
  // restore converging over a box that survived the hide does not reach the
  // show still pending - that loop was left running and releases its own gate.
  const showsUndisturbedList = useEffectEvent(
    (
      keptInPlace: boolean,
      concealed: ConcealedScrollGeometry | null,
    ): boolean => {
      if (restorePersistencePendingRef.current) return false;
      if (keptInPlace) return true;

      const node = chatTimelineRef.current?.getScrollableNode();
      const mode = savedChatTabScrollMode(identity);
      return listUndisturbedSinceConcealment(
        concealed,
        node,
        mode,
        hasRetainedReaderAnchor(
          retainedReaderAnchorGeneration,
          readerAnchorSource,
          followLatchRef.current,
        ),
      );
    },
  );
  // `whenLaidOut`'s open waits, the frames checked so far, and the frame that
  // checks next. A frame is requested only while someone waits.
  const layoutWaitersRef = useRef<LayoutWaiter[]>([]);
  const layoutCheckFramesRef = useRef(0);
  const layoutCheckFrameRef = useRef<number | null>(null);
  // Whether the previous check found the list's window empty; any check that
  // stops before reading the window leaves it false.
  const emptyWindowCheckedRef = useRef(false);
  const answerLayoutWaiters = useCallback(
    (outcome: ChatTranscriptLayoutOutcome): void => {
      const frame = layoutCheckFrameRef.current;
      if (frame !== null) cancelAnimationFrame(frame);
      layoutCheckFrameRef.current = null;
      const waiters = layoutWaitersRef.current;
      layoutWaitersRef.current = [];
      for (const waiter of waiters) waiter.answer(outcome);
    },
    [],
  );
  // Cheapest first: the scroll geometry read is last, and only a follower
  // gets that far. A restore parked until its anchor's rows arrive moves
  // nothing before they do, so it holds nothing back; one still landing does.
  const transcriptLaidOut = useCallback((): boolean => {
    const emptyBefore = emptyWindowCheckedRef.current;
    emptyWindowCheckedRef.current = false;
    const restoreLanding =
      restorePersistencePendingRef.current &&
      pendingHydrationRestoreAnchorIdRef.current === null;
    if (restoreLanding || inFlightNavigationSettleRef.current !== null) {
      return false;
    }
    const list = chatTimelineRef.current;
    if (list === null) return true;
    const state = list.getState();
    if (state.scrollAdjustPending !== 0) return false;
    const rendered = renderedWindow(state);
    // A window with no row is at rest only once a second check in a row
    // finds it so; the first may fall between two layouts.
    emptyWindowCheckedRef.current = rendered === "empty";
    if (rendered === "unmeasured" || (rendered === "empty" && !emptyBefore)) {
      return false;
    }
    const latch = followLatchRef.current;
    if (latch === null) return true;
    // A follower is laid out once the list has drawn its last row and the
    // view stands at the strict end, whatever its queued end command is doing:
    // the list holds that command until its layout has been still for two
    // frames after a data change, which a streaming chat (or a ticking working
    // row) does not give it, while the correction's immediate write has
    // already put the view at the end. If the end moves on, the latch follows
    // it as it does in any streamed frame.
    if (timelineScrollModeRef.current === "following-end") {
      // A window no row meets has nothing of the end to draw.
      const drawnToEnd =
        rendered === "empty" || state.endBuffered === state.data.length - 1;
      return drawnToEnd && latch.isAtStrictEnd();
    }
    return !latch.hasPendingEndCorrection();
  }, []);
  const checkLayoutWaiters = useCallback(
    function checkLayoutWaitersOnFrame(): void {
      layoutCheckFrameRef.current = null;
      layoutCheckFramesRef.current += 1;
      if (transcriptLaidOut()) {
        answerLayoutWaiters("laid-out");
        return;
      }
      const frame = layoutCheckFramesRef.current;
      const waiting: LayoutWaiter[] = [];
      for (const waiter of layoutWaitersRef.current) {
        if (frame - waiter.askedAtFrame < LAYOUT_WAIT_MAX_FRAMES) {
          waiting.push(waiter);
          continue;
        }
        appLogger.debug(
          "[transcript] rows never laid out for a waiting owner",
          { epicId, chatId: taskId, frames: LAYOUT_WAIT_MAX_FRAMES },
        );
        waiter.answer("unsettled");
      }
      layoutWaitersRef.current = waiting;
      if (waiting.length === 0) return;
      layoutCheckFrameRef.current = requestAnimationFrame(
        checkLayoutWaitersOnFrame,
      );
    },
    [answerLayoutWaiters, epicId, taskId, transcriptLaidOut],
  );
  const whenLaidOut = useCallback((): Promise<ChatTranscriptLayoutOutcome> => {
    if (!wasSurfaceVisibleRef.current) return Promise.resolve("hidden");
    return new Promise<ChatTranscriptLayoutOutcome>((answer) => {
      layoutWaitersRef.current.push({
        answer,
        askedAtFrame: layoutCheckFramesRef.current,
      });
      if (layoutCheckFrameRef.current !== null) return;
      emptyWindowCheckedRef.current = false;
      layoutCheckFrameRef.current = requestAnimationFrame(checkLayoutWaiters);
    });
  }, [checkLayoutWaiters]);
  useImperativeHandle(
    layoutHandleRef,
    (): ChatTranscriptLayoutHandle => ({
      whenLaidOut,
      showsClosedReading: () =>
        showsClosedReading(
          restoreSourceSnapshotRef.current,
          transcriptWindowRef.current,
          chatTimelineRef.current,
          {
            inset: committedEndInsetRef.current,
            adjustment: listTopOffsetAdjustmentRef.current,
            items: listRowsRef.current,
          },
        ),
      placeForOtherView: () => placeForOtherViewRef.current(),
    }),
    [whenLaidOut],
  );
  useLayoutEffect(
    () => () => answerLayoutWaiters("hidden"),
    [answerLayoutWaiters],
  );

  const showLatestOnReplay = useEffectEvent(() => {
    const list = chatTimelineRef.current;
    if (list === null) return;
    logEndNavigation("visibility-replay");
    void list.scrollToEnd({ animated: false });
  });

  const replayEndIfNeeded = useEffectEvent((mode: string): boolean => {
    if (parkedRowRef.current !== null) {
      if (pendingHydrationRestoreAnchorIdRef.current !== null) return true;
      showLatestOnReplay();
      return true;
    }
    if (mode !== "following-end") return false;
    const readerGeneration = readerPositionGenerationRef.current;
    followLatchRef.current?.requestPassiveReplay(
      "visibility-replay",
      () =>
        wasSurfaceVisibleRef.current &&
        readerPositionGenerationRef.current === readerGeneration &&
        pendingScrollRequestLandingRef.current === null,
      () => {
        const list = chatTimelineRef.current;
        if (list === null) return;
        logEndNavigation("visibility-replay");
        void list.scrollToEnd({ animated: false });
      },
    );
    return true;
  });

  const rememberConcealedReadingPosition = useEffectEvent((): void => {
    // Publish the continuously-mirrored snapshot (kept fresh,
    // synchronously, by `captureLastVisibleScrollSnapshot` above - no
    // app-level rAF throttle sits between a scroll event and this ref
    // anymore). Deliberately NOT a live read here: LegendList's OWN
    // internal scroll/position bookkeeping (`getState().scroll`,
    // `positionAtIndex`, and the rendered-window bounds
    // `viewportAnchorMessageId` searches) can still be internally
    // INCONSISTENT for a handful of milliseconds after a raw `scrollTop`
    // write, even while `clientHeight` already reads non-zero - a guarded
    // live read in that window does not fail safely (return null); it can
    // silently resolve to the WRONG row (verified empirically: row 0, not
    // the target). Keep the last coherent capture from the visible list.
    const snapshot = lastVisibleScrollSnapshotRef.current;
    if (snapshot !== null) {
      if (canSaveReadingPosition()) saveChatTabState({ identity, ...snapshot });
      // A concealed tab stays mounted. Keep its latest reading row in the
      // list even if a later index update widens the pending tail over it.
      if (courierSkin) {
        setSavedForView((previous) => {
          if (snapshot.mode !== "free-scrolling") return null;
          if (
            previous?.mode === snapshot.mode &&
            previous.anchorMessageId === snapshot.anchorMessageId &&
            previous.anchorRowKey === snapshot.anchorRowKey
          )
            return previous;
          return snapshot;
        });
      }
    }
  });

  useLayoutEffect(() => {
    const wasVisible = wasSurfaceVisibleRef.current;
    wasSurfaceVisibleRef.current = visible;
    if (visible === wasVisible) return;

    if (!visible) {
      answerLayoutWaiters("hidden");
      const concealed = concealScrollGeometry();
      concealedScrollGeometryRef.current = concealed;
      // A null read is already the precondition the calls below need: it says
      // this hide collapsed the box. Ending the loop for a hide that did not
      // left its persistence gate armed into the show, and an armed gate
      // replays the saved anchor over a list the reader never left. The
      // request's landing is the other loop a collapsed box cannot answer, and
      // it is parked rather than ended, because ending it would report an
      // outcome for a navigation the reader is still owed.
      if (concealed === null) {
        concealedWithCollapsedBoxRef.current = true;
        endNavigationSettleForConcealment();
        suspendScrollRequestLandingForCollapse();
      }
      rememberConcealedReadingPosition();
      return;
    }

    // The recorded hide is spent: the box can answer again, so a request
    // arriving from here on is issued rather than parked.
    const wasCollapsedHide = concealedWithCollapsedBoxRef.current;
    concealedWithCollapsedBoxRef.current = false;
    const keptInPlace = closeKeptConcealment();

    if (resumeRequestOnShow(wasCollapsedHide)) return;
    activeNavigationSettleCleanupRef.current?.cancel();
    activeNavigationSettleCleanupRef.current = null;
    queueMicrotask(() => {
      clearNavigationHighlight();
    });
    const concealed = concealedScrollGeometryRef.current;
    concealedScrollGeometryRef.current = null;
    if (
      navigationRestoreRecoveryRef.current !== null &&
      resumeSupersededRestore()
    ) {
      return;
    }
    if (showsUndisturbedList(keptInPlace, concealed)) {
      return;
    }
    const keys = chatRowsRef.current.map((row) => row.key);
    const replay =
      projectedRestoreReplacement(
        identity,
        keys,
        activityTargetsRef.current,
        transcriptWindowRef.current,
      ) ?? restoreChatTabState(identity, keys);
    // A hide can interrupt the mount before it lands. If the saved row
    // disappeared meanwhile, no replay will release its persistence gate.
    if (
      replay.anchorMessageId === null &&
      pendingHydrationRestoreAnchorIdRef.current === null
    ) {
      acceptExhaustedPersistedRestoreFallback(
        restorePersistencePendingRef,
        pendingMeasuredFreeRestoreRef,
      );
    }
    if (replayEndIfNeeded(replay.mode) || replay.anchorMessageId === null)
      return;
    rememberVisibilityReplaySource();
    // Re-arm the same persistence/correction gate used by mount-time restore.
    // A top-level task canvas is kept mounted, so showing it again can deliver
    // ResizeObserver maintenance while LegendList still exposes its temporary
    // zero/incomplete geometry. Without this gate that transient strict edge
    // can reacquire follow before the saved anchor is replayed, permanently
    // replacing the reading position with `following-end`.
    restorePersistencePendingRef.current = true;
    const courierBodyInset = savedCourierBodyInsetFor(
      lastVisibleCourierBodyInsetRef.current,
      replay.anchorMessageId,
      replay.offset,
      wasCollapsedHide,
    );
    const issued = restorePersistedTimelineLocation(
      replay.anchorMessageId,
      replay.offset,
      {
        reading: null,
        courierBodyInset,
        isAborted: () => false,
        onValidated: () => undefined,
        onExhausted: acceptFailedRestoreLanding,
        onSliceCancelled: acceptFailedRestoreLanding,
      },
    );
    if (!issued) acceptFailedRestoreLanding();
  }, [
    answerLayoutWaiters,
    clearNavigationHighlight,
    closeKeptConcealment,
    concealScrollGeometry,
    endNavigationSettleForConcealment,
    identity,
    acceptFailedRestoreLanding,
    rememberVisibilityReplaySource,
    restorePersistedTimelineLocation,
    resumeSupersededRestore,
    suspendScrollRequestLandingForCollapse,
    visible,
  ]);
  useLayoutEffect(() => {
    const recovery = navigationRestoreRecoveryRef.current;
    if (
      !visible ||
      pendingScrollRequestLandingRef.current !== null ||
      recovery === null ||
      recovery.blockingPins === null ||
      recovery.blockingPins === fullscreenPinnedRowKeys
    ) {
      return;
    }
    resumeSupersededRestore();
  }, [fullscreenPinnedRowKeys, resumeSupersededRestore, visible]);

  // Minimap/find/deep-link/status-bar navigation all perform
  // manual-navigation cancellation first. Not a real gesture - a plain
  // release, no freeze: the navigation's own scroll (issued right after, via
  // issueFreeTimelineNavigation) takes over immediately regardless.
  const releaseForExplicitNavigation = useCallback((): void => {
    noteExplicitNavigation();
    releaseParkedRow();
    cancelUnissuedScrollRequest();
    forgetPendingHydrationRestore(identity);
    // A parked anchor has no measured restore left to hand to the jump.
    // Retire its gate too, even if the jump never finds its own row.
    if (
      pendingHydrationRestoreAnchorIdRef.current !== null &&
      pendingMeasuredFreeRestoreRef.current === null
    ) {
      restorePersistencePendingRef.current = false;
    }
    pendingHydrationRestoreAnchorIdRef.current = null;
    cancelTimelineLiveFollowForUserNavigation({
      direction: "indeterminate",
      freezeInFlightScroll: false,
      publishesReaderPosition: false,
    });
  }, [
    cancelTimelineLiveFollowForUserNavigation,
    cancelUnissuedScrollRequest,
    noteExplicitNavigation,
    identity,
    releaseParkedRow,
  ]);

  // Numbered below zero, apart from every owner's request.
  const nextLocalLandingIdRef = useRef(-1);
  // While a press locates the first reply or waits for its body,
  // the ordinary request owner handles cancellation by input or a newer jump.
  const landOnUnreadLine = useCallback(
    (line: CourierUnreadLine): boolean => {
      const target = line.target?.firstRowId;
      if (
        target &&
        transcriptWindowRef.current?.unavailableRowIds.includes(target)
      )
        return false;
      const landing = unreadLanding(
        line,
        chatRowsRef.current,
        holdTranscriptOrdinal,
        nextLocalLandingIdRef.current,
      );
      if (!landing) return false;
      const superseded = pendingScrollRequestLandingRef.current;
      if (superseded !== null)
        settleScrollRequest(superseded.requestId, "cancelled");
      nextLocalLandingIdRef.current -= 1;
      releaseForExplicitNavigation();
      pendingScrollRequestLandingRef.current = landing;
      clearNavigationHighlight();
      if (landScrollRequestRow(landing)) {
        scrollRequestLandingIssuedRef.current = landing.requestId;
      }
      return true;
    },
    [
      clearNavigationHighlight,
      holdTranscriptOrdinal,
      landScrollRequestRow,
      releaseForExplicitNavigation,
      settleScrollRequest,
    ],
  );
  // A cancelled press must not land over the reader's place on a later show.
  const dropUnreadLineLanding = useCallback((): void => {
    const pending = pendingScrollRequestLandingRef.current;
    if (pending === null || pending.source !== "new-line") return;
    const active = activeNavigationSettleCleanupRef.current;
    if (
      active !== null &&
      active.owner === "request" &&
      scrollRequestLandingIssuedRef.current === pending.requestId
    ) {
      active.cancel();
      activeNavigationSettleCleanupRef.current = null;
    }
    settleScrollRequest(pending.requestId, "cancelled");
  }, [settleScrollRequest]);
  // While waiting for the count, only the lookup can name the reply.
  // While waiting for its row, a recount releases the old ordinal but
  // preserves the row and block IDs, even if nothing can draw a divider.
  // Once issued, the navigation loop owns alignment and settlement.
  // An absent, changed or unavailable target ends the press. So do reader
  // input, a newer navigation and leaving this showing. No answer can restart it.
  useLayoutEffect(() => {
    const pending = pendingScrollRequestLandingRef.current;
    if (pending?.source !== "new-line") return;
    const { unread, waitingForUnread, messageId } = pending;
    const destination = unreadPressDestination(
      pending,
      unreadReport,
      transcriptWindow,
    );
    if (destination === "cancel") {
      dropUnreadLineLanding();
      return;
    }
    if (destination === "wait") {
      pending.holdAt?.(null);
      return;
    }
    if (waitingForUnread) {
      if (pending.nextProbe?.(destination.probeRows)) return;
      dropUnreadLineLanding();
      landOnUnreadLine(
        pending.nextProbe
          ? { ...destination, probeRows: undefined }
          : destination,
      );
      return;
    }
    if (!unread) return;
    const target = destination.target;
    if (
      target?.firstRowId !== messageId ||
      target.firstBlockId !== unread.blockId
    ) {
      dropUnreadLineLanding();
      return;
    }
    pending.holdAt?.(
      skeletonOrdinalByRowId(rowSkeleton).get(messageId) ?? target.ordinal,
    );
  }, [
    unreadReport,
    rowSkeleton,
    transcriptWindow,
    dropUnreadLineLanding,
    landOnUnreadLine,
  ]);
  // Remember the showing across gaps in hydration. Losing the last loaded
  // unread bubble removes the divider, but does not start a new showing.
  const lastUnreadLineRef = useRef<CourierUnreadLine | null>(null);
  useLayoutEffect(() => {
    if (unreadLine === null) {
      setUnreadChipSide(null);
      return;
    }
    const previous = lastUnreadLineRef.current;
    lastUnreadLineRef.current = unreadLine;
    const { rowKey } = unreadLine;
    if (previous?.showing === unreadLine.showing) {
      // A cold first reply can lose its day heading when the preceding
      // row arrives. New then moves inside the same row, before paint.
      if (
        (previous.rowKey !== rowKey ||
          previous.hasDayHeading !== unreadLine.hasDayHeading) &&
        measureDividerRow(chatTimelineRef.current, previous.rowKey)
      ) {
        activeNavigationSettleCleanupRef.current?.onDividerLayout?.(
          previous.rowKey,
          null,
        );
      }

      // A newly discovered earlier reply may put the divider above the
      // reader. Only a press on the chip ever navigates to it.
      if (
        !unreadChipRetiredRef.current &&
        unreadLineRearmsChip(previous, unreadLine, chatRowsRef.current)
      )
        unreadChipArmedRef.current = true;
      syncUnreadChip();
      return;
    }
    unreadReplyOwedRef.current = null;
    unreadReplyPassedRef.current = null;
    unreadChipHeldRef.current = false;
    unreadChipRetiredRef.current = false;
    // A recycled row can stand inside the viewport before the list takes
    // its opening position. Only the laid-out view can retire the chip.
    unreadChipArmedRef.current = false;
    void whenLaidOut().then((outcome) => {
      if (
        outcome === "hidden" ||
        unreadLineRef.current?.showing !== unreadLine.showing ||
        unreadChipRetiredRef.current
      )
        return;
      unreadChipArmedRef.current = true;
      syncUnreadChip();
    });
  }, [whenLaidOut, syncUnreadChip, unreadLine]);

  // The latest `navigateToMessage`, for a navigation re-issued once the slice
  // it re-seated is in place.
  const navigateToMessageRef = useRef<
    (
      messageId: string,
      highlight: boolean,
      animated: boolean,
      blockId: string | null,
    ) => void
  >(() => undefined);
  const navigateToMessage = useCallback(
    (
      messageId: string,
      highlight: boolean,
      animated: boolean,
      blockId: string | null,
    ): void => {
      onReaderMovedRef.current?.();
      releaseForExplicitNavigation();
      setScrolledActiveUserMessageIdIfChanged(messageId);
      // The PART that draws the named card, which is the row the reveal below
      // needs mounted; part 0 - the message's own key - whenever none is named.
      const rowKey = chatTimelineRowKeyForBlock(
        renderedMessagesRef.current,
        messageId,
        blockId,
        splitLongTurns,
      );
      const location = chatTimelineLocationForMessage(
        rowKey,
        rowIndexByKeyRef.current,
        animated,
      );
      if (location === null) {
        // A row of the chat outside the list's slice: re-seat around it and
        // navigate from there, without animating across rows that are gone.
        revealRowInSlice(
          rowKey,
          () => {
            navigateToMessageRef.current(messageId, highlight, false, blockId);
          },
          null,
        );
        return;
      }
      if (highlight) {
        showNavigationHighlight(messageId, blockId);
      }
      // Inner card centering has to wait until the row-top settle/re-issue
      // loop is done: a `scrollIntoView` during that window fails the 1px
      // row-top check and the re-issue snaps back to the turn header. Paint
      // at issue so an already-in-view card rings immediately; re-arm in
      // `afterSettle` so the 3s is measured from the real landing.
      issueFreeTimelineNavigation(
        location,
        highlight && blockId !== null
          ? () => {
              showNavigationHighlight(messageId, blockId);
              blockReveal.requestReveal(messageId, blockId, undefined);
            }
          : null,
        null,
      );
    },
    [
      blockReveal,
      issueFreeTimelineNavigation,
      releaseForExplicitNavigation,
      revealRowInSlice,
      setScrolledActiveUserMessageIdIfChanged,
      showNavigationHighlight,
      splitLongTurns,
    ],
  );
  useLayoutEffect(() => {
    navigateToMessageRef.current = navigateToMessage;
  }, [navigateToMessage]);

  // A reader whose place is in the old conversation a closed fold holds is
  // set down on the fold, the chat's first row: where that place is while
  // the fold is closed.
  const landOnFold = useCallback((): void => {
    releaseForExplicitNavigation();
    const toFold = (): void => {
      issueFreeTimelineNavigation(
        {
          index: 0,
          viewOffset: listTopOffsetAdjustmentRef.current,
          animated: false,
        },
        null,
        null,
      );
    };
    if (revealChatEnd("head", toFold, null) !== "in-slice") return;
    toFold();
  }, [
    issueFreeTimelineNavigation,
    releaseForExplicitNavigation,
    revealChatEnd,
  ]);

  // A fold that arrives while the reader is on the rows it takes leaves
  // nothing on screen to hold them at, so they are set down on it rather than
  // wherever the shorter list leaves them. A reader with a row from the cut
  // down in view is held at it as usual.
  const landedFoldArrivals = useRef(foldArrivals);
  useLayoutEffect(() => {
    if (landedFoldArrivals.current === foldArrivals) return;
    landedFoldArrivals.current = foldArrivals;
    if (!foldedReading || placements.length > 0) return;
    // Set down on it, the reader sees the fold there, not arriving.
    setFoldArrivalsEased(foldArrivals);
    landOnFold();
  }, [foldArrivals, foldedReading, landOnFold, placements]);

  // The iOS status-bar tap asks for the top. A bare scroll there would read
  // to the follow latch as layout settling and be pulled back to the newest
  // reply, so the transcript answers with the same owned navigation a
  // Messages-list pick runs. Row 0 sits one list header below the scroll
  // origin, so a header-sized offset lands it at the very top. Listened for
  // on the container because the scroll node remounts with the list; the
  // target check leaves an open-as-chat view's own scroller to the default.
  useEffect(() => {
    const container = transcriptContainerRef.current;
    if (container === null) return;
    const answerScrollToTop = (event: Event): void => {
      if (!(event instanceof ScrollToTopRequestEvent)) return;
      if (event.target !== chatTimelineRef.current?.getScrollableNode()) {
        return;
      }
      event.preventDefault();
      // A cross-tile jump still waiting for its row would land after this
      // and pull the transcript back down; the tap is the newer intent.
      const pendingLanding = pendingScrollRequestLandingRef.current;
      if (pendingLanding !== null) {
        settleScrollRequest(pendingLanding.requestId, "cancelled");
      }
      releaseForExplicitNavigation();
      const toFirstRow = (animated: boolean): void => {
        issueFreeTimelineNavigation(
          {
            index: 0,
            viewOffset: listTopOffsetAdjustmentRef.current,
            animated,
          },
          null,
          null,
        );
      };
      // The top is the chat's first row, which a slice seated further down
      // does not hold. Not animated across the re-seat: the rows in between
      // are gone.
      if (revealChatEnd("head", () => toFirstRow(false), null) !== "in-slice") {
        return;
      }
      toFirstRow(event.animated);
    };
    container.addEventListener(ScrollToTopRequestEvent.type, answerScrollToTop);
    return () => {
      container.removeEventListener(
        ScrollToTopRequestEvent.type,
        answerScrollToTop,
      );
    };
  }, [
    issueFreeTimelineNavigation,
    releaseForExplicitNavigation,
    revealChatEnd,
    settleScrollRequest,
  ]);

  // The placeholder placement has no retry loop. It can still be queued by
  // the list when a phone jump arrives, just like a measured restore.
  const placeColdRestore = useCallback(
    (index: number): void => {
      const list = chatTimelineRef.current;
      if (list === null) return;
      if (phoneRestore) {
        const active = activeNavigationSettleCleanupRef.current;
        if (active !== null && active.owner !== "restore") return;
        active?.cancel();
      }
      noteRestoreIssued();
      const command = list.scrollToIndex({
        index,
        animated: false,
        viewPosition: 0,
        viewOffset: 0,
      });
      if (!phoneRestore) return;
      // The single command is also the final one. Keep the gesture
      // handler's claim until that command settles or is superseded.
      const releaseWhenSettled = claimNavigationSettle(() => command);
      releaseWhenSettled();
      const placement: ActiveNavigationSettleCleanup = {
        owner: "restore",
        cancel: () => followLatchRef.current?.noteRestoreEnded(),
      };
      activeNavigationSettleCleanupRef.current = placement;
      const release = (): void => {
        if (activeNavigationSettleCleanupRef.current === placement)
          activeNavigationSettleCleanupRef.current = null;
      };
      void command.then(release, release);
    },
    [claimNavigationSettle, phoneRestore, noteRestoreIssued],
  );

  const restoreIdentity = useRef(identity);
  // A jump can be waiting for a cold row of its own before there is a
  // scroll command. Do not leave that request behind a saved-row retry.
  useLayoutEffect(() => {
    const previous = restoreIdentity.current;
    if (previous !== identity) {
      restoreIdentity.current = identity;
      readerPositionGenerationRef.current += 1;
      navigationRestoreRecoveryRef.current = null;
      handoffBodyRef.current = null;
      forgetPendingHydrationRestore(identity);
      restoreSourceSnapshotRef.current = null;
    } else if (
      !transcriptJumpPending ||
      pendingHydrationRestoreAnchorIdRef.current === null
    )
      return;
    releaseParkedRow();
    pendingHydrationRestoreAnchorIdRef.current = null;
    pendingMeasuredFreeRestoreRef.current = null;
    resolvePendingRestoreEndLandingRef.current = null;
    forgetPendingHydrationRestore(previous);
    restorePersistencePendingRef.current = false;
    // The saved body can have arrived while its placement still waits on
    // layout. Retire the retry before releasing that command's promise.
    const active = activeNavigationSettleCleanupRef.current;
    if (active?.owner !== "restore") return;
    activeNavigationSettleCleanupRef.current = null;
    active.cancel();
    chatTimelineRef.current?.cancelPendingScroll();
  }, [identity, releaseParkedRow, transcriptJumpPending]);

  // A hold writes to the same store that renders this list. Keep it across
  // redraws of the same cold row, including while a newer tail is arriving.
  useEffect(() => {
    const parked = parkedRowRef.current;
    if (parked === null) return;
    const index = rowIndexByKeyRef.current.get(parked.key);
    const row =
      index === undefined
        ? chatRows.find((candidate) => candidate.key === parked.key)
        : listRows[index];
    const indexReplacedOwner =
      transcriptWindow !== null &&
      transcriptWindow.skeletonComplete &&
      !transcriptWindow.invalidated &&
      transcriptWindow.skeleton[parked.ordinal]?.rowId !== parked.key;
    if (
      indexReplacedOwner ||
      (row !== undefined &&
        (row.kind !== "placeholder" || row.ordinal !== parked.ordinal))
    ) {
      releaseParkedRow();
    }
  }, [chatRows, listRows, releaseParkedRow, transcriptWindow]);

  // Once a saved coordinate is proved gone, retire that restore and ask the
  // latch to follow only if the current reader and rendered tail permit it.
  const followLatestOverGoneAnchor = useEffectEvent(
    (
      parkedRestoreOwnsEnd: boolean,
      destinationIsCurrent: (() => boolean) | undefined,
    ): void => {
      const readerGeneration = readerPositionGenerationRef.current;
      const navigationGeneration = anchorUserScrollGenerationRef.current;
      const pendingAnchor = pendingHydrationRestoreAnchorIdRef.current;
      const restorePending = restorePersistencePendingRef.current;
      const isCurrent = (): boolean =>
        chatTimelineRef.current !== null &&
        wasSurfaceVisibleRef.current &&
        readerPositionGenerationRef.current === readerGeneration &&
        anchorUserScrollGenerationRef.current === navigationGeneration &&
        pendingHydrationRestoreAnchorIdRef.current === pendingAnchor &&
        restorePersistencePendingRef.current === restorePending &&
        !pendingTranscriptJumpRef.current &&
        pendingScrollRequestLandingRef.current === null &&
        destinationIsCurrent?.() !== false;
      queueMicrotask(() => {
        if (!isCurrent()) return;
        // A parked mount, or a missing part of a turn, has no saved position
        // to preserve. A current absence permits its owned fallback; a reader
        // gesture or newer jump still wins through the generation checks.
        if (parkedRestoreOwnsEnd) {
          scrollToEnd(false, "saved-anchor-gone", isCurrent, undefined);
          return;
        }
        pendingHydrationRestoreAnchorIdRef.current = null;
        forgetPendingHydrationRestore(identity);
        acceptExhaustedPersistedRestoreFallback(
          restorePersistencePendingRef,
          pendingMeasuredFreeRestoreRef,
        );
        const latch = followLatchRef.current;
        latch?.noteRestoreLanded();
        // The latch expires the replay on a gesture. The ownership check
        // keeps a held anchor when the gesture left the reader in place.
        const fallbackIsCurrent = (): boolean =>
          wasSurfaceVisibleRef.current &&
          readerPositionGenerationRef.current === readerGeneration &&
          pendingHydrationRestoreAnchorIdRef.current === null &&
          !restorePersistencePendingRef.current &&
          pendingScrollRequestLandingRef.current === null;
        latch?.requestPassiveReplay(
          "saved-anchor-gone",
          fallbackIsCurrent,
          () => {
            scrollToEnd(false, "saved-anchor-gone", undefined, undefined);
          },
        );
      });
    },
  );
  const settleAtCurrentPlace = useEffectEvent(() => {
    pendingHydrationRestoreAnchorIdRef.current = null;
    forgetPendingHydrationRestore(identity);
    acceptExhaustedPersistedRestoreFallback(
      restorePersistencePendingRef,
      pendingMeasuredFreeRestoreRef,
    );
    followLatchRef.current?.noteRestoreLanded();
  });
  // A whole-row anchor clamped to a nearby row keeps that landing. So does a
  // saved row drawn cold, at the landing its placeholder gave: the coordinate
  // held for its hydration is released, and that landing is the reader's to
  // save. A mount parked at the tail has landed nowhere, and a part of a turn
  // has no neighbour to settle for, so those follow the latest once the saved
  // row is proved gone.
  const retireGoneAnchor = useEffectEvent(
    (
      parkedRestoreOwnsEnd: boolean,
      destinationIsCurrent: (() => boolean) | undefined,
    ): void => {
      releaseParkedRow();
      if (initialParkAtEnd || isSavedTurnPart) {
        followLatestOverGoneAnchor(parkedRestoreOwnsEnd, destinationIsCurrent);
        return;
      }
      if (!holdsSavedCoordinate) return;
      settleAtCurrentPlace();
    },
  );
  // The index may never send another frame. Release the saved coordinate
  // on disconnect or the store's request deadline, even in a hidden tab.
  const activityRestoreStore = readerSession?.store;
  useEffect(() => {
    if (
      !rawSavedTabState?.activityAnchor ||
      pendingHydrationRestoreAnchorIdRef.current === null
    )
      return;
    const finish = () => {
      if (pendingHydrationRestoreAnchorIdRef.current === null) return;
      releaseParkedRow();
      settleAtCurrentPlace();
    };
    if (
      activityRestoreStore &&
      activityRestoreStore.getState().connectionStatus !== "open"
    ) {
      finish();
      return;
    }
    const unsubscribe = activityRestoreStore?.subscribe((state) => {
      if (
        pendingHydrationRestoreAnchorIdRef.current === null ||
        state.connectionStatus !== "open"
      ) {
        stop();
        finish();
      }
    });
    const timer = window.setTimeout(() => {
      stop();
      finish();
    }, HYDRATION_REQUEST_TIMEOUT_MS);
    function stop() {
      window.clearTimeout(timer);
      unsubscribe?.();
    }
    return stop;
  }, [activityRestoreStore, rawSavedTabState, releaseParkedRow]);
  // A steer renamed the saved turn's rows, so the saved id itself never
  // arrives. Replay the part a drawn slice now names; once every slice is
  // drawn and none does, the segment is gone and the reader follows the
  // latest. While a slice is still cold, ask for the slices.
  const replaySplitTurnAnchor = useEffectEvent(
    (saved: SavedChatTabScrollState, rowKeys: readonly string[]): void => {
      const split = restoreSplitTurnAnchorForMount(
        saved,
        placeInDrawnPart(saved, renderedMessages) ??
          restoreChatTabState(identity, rowKeys),
        chatRows,
      );
      if (!split.settled) {
        const ordinals = split.coldSlices.flatMap((row) =>
          row.ordinal === null ? [] : [row.ordinal],
        );
        if (ordinals.length > 0) {
          onVisibleOrdinalRangeChange({
            fromOrdinal: Math.min(...ordinals),
            toOrdinal: Math.max(...ordinals) + 1,
          });
        }
        return;
      }
      if (split.state.anchorMessageId === null) {
        followLatestOverGoneAnchor(false, undefined);
        return;
      }
      restorePersistedTimelineLocation(
        split.state.anchorMessageId,
        split.state.offset,
        {
          reading: split.state.readerAnchorReading ?? null,
          isAborted: () => pendingHydrationRestoreAnchorIdRef.current === null,
          onValidated: () => {
            pendingHydrationRestoreAnchorIdRef.current = null;
            releaseParkedRow();
            forgetPendingHydrationRestore(identity);
          },
          onExhausted: () => undefined,
        },
      );
    },
  );
  const restoreCompletedWindowNeighbor = useEffectEvent(
    (saved: SavedChatTabScrollState, rowKeys: ReadonlyArray<string>): void => {
      const neighbor = restoreNeighboringChatAnchor(
        saved,
        { ...saved, anchorMessageId: null },
        rowKeys,
      );
      if (!neighbor?.anchorMessageId) {
        settleNeverNamedRestore();
        return;
      }
      const key = neighbor.anchorMessageId;
      if (revealRowInSlice(key, () => undefined, null) !== "unchanged") return;
      restorePersistedTimelineLocation(key, neighbor.offset, {
        reading: null,
        isAborted: () => pendingHydrationRestoreAnchorIdRef.current === null,
        onValidated: () => {
          pendingHydrationRestoreAnchorIdRef.current = null;
          releaseParkedRow();
          forgetPendingHydrationRestore(identity);
        },
        onExhausted: () => undefined,
      });
    },
  );
  // Whether the fold, while it is closed, holds the saved place.
  const foldHoldsSavedPlace = useEffectEvent((): boolean =>
    foldHoldsSavedPlaceAt(
      rawSavedTabState,
      chatRows.map((row) => row.key),
      oldHistoryCutNow?.kind === "fold" && !oldHistoryOpen
        ? {
            cut: oldHistoryCutNow,
            messages: messagesRef.current,
            window: transcriptWindow,
          }
        : null,
    ),
  );
  // Whether a row missing from the list is gone rather than late. A skeleton
  // mid-stream has not named every row, and a window recovering from a void is
  // being renamed. The legacy line has no such signal, so its restore waits.
  const everyRowIsNamed =
    transcriptWindow !== null &&
    transcriptWindow.skeletonComplete &&
    !isTranscriptWindowRecovering(transcriptWindow);

  // `restoredTabState`/
  // `initialScrollIndexAnchor` are computed ONCE at mount against whatever
  // `messages` the tile had at that instant. `chat.subscribe`'s snapshot can
  // still grow after this tile's own `snapshotLoaded` first flips true (a
  // reconnect resends a fuller snapshot; backfill can trail the flag - see
  // chat-session-store.ts's reconnect/rehydrate comments), so a mount that
  // races that growth silently clamps to whatever short prefix had arrived,
  // landing near the wrong end of a still-growing transcript - and nothing
  // ever revisited that decision even once the real transcript caught up.
  //
  // Re-attempts the ORIGINAL saved-anchor lookup as `messages` grows, same
  // "hold until the target resolves, not merely until the snapshot loaded"
  // shape as the cross-tile transcript jump in chat-tile.tsx (a warm tile
  // routinely learns about content before its own stream delivers it) -
  // and, like that precedent, UNBOUNDED: an anchor-absent `messages`
  // transition is free to observe (an O(1) map lookup) and costs nothing,
  // so there is no budget to exhaust. An earlier version bounded this by
  // counting every anchor-absent
  // transition as an "attempt" - a live reopen can replay dozens of
  // incremental `messages` reference changes before the anchor's own
  // commit lands, exhausting a small counter and disarming the retry
  // before it ever got the chance to see the anchor arrive. A whole-row anchor
  // that landed on a nearby row keeps it for a genuinely branch-deleted anchor,
  // which simply never disarms, the same tradeoff the transcript-jump precedent
  // accepts; anything else follows the latest once the transcript proves the
  // row gone (`retireGoneAnchor`). Disarms permanently the first time it lands -
  // a NEW live message arriving afterward can never re-trigger a jump back here.
  // Route the catch-up through the same bounded validate/retry operation
  // restoration convergence uses, and only clear the pending id/session
  // fallback from the VALIDATED-success path (`onValidated` below) - never
  // up front. If measurement, list availability, timeout, or landing
  // validation fails, `onExhausted` is a no-op: the coordinate and
  // persistence gate stay armed, so this same effect re-attempts on the
  // next `messages` change (unbounded, matching the retry precedent
  // documented above - never disarmed by a failed attempt). A real gesture
  // or explicit navigation supersedes immediately via its own unconditional
  // clear (`cancelTimelineLiveFollowForUserNavigation`'s
  // `publishesReaderPosition` branch, `navigateToMessage`,
  // `releaseForExplicitNavigation`), independent of this effect.
  const requestRestoreProof = useEffectEvent((ordinal: number): void => {
    const store = readerSession?.store;
    if (store === undefined) return;
    if (parkedProofRef.current?.owner !== store) {
      parkedProofRef.current?.release();
      parkedProofRef.current = {
        owner: store,
        release: () =>
          store
            .getState()
            .completePassiveFollowBodyProof(`${instanceId}:parked-restore`),
      };
    }
    store
      .getState()
      .requestPassiveFollowBodyProof(ordinal, `${instanceId}:parked-restore`);
  });
  const restoreDestinationIsCurrent = useEffectEvent(
    (window: TranscriptWindow): boolean =>
      currentRestoreDestination(
        window,
        chatRowsRef.current,
        followActivity,
        rowView?.hidesIndexedRow,
      ),
  );
  const requestDestinationProof = useEffectEvent(
    (window: TranscriptWindow): void => {
      requestRestoreProof(
        restoreDestinationOrdinal(window, rowView?.hidesIndexedRow),
      );
    },
  );
  const settleMissingPart = useEffectEvent(
    (row: Extract<TranscriptListRow, { readonly kind: "hydrated" }>): void => {
      const store = readerSession?.store;
      const window = transcriptWindowRef.current;
      if (window === null) {
        retireGoneAnchor(false, undefined);
        return;
      }
      // A host-qualified session may be registered after this render. Keep
      // the restore pending until that session can establish its authority.
      if (store === undefined) return;
      const current = (): boolean => {
        const state = store.getState();
        return (
          restoreAuthorityRef.current.store === store &&
          restoreAuthorityRef.current.baselineEpoch === baselineEpoch &&
          transcriptWindowRef.current === window &&
          state.transcriptWindow === window &&
          hasCurrentFollowBaseline(state, baselineEpoch) &&
          currentRestoreOwner(window, row) &&
          restoreDestinationIsCurrent(window)
        );
      };
      const state = store.getState();
      if (
        state.transcriptWindow !== window ||
        !hasCurrentFollowBaseline(state, baselineEpoch) ||
        !currentRestoreOwner(window, row)
      )
        return;
      if (!restoreDestinationIsCurrent(window)) {
        requestDestinationProof(window);
        return;
      }
      retireGoneAnchor(true, current);
    },
  );
  const settleAbsentRestore = useEffectEvent(
    (
      row: Extract<TranscriptListRow, { readonly kind: "placeholder" }>,
    ): void => {
      const store = readerSession?.store;
      const window = transcriptWindowRef.current;
      if (store === undefined || window === null) return;
      const ownerIsCurrent = (): boolean => {
        const state = store.getState();
        return (
          restoreAuthorityRef.current.store === store &&
          restoreAuthorityRef.current.baselineEpoch === baselineEpoch &&
          transcriptWindowRef.current === window &&
          state.transcriptWindow === window &&
          hasCurrentFollowBaseline(state, baselineEpoch) &&
          window.skeleton[row.ordinal]?.rowId === row.key &&
          hasCurrentUnavailableDeclaration(window, row.ordinal, row.key)
        );
      };
      if (!ownerIsCurrent()) return;
      if (!restoreDestinationIsCurrent(window)) {
        requestDestinationProof(window);
        return;
      }
      retireGoneAnchor(
        true,
        () => ownerIsCurrent() && restoreDestinationIsCurrent(window),
      );
    },
  );
  // The finished index names every row and none is the saved one. A restore
  // parked at the tail, or waiting for a missing part of a turn, takes the
  // end itself once the tail is proven current: the tail hydrating below the
  // parked view moves the end away from it, and a passive replay waits for a
  // view at the strict bottom. Any other restore, or a tail no proof can make
  // current, retires at once and leaves the follow to the latch.
  const settleNeverNamedRestore = useEffectEvent((): void => {
    const store = readerSession?.store;
    const window = transcriptWindowRef.current;
    if (
      !(initialParkAtEnd || isSavedTurnPart) ||
      store === undefined ||
      window === null ||
      !restoreDestinationCanBeProven(window, chatRowsRef.current)
    ) {
      retireGoneAnchor(false, undefined);
      return;
    }
    const authorityIsCurrent = (): boolean => {
      const state = store.getState();
      return (
        restoreAuthorityRef.current.store === store &&
        restoreAuthorityRef.current.baselineEpoch === baselineEpoch &&
        transcriptWindowRef.current === window &&
        state.transcriptWindow === window &&
        hasCurrentFollowBaseline(state, baselineEpoch)
      );
    };
    if (!authorityIsCurrent()) return;
    if (!restoreDestinationIsCurrent(window)) {
      requestDestinationProof(window);
      return;
    }
    retireGoneAnchor(
      true,
      () => authorityIsCurrent() && restoreDestinationIsCurrent(window),
    );
  });
  const finishUnavailableRestore = useEffectEvent(
    (
      row: Extract<TranscriptListRow, { readonly kind: "placeholder" }>,
      ownsEnd: boolean,
    ): void => {
      if (ownsEnd) settleAbsentRestore(row);
      else {
        retireGoneAnchor(false, undefined);
        releaseParkedRow();
      }
    },
  );
  const resolveServedOwner = useEffectEvent(
    (
      row: Exclude<TranscriptListRow, { readonly kind: "placeholder" }>,
    ): void => {
      const saved = rawSavedTabState;
      if (saved === null) return;
      const land = (
        key: string | null,
        place: SavedChatTabScrollState,
      ): boolean =>
        key !== null &&
        restoreSavedPosition(key, place, {
          isAborted: () => pendingHydrationRestoreAnchorIdRef.current === null,
          onValidated: () => {
            pendingHydrationRestoreAnchorIdRef.current = null;
            releaseParkedRow();
            forgetPendingHydrationRestore(identity);
          },
          onExhausted: () => undefined,
        });
      // The saved segment may now be drawn by another part of the turn (a
      // line that came to lead it starts no part): land there, at the saved
      // offset, as any saved row lands, in the slice or not.
      const drawn = placeInDrawnPart(saved, renderedMessages);
      if (
        drawn !== null &&
        drawn !== saved &&
        land(drawn.anchorMessageId, drawn)
      ) {
        return;
      }
      if (!isRowServedWhole(transcriptWindowRef.current, row.key)) return;
      // The reader of the chat's other view was in this turn, if not in a part
      // this view draws.
      if (saved.standIns !== undefined && row.kind === "hydrated") {
        land(row.key, saved);
        return;
      }
      // Served whole, its body proves no part carries the saved segment.
      if (isSavedTurnPart && row.kind === "hydrated") settleMissingPart(row);
      else retireGoneAnchor(false, undefined);
    },
  );
  useEffect(() => {
    if (!visible) return;
    const anchorId = hydrationAnchor(
      pendingHydrationRestoreAnchorIdRef.current,
      rawSavedTabState,
      waitingForActivity,
      { rows: chatRows, targets: activityTargets },
    );
    if (anchorId === null) return;
    const holdParkedRow = (
      row: Extract<TranscriptListRow, { readonly kind: "placeholder" }>,
    ): { key: string; ordinal: number; release: () => void } => {
      const hold: { release?: () => void; released: boolean } = {
        released: false,
      };
      const parked = {
        key: row.key,
        ordinal: row.ordinal,
        release: () => {
          hold.released = true;
          hold.release?.();
        },
      };
      // Holding writes to the store synchronously. Publish ownership first so
      // a render triggered by that write cannot install the same hold again.
      parkedRowRef.current = parked;
      hold.release = holdTranscriptOrdinal?.(row.ordinal);
      if (hold.released) hold.release?.();
      return parked;
    };
    const requestWithheldProof = (
      row: Extract<TranscriptListRow, { readonly kind: "placeholder" }>,
      window: TranscriptWindow,
    ): void => {
      if (
        window.skeletonComplete &&
        !window.invalidated &&
        window.skeleton[row.ordinal]?.rowId === row.key &&
        window.unavailableRowProofWithheld.get(row.ordinal) === row.key
      )
        requestRestoreProof(row.ordinal);
    };
    const parkUnavailableRow = (
      row: Extract<TranscriptListRow, { readonly kind: "placeholder" }>,
      window: TranscriptWindow,
    ): boolean => {
      let parked = parkedRowRef.current;
      const exactCurrentAbsence =
        window.skeletonComplete &&
        !window.invalidated &&
        window.skeleton[row.ordinal]?.rowId === row.key &&
        hasCurrentUnavailableDeclaration(window, row.ordinal, row.key);
      if (
        parked === null &&
        (initialParkAtEnd || isSavedTurnPart) &&
        !exactCurrentAbsence &&
        holdTranscriptOrdinal !== undefined
      ) {
        parked = holdParkedRow(row);
      }
      if (
        parkedRestoreWaitsForAuthority(window, row, parked) ||
        (isSavedTurnPart && !exactCurrentAbsence)
      ) {
        // Ordinary hydration skips unavailable rows; retry this exact proof.
        requestWithheldProof(row, window);
        return true;
      }
      const parkedRestoreOwnsEnd =
        parkedRestoreHasCurrentAbsence(window, row, parked) ||
        ((initialParkAtEnd || isSavedTurnPart) && exactCurrentAbsence);
      finishUnavailableRestore(row, parkedRestoreOwnsEnd);
      return true;
    };
    // The saved row or the owner of a saved part must load before restoring.
    const parkColdRow = (
      row: Extract<TranscriptListRow, { readonly kind: "placeholder" }>,
    ): boolean => {
      const window = transcriptWindowRef.current;
      if (
        window !== null &&
        (phoneRestore || isSavedTurnPart) &&
        (window.unavailableRowIds.includes(row.key) ||
          window.unavailableRowOrdinals.includes(row.ordinal))
      ) {
        return parkUnavailableRow(row, window);
      }
      if (!phoneRestore) return false;
      if (
        initialParkAtEnd &&
        holdTranscriptOrdinal !== undefined &&
        (parkedRowRef.current !== null || listRows.at(-1)?.kind === "hydrated")
      ) {
        // Keep the real viewport and its eviction protection intact. A
        // dropped reply must retry even if the tail reports another layout.
        if (parkedRowRef.current?.ordinal !== row.ordinal) {
          releaseParkedRow();
          holdParkedRow(row);
        }
        return true;
      }
      return false;
    };
    const awaitColdRow = (
      row: Extract<TranscriptListRow, { readonly kind: "placeholder" }>,
      rowIndex: number,
    ): void => {
      if (parkColdRow(row)) return;
      onVisibleOrdinalRangeChange({
        fromOrdinal: row.ordinal,
        toOrdinal: row.ordinal + 1,
      });
      placeColdRestore(rowIndex);
    };
    const index = rowIndexByKeyRef.current.get(anchorId);
    if (index === undefined) {
      // A saved place in the old conversation a closed fold holds is neither
      // gone nor late: the reader is set down on the fold, as one on those
      // rows is when it arrives.
      if (foldHoldsSavedPlace()) {
        landOnFold();
        return;
      }
      if (rawSavedTabState === null) return;
      // Re-seating the slice unmounts the readable tail. Check the full
      // transcript first, including the owner of a saved turn part.
      const revealSavedRow = (key: string): boolean => {
        if (phoneRestore) {
          const row = chatRows.find((candidate) => candidate.key === key);
          if (row?.kind === "placeholder" && parkColdRow(row)) return true;
        }
        return revealRowInSlice(key, () => undefined, null) !== "unchanged";
      };
      if (revealSavedRow(anchorId)) return;
      const rowKeys = chatRows.map((row) => row.key);
      if (savedAnchorTurnWasSplit(rawSavedTabState, rowKeys)) {
        replaySplitTurnAnchor(rawSavedTabState, rowKeys);
        return;
      }
      const owner = savedChatTabAnchorRowKey(rawSavedTabState, rowKeys);
      if (owner !== null && owner !== anchorId && revealSavedRow(owner)) return;
      const ownerIndex =
        owner === null ? undefined : rowIndexByKeyRef.current.get(owner);
      if (ownerIndex === undefined) {
        if (everyRowIsNamed)
          restoreCompletedWindowNeighbor(rawSavedTabState, rowKeys);
        return;
      }
      const ownerRow = listRows[ownerIndex];
      if (ownerRow.kind !== "placeholder") {
        resolveServedOwner(ownerRow);
        return;
      }
      // The saved index used the expanded list. Demand the owning ordinal
      // directly, then replay the original part key and offset after hydration.
      awaitColdRow(ownerRow, ownerIndex);
      return;
    }
    const row = listRows[index];
    if (row.kind === "placeholder") {
      awaitColdRow(row, index);
      return;
    }
    restoreSavedPosition(anchorId, rawSavedTabState, {
      isAborted: () => pendingHydrationRestoreAnchorIdRef.current === null,
      onValidated: () => {
        pendingHydrationRestoreAnchorIdRef.current = null;
        releaseParkedRow();
        forgetPendingHydrationRestore(identity);
      },
      onExhausted: () => undefined,
    });
  }, [
    baselineEpoch,
    chatRows,
    activityTargets,
    waitingForActivity,
    everyRowIsNamed,
    fullscreenPinnedRowKeys,
    identity,
    initialParkAtEnd,
    instanceId,
    isSavedTurnPart,
    phoneRestore,
    readerSession,
    readerBaselineIsCurrent,
    holdTranscriptOrdinal,
    releaseParkedRow,
    transcriptWindow,
    hydrationSequence,
    landOnFold,
    listRows,
    placeColdRestore,
    onVisibleOrdinalRangeChange,
    rawSavedTabState,
    restoreSavedPosition,
    revealRowInSlice,
    visible,
  ]);

  const holdActivityTarget = useCallback(
    (messageId: string) => {
      if (!holdTranscriptOrdinal) return undefined;
      const ordinal = skeletonOrdinalByRowId(rowSkeleton).get(messageId);
      if (ordinal === undefined) return undefined;
      // Old history can cover the entire line before it has any targets.
      const fact = rowSkeleton[ordinal]?.outside;
      if (
        !activityTargetsRef.current.has(messageId) &&
        (!fact || fact.kind === "end")
      )
        return undefined;
      return holdJumpRow(holdTranscriptOrdinal, ordinal);
    },
    [holdTranscriptOrdinal, rowSkeleton],
  );

  const onMinimapItemSelect = useCallback(
    (messageId: string): void => {
      if (!activityTargetsRef.current.has(messageId)) {
        navigateToMessage(messageId, false, true, null);
        return;
      }
      onReaderMovedRef.current?.();
      const superseded = pendingScrollRequestLandingRef.current;
      if (superseded) settleScrollRequest(superseded.requestId, "cancelled");
      releaseForExplicitNavigation();
      const landing: PendingScrollRequestLanding = {
        kind: "message",
        source: "minimap",
        requestId: nextLocalLandingIdRef.current--,
        messageId,
        blockId: null,
        glide: false,
        state: "pending",
        holdAt: holdActivityTarget(messageId),
      };
      pendingScrollRequestLandingRef.current = landing;
      if (landScrollRequestRow(landing))
        scrollRequestLandingIssuedRef.current = landing.requestId;
    },
    [
      navigateToMessage,
      holdActivityTarget,
      landScrollRequestRow,
      releaseForExplicitNavigation,
      settleScrollRequest,
    ],
  );

  const takeFindNavigation = useCallback(() => {
    onReaderMovedRef.current?.();
    releaseForExplicitNavigation();
  }, [releaseForExplicitNavigation]);

  // Find scans the records the client HOLDS. On the windowed line that is a
  // subset, so the bar has to say so - a count over a subset presented as a
  // total is wrong in the one direction a reader cannot detect.
  const getFindCoverageMessage = useCallback((): string | null => {
    const window = transcriptWindowRef.current;
    if (window === null) return null;
    return chatFindCoverageMessage(unhydratedRowCount(window));
  }, []);
  // Which index hits describe text the rows do not show, and where they sit.
  // The legacy line holds every record.
  const getFindPlacement = useCallback((): ChatFindTranscriptPlacement => {
    const window = transcriptWindowRef.current;
    return window === null
      ? FULLY_LOADED_TRANSCRIPT
      : chatFindTranscriptPlacement(window);
  }, []);
  // An older index hit is navigated the way a History hit is: the tile's jump
  // resolves it - a row id through the skeleton, a message id through the
  // rows or the host - and hydrates the row. Addressed to this tile, since
  // the chat may be open in another.
  const requestTranscriptJump = useTranscriptJump();
  const requestFindIndexJump = useCallback(
    (messageId: string) =>
      requestTranscriptJump({ kind: "message", messageId }),
    [requestTranscriptJump],
  );
  // The index hit find is confirming: its row is hydrated where it stands, and
  // the client scan then keeps or drops the hit. See `ChatFindIndexReadSource`.
  const [findIndexRead, setFindIndexRead] = useState<ChatFindIndexRead | null>(
    null,
  );
  // A read that lands after the reader moved on must not take them back.
  const getReaderNavigationGeneration = useCallback(
    (): number => anchorUserScrollGenerationRef.current,
    [],
  );

  // Open-as-chat: a card's conversation drawn over the transcript, inside
  // this tile. Find searches only that conversation while it is open.
  const { close: closeSubagentDrillIn } = subagentDrillIn;
  const getSubagentViewRoot = useCallback(
    (): HTMLElement | null => subagentViewScrollRef.current,
    [],
  );

  const getFirstRowKey = useCallback(
    (): string | null => chatRowsRef.current.at(0)?.key ?? null,
    [],
  );
  const getTopVisibleMessageId = useCallback((): string | null => {
    const list = chatTimelineRef.current?.getState();
    const start = list?.start ?? 0;
    if (listStartRef.current + start === 0) {
      // While all of the first row shows, so does the end of what is above it.
      const row: unknown = list?.elementAtIndex(0);
      const top = getScroller()?.getBoundingClientRect().top ?? 0;
      const passed =
        row instanceof Element && row.getBoundingClientRect().top < top;
      if (!passed) return null;
    }
    const seen = chatRowsRef.current.slice(listStartRef.current + start);
    const loaded = seen.find((row) => row.kind === "hydrated");
    return loaded?.model.id ?? seen.at(0)?.key ?? null;
  }, [getScroller]);
  const drawnReplyQuote = useDrawnReplyQuoteReader();
  const isBotConversationRow = useCallback(
    (message: ChatMessageModel): boolean =>
      courierSkin &&
      (oldHistoryCutNow === null ||
        !isOldHistoryRow(oldHistoryCutNow, message)),
    [courierSkin, oldHistoryCutNow],
  );
  const {
    onRenderedDataChange: onChatFindRenderedDataChange,
    scheduleMountedHighlightSync: scheduleChatFindMountedHighlightSync,
    indexDemand: chatFindIndexDemand,
    setIndexAnswer: setChatFindIndexAnswer,
    onTranscriptLandingSettled: onChatFindTranscriptLandingSettled,
    onIndexReadFailed: onChatFindIndexReadFailed,
    onIndexReadHidden: onChatFindIndexReadHidden,
  } = useChatFindController({
    pieces: activityPieces,
    instanceId,
    messages: renderedMessages,
    messagesRef: renderedMessagesRef,
    transcriptRef: messagesRef,
    backgroundToolBlockIds,
    backgroundToolBlockIdsRef,
    splitLongTurns,
    drawnReplyQuote,
    isBotConversationRow,
    getFindCoverageMessage,
    getFindPlacement,
    requestIndexJump: requestFindIndexJump,
    requestIndexRead: setFindIndexRead,
    rowIndexByKeyRef,
    getFirstRowKey,
    getTopVisibleMessageId,
    visible,
    revealRowInSlice,
    openFoldOverRow,
    getScroller,
    scrollToLocation: issueFreeTimelineNavigation,
    cancelManualNavigation: takeFindNavigation,
    getNavigationGeneration: getReaderNavigationGeneration,
    setScrolledActiveUserMessageIdIfChanged,
    openSubagentId: subagentDrillIn.openId,
    getSubagentViewRoot,
  });
  useLayoutEffect(() => {
    findLandingSettledRef.current = onChatFindTranscriptLandingSettled;
  }, [onChatFindTranscriptLandingSettled]);
  // Whether the index has anything to answer moves with hydration only, not
  // with every streaming token that re-renders the transcript.
  const chatFindIndexHasUnhydratedRows = useMemo(
    () => transcriptWindow !== null && unhydratedRowCount(transcriptWindow) > 0,
    [transcriptWindow],
  );

  // Viewport-driven hydration (slice C of the windowed line): translate the
  // list's visible ROW indexes into the ordinal range they cover and report
  // upward, where the session store folds it into `planTranscriptHydration`.
  // Keep one callback identity for LegendList's passive callback slot. The
  // library can run a new-data layout pass before installing a changed callback
  // prop; closing over `listRows` would therefore pair new indexes with old
  // rows. `useInsertionEffect` refreshes this ref before any child layout
  // callback in the commit, while the stable callback avoids the slot race.
  const lastTimelineVisibleRowsRef = useRef<{
    readonly boundaryKeys: VisibleRowBoundaryKeys | null;
    readonly published: ViewportRange | null;
    readonly extended: boolean;
  } | null>(null);

  const frozen = transcriptWindow?.turns?.frozen;
  const seats = transcriptWindow?.turnLayout?.rows;
  // Keep the measured controls in place but never send an action for a
  // model awaiting proof. Wheel and touch scrolling stay on the live list.
  const guardFrozenAction = useCallback(
    (event: SyntheticEvent) => {
      if (!frozen || !seats || !(event.target instanceof Element)) return;
      if ("key" in event && event.key !== "Enter" && event.key !== " ") return;
      const row = event.target.closest<HTMLElement>(
        "[data-message-id][data-row-key]",
      );
      const id = row?.dataset.messageId;
      const turn = id && publishedRowOwners(seats).get(id);
      if (turn && frozen.has(turn)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    [frozen, seats],
  );

  const rowStartRef = useRef<((key: string) => HeldRowStart) | null>(null);
  const canRememberScreen =
    visible &&
    transcriptWindow !== null &&
    (transcriptWindow.turns !== undefined || transcriptWindow.rowCount > 0) &&
    (activityLines.size === 0 ||
      (transcriptWindow.skeletonComplete && !transcriptWindow.invalidated));
  const preservePartialScreen =
    transcriptWindow &&
    !transcriptWindow.turns &&
    (!transcriptWindow.skeletonComplete || transcriptWindow.invalidated);
  const rememberScreen = useCallback(() => {
    if (!canRememberScreen || chatRows !== projectedRows) return;
    if (preservePartialScreen && screenFor(screenOwner, identity)) return;
    const state = chatTimelineRef.current?.getState();
    if (
      !state ||
      state.start < 0 ||
      state.end >= listRows.length ||
      state.keyAtIndex(state.start) !== listRows[state.start]?.key ||
      state.keyAtIndex(state.end) !== listRows[state.end]?.key
    )
      return;
    const tail = chatRows.at(-1);
    rememberDrawnScreen({
      window: transcriptWindow,
      rowStart: rowStartRef.current,
      owner: screenOwner,
      pinned: fullscreenPinnedRowKeysRef.current,
      stream: transcriptWindow.screenStream,
      identity,
      rows: listRows,
      first: state.start,
      last: state.end,
      epoch: transcriptWindow.epoch,
      atEnd: resolvedRowSlice.start + state.end === chatRows.length - 1,
      rowCount: transcriptWindow.rowCount,
      tail: activityTail(tail, renderedMessages),
      foldEnd: closedFoldEnd(chatRows),
    });
  }, [
    identity,
    listRows,
    canRememberScreen,
    preservePartialScreen,
    screenOwner,
    transcriptWindow,
    chatRows,
    projectedRows,
    resolvedRowSlice.start,
    renderedMessages,
  ]);
  const rememberScreenRef = useRef(rememberScreen);
  useInsertionEffect(() => {
    rememberScreenRef.current = rememberScreen;
  }, [rememberScreen]);
  useLayoutEffect(rememberScreen, [rememberScreen]);

  // In a Focused view on the ordinary index a whole page of work may
  // disappear when its bodies arrive. Only the viewport, never the buffer
  // alone, can ask to look further back. Keep the real eviction bounds.
  const canFill =
    projectBotRows &&
    transcriptWindow?.focused === null &&
    transcriptWindow.skeletonComplete &&
    chatRows === projectedRows &&
    rowView !== null &&
    rowView.withheldRowIds.size > 0;
  const fill = useCallback(
    (range: OrdinalRange | null): ViewportRange | null => {
      if (canFill && !visible) return null;
      if (
        !range ||
        range.runs !== undefined ||
        !canFill ||
        scrollMode !== "following-end" ||
        !isAtEndRef.current ||
        isReattachSuppressed() ||
        isFollowCorrectionSuppressed() ||
        isTailOutsideList() ||
        scrollRequestRef.current ||
        pendingScrollRequestLandingRef.current
      )
        return range;
      const end = visibleSilentGapEnd(
        chatTimelineRef.current?.getState(),
        listRows,
        rowView.withheldRowIds,
        transcriptWindow,
      );
      return end === null
        ? range
        : pageAboveSilentTail(range, transcriptWindow, oldHistoryCutNow, end);
    },
    [
      canFill,
      visible,
      rowView,
      scrollMode,
      isFollowCorrectionSuppressed,
      isReattachSuppressed,
      isTailOutsideList,
      listRows,
      oldHistoryCutNow,
      transcriptWindow,
    ],
  );
  const fillRef = useRef(fill);
  useInsertionEffect(() => {
    fillRef.current = fill;
  }, [fill]);

  const visibleDemand =
    activityTargets.size > 0 ? activityOrdinalRange : visibleOrdinalRange;
  const onChatTimelineVisibleRowsChange = useCallback(
    (
      fromIndex: number,
      toIndex: number,
      topIndex: number,
      bottomIndex: number,
    ): void => {
      const picture = heldScreenRef.current;
      if (picture) {
        const key = listRowsRef.current[fromIndex]?.key;
        if (movingInPicture.current && key) {
          setMovedReader((previous) =>
            previous?.token === picture.token && previous.key === key
              ? previous
              : { token: picture.token, key },
          );
        }
        onVisibleOrdinalRangeChange(picture.demand);
        return;
      }
      rememberScreenRef.current();
      const currentRows = listRowsRef.current;
      const baseRange = visibleDemand(currentRows, fromIndex, toIndex);
      const demand = extendVisibleOrdinalRangeForHydratedOmittedRows({
        range: baseRange,
        nextDrawnOrdinal: nextDrawnOrdinal(
          chatRowsRef.current,
          listStartRef.current + toIndex,
        ),
        sandboxLineEnd: visibleSandboxLineEnd(
          currentRows,
          fromIndex,
          toIndex,
          lineEndsRef.current,
        ),
        transcript: visibleTailTranscriptRef.current,
        dependentOmittedRowIds: dependentOmittedRowIdsRef.current,
        exchangePeers: exchangePeersRef.current,
      });
      const effectiveRange = fillRef.current(demand);
      lastTimelineVisibleRowsRef.current = {
        boundaryKeys: boundaryKeysForVisibleRows(
          currentRows,
          fromIndex,
          toIndex,
        ),
        published: effectiveRange,
        extended: !sameOrdinalRange(baseRange, effectiveRange),
      };
      onVisibleOrdinalRangeChange(effectiveRange);
      const top = currentRows.at(topIndex);
      onTopMessageChangeRef.current?.(
        top?.kind === "hydrated" ? top.model.id : null,
      );
      const conversation = conversationViewportRef.current;
      if (conversation) {
        const bottom =
          bottomIndex < 0 ? undefined : currentRows.at(bottomIndex);
        conversation.onBottomMessageChange(
          bottom?.kind === "hydrated" ? bottom.model.id : null,
        );
      }
      checkRowSlice(false);
    },
    [checkRowSlice, onVisibleOrdinalRangeChange, setMovedReader, visibleDemand],
  );

  const usedDrawnScreen = useRef(false);
  const mayExtendRange =
    activityTargets.size > 0 ||
    dependentOmittedRowIds.size > 0 ||
    lineEnds.size > 0;
  // When a newly hydrated row collapses into the last drawn row before it
  // (`joinSandboxesAcrossRows` / `joinCourierLinesAcrossRows` /
  // `joinFailuresAcrossRows` /
  // `withoutHiddenRequestAnswers`), `listRows` keeps the same keys so
  // LegendList fires no viewability callback. Re-publish the extended visible
  // range from the committed list's current buffered bounds (or remapped
  // boundary keys if a prefix shifted) so eviction keeps protecting the
  // collapsed rows without replaying stale numeric indexes.
  useLayoutEffect(() => {
    const last = lastTimelineVisibleRowsRef.current;
    const wasHeld = usedDrawnScreen.current;
    usedDrawnScreen.current = chatRows !== projectedRows;
    // The displayed rows can change, and a row under the line can load,
    // without a scroll or a new count.
    if (isUnreadReplyWatched()) {
      if (heldScreen || wasHeld) syncUnreadChip();
      else scheduleUnreadChipSync(undefined);
    }
    if (heldScreen) {
      onVisibleOrdinalRangeChange(heldScreen.demand);
      return;
    }
    if (last === null) return;
    const refresh = viewportRefresh(
      mayExtendRange,
      last.extended,
      wasHeld,
      canFill,
    );
    if (refresh === "skip") return;
    const bounds = resolveCommittedVisibleRowBounds({
      state: chatTimelineRef.current?.getState(),
      rows: listRows,
      indexByKey: listIndex,
      fallback: last.boundaryKeys,
    });
    if (bounds === null) return;
    const baseRange = visibleDemand(listRows, bounds.fromIndex, bounds.toIndex);
    const demand = extendVisibleOrdinalRangeForHydratedOmittedRows({
      range: baseRange,
      nextDrawnOrdinal: nextDrawnOrdinal(
        chatRows,
        resolvedRowSlice.start + bounds.toIndex,
      ),
      sandboxLineEnd: visibleSandboxLineEnd(
        listRows,
        bounds.fromIndex,
        bounds.toIndex,
        lineEnds,
      ),
      transcript: transcriptWindow,
      dependentOmittedRowIds,
      exchangePeers,
    });
    const effectiveRange = fill(demand);
    const extended = !sameOrdinalRange(baseRange, effectiveRange);
    // A completed index can enable filling without exposing a gap. Leave
    // ordinary bounds to the list's visibility callback. Reporting the
    // buffer again here looks like a scroll up and fetches another page.
    if (refresh === "check-fill" && !extended) return;
    const boundaryKeys = boundaryKeysForVisibleRows(
      listRows,
      bounds.fromIndex,
      bounds.toIndex,
    );
    if (
      !wasHeld &&
      sameOrdinalRange(last.published, effectiveRange) &&
      last.extended === extended
    ) {
      lastTimelineVisibleRowsRef.current = {
        boundaryKeys,
        published: last.published,
        extended: last.extended,
      };
      return;
    }
    lastTimelineVisibleRowsRef.current = {
      boundaryKeys,
      published: effectiveRange,
      extended,
    };
    onVisibleOrdinalRangeChange(effectiveRange);
  }, [
    mayExtendRange,
    visibleDemand,
    canFill,
    fill,
    chatRows,
    projectedRows,
    heldScreen,
    isUnreadReplyWatched,
    syncUnreadChip,
    scheduleUnreadChipSync,
    dependentOmittedRowIds,
    exchangePeers,
    lineEnds,
    listIndex,
    listRows,
    onVisibleOrdinalRangeChange,
    resolvedRowSlice.start,
    transcriptWindow,
  ]);

  // A streaming reply can resize every frame. Check the list's measured
  // positions first, so an unchanged reader never pays for DOM measurements
  // of fallback rows and paragraphs. A partial layout has no new position.
  const readingPositionChanged = useCallback((): boolean => {
    const list = chatTimelineRef.current;
    if (!list) return false;
    const node = getScrollableNodeOrNull(list);
    if (!isLaidOutScrollNode(node)) return false;
    // The browser can move before the scroll report reaches the list.
    // Leave that new position to the synchronous scroll handler.
    if (
      lastVisibleScrollTopRef.current !== null &&
      node.scrollTop !== lastVisibleScrollTopRef.current
    )
      return false;
    const state = {
      positionAtIndex: list.getState().positionAtIndex,
      scroll: node.scrollTop,
      topOffsetAdjustment: listTopOffsetAdjustmentRef.current,
    };
    const key = viewportAnchorRowKey(state, listRowsRef.current);
    if (key === null || isUnplacedRowKey(key)) return false;
    const index = rowIndexByKeyRef.current.get(key);
    if (index === undefined) return false;
    const saved = lastVisibleScrollSnapshotRef.current;
    return (
      saved?.anchorMessageId !== key ||
      saved.anchorIndex !== index + resolvedRowSliceRef.current.start ||
      saved.offset !==
        captureChatFreeScrollingOffset({ getState: () => state }, index)
    );
  }, []);

  // LegendList can queue its size pass *after* onItemSizeChanged. Read
  // the measured position in the following frame, even if growth above
  // and shrinkage below cancel and no scroll event follows.
  const anchorRefreshRef = useRef<{
    snapshot: typeof lastVisibleScrollSnapshotRef.current;
    generation: number;
    trailing: boolean;
    cancel: () => void;
  } | null>(null);
  useLayoutEffect(() => {
    return () => {
      anchorRefreshRef.current?.cancel();
      anchorRefreshRef.current = null;
    };
  }, [visible, courierSkin]);

  // Measure during a stationary press. The pane can disappear before
  // a release has a frame to run.
  const refreshReadingPosition = useCallback((): void => {
    const snapshot = lastVisibleScrollSnapshotRef.current;
    if (!wasSurfaceVisibleRef.current || snapshot?.mode !== "free-scrolling")
      return;
    const generation = readerPositionGenerationRef.current;
    const pending = anchorRefreshRef.current;
    // A reply can grow every frame. Keep the first deadline and fold any
    // further measurements into one trailing read of the settled layout.
    if (pending?.snapshot === snapshot && pending.generation === generation) {
      pending.trailing = true;
      return;
    }
    pending?.cancel();
    const refresh = {
      snapshot,
      generation,
      trailing: false,
      cancel: scheduleChatTimelineDoubleRaf(save),
    };
    anchorRefreshRef.current = refresh;

    function save(): void {
      anchorRefreshRef.current = null;
      if (
        !wasSurfaceVisibleRef.current ||
        generation !== readerPositionGenerationRef.current ||
        timelineScrollModeRef.current !== "free-scrolling" ||
        pendingScrollRequestLandingRef.current !== null ||
        inFlightNavigationSettleRef.current !== null ||
        pendingTranscriptJumpRef.current ||
        lastVisibleScrollSnapshotRef.current !== refresh.snapshot
      )
        return;

      if (readingPositionChanged()) captureLastVisibleScrollSnapshot();
      if (refresh.trailing) {
        refresh.snapshot = lastVisibleScrollSnapshotRef.current;
        refresh.trailing = false;
        refresh.cancel = scheduleChatTimelineDoubleRaf(save);
        anchorRefreshRef.current = refresh;
      }
    }
  }, [captureLastVisibleScrollSnapshot, readingPositionChanged]);

  // A retained list can finish measuring while hidden. Check it once
  // when shown, without restarting cancelled work on a view switch.
  const refreshOnReveal = useEffectEvent(refreshReadingPosition);
  useLayoutEffect(() => {
    if (visible) refreshOnReveal();
  }, [visible]);

  const onChatTimelineItemSizeChanged = useCallback((): void => {
    onTimelineItemSizeChanged();
    refreshReadingPosition();
  }, [onTimelineItemSizeChanged, refreshReadingPosition]);

  // Use the exact slice handed to ChatTimeline. A bot can project away
  // every message, and a closed divider can be the only item left.
  const empty = listRows.length === 0;
  const foldOnly =
    listRows.length === 1 && listRows[0].kind === "fold" && !listRows[0].open;
  useLayoutEffect(() => {
    if (!visible || systemOverlayActive) return;
    return watchOpenSurface(instanceId, epicId, taskId, (finish) => {
      let cancel: (() => void) | undefined;
      let stopped = false;
      const rows = new Set<Element>();
      const check = (): void => {
        if (stopped) return;
        if (isTileSurfacePaintHeld(instanceId) || (!empty && !rows.size)) {
          cancel?.();
          cancel = undefined;
          return;
        }
        if (cancel) return;
        cancel = scheduleChatTimelineDoubleRaf(() => {
          cancel = undefined;
          if (stopped || isTileSurfacePaintHeld(instanceId)) return;
          if (empty) return finish("empty");
          const viewport = getScroller()?.getBoundingClientRect();
          if (!viewport) return;
          let hidden = false;
          for (const row of rows) {
            if (rowIntersectsViewport(row, viewport)) {
              // The list measures intersecting rows under opacity zero. Revealing
              // them need not change their intersection or the tile paint hold.
              if (
                typeof row.checkVisibility === "function" &&
                !row.checkVisibility({
                  checkOpacity: true,
                  checkVisibilityCSS: true,
                })
              ) {
                hidden = true;
                continue;
              }
              finish(foldOnly ? "folded" : "painted");
              return;
            }
          }
          if (hidden) check();
        });
      };
      // LegendList mounts buffered rows too. Let the browser intersect actual
      // rows with all clipping ancestors, including the scroller.
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (
            entry.isIntersecting &&
            entry.intersectionRect.height > 0 &&
            entry.intersectionRect.width > 0
          )
            rows.add(entry.target);
          else rows.delete(entry.target);
        }
        check();
      });
      const unsubscribe = subscribeTileSurfacePaintHold(instanceId, check);
      if (empty) {
        check();
      } else if (foldOnly) {
        firstRowMount.current = (row) => {
          if (row === foldRow.current) observer.observe(row);
        };
        if (foldRow.current) observer.observe(foldRow.current);
      } else {
        const selector = "[data-message-id][data-row-key]";
        firstRowMount.current = (element) => {
          const row = element.matches(selector)
            ? element
            : element.querySelector(selector);
          if (row) observer.observe(row);
        };
        getScroller()
          ?.querySelectorAll(selector)
          .forEach((row) => observer.observe(row));
      }
      return () => {
        stopped = true;
        firstRowMount.current = null;
        unsubscribe();
        observer.disconnect();
        cancel?.();
      };
    });
  }, [
    empty,
    epicId,
    foldOnly,
    getScroller,
    instanceId,
    systemOverlayActive,
    taskId,
    visible,
  ]);

  const onChatTimelineRowMount = useCallback(
    (messageId: string, row: HTMLElement | null): void => {
      if (row) {
        firstRowMount.current?.(row);
        if (
          messageId === coldHandoff &&
          messageId === pendingHydrationRestoreAnchorIdRef.current
        ) {
          const list = chatTimelineRef.current;
          handoffBodyRef.current ??= captureCourierAnchorBodyInset({
            courierSkin,
            list,
            mode: "free-scrolling",
            key: messageId,
            outerOffset: rawSavedTabState?.offset ?? 0,
          });
          measureDividerRow(list, messageId);
        }
        const pending = pendingScrollRequestLandingRef.current;
        if (pending?.messageId === messageId) {
          const target = row.querySelector<HTMLElement>("[data-row-key]");
          if (target?.dataset.rowKey)
            activeNavigationSettleCleanupRef.current?.onDividerLayout?.(
              target.dataset.rowKey,
              target,
            );
        }
        onRowsDrawn?.();
      }
      scheduleChatFindMountedHighlightSync();
      blockReveal.onRowMount(messageId);
    },
    [
      blockReveal,
      coldHandoff,
      courierSkin,
      rawSavedTabState,
      onRowsDrawn,
      scheduleChatFindMountedHighlightSync,
    ],
  );
  useEffect(() => {
    if (empty || foldOnly) onRowsDrawn?.();
  }, [empty, foldOnly, onRowsDrawn]);

  const placeholderPaintLog = useMemo(
    () => ({
      epicId,
      chatId: taskId,
      botView: courierSkin,
      visible,
      atEndRef: isAtEndRef,
      transcriptRef: visibleTailTranscriptRef,
      getScroller,
    }),
    [courierSkin, epicId, getScroller, taskId, visible],
  );

  // The controller does not diff message arrays to decide scrolling - append,
  // prepend, reorder/weave, in-place update, and suffix replacement all flow
  // directly into LegendList's own static `maintainScrollAtEnd`/
  // `maintainVisibleContentPosition` configuration (behavior contract: "one
  // edge, one rule"). This effect only keeps the restoration viewport-tracker
  // and find's rendered-data index in sync with a new `messages` reference.
  useLayoutEffect(() => {
    scheduleActiveViewportUpdate(
      timelineScrollModeRef.current === "following-end",
    );
    onChatFindRenderedDataChange();
  }, [listRows, scheduleActiveViewportUpdate, onChatFindRenderedDataChange]);

  const watchRequestAbort = useCallback(
    (signal: AbortSignal | undefined, requestId: number) => {
      if (signal === undefined) return undefined;
      const cancel = () => {
        if (pendingScrollRequestLandingRef.current?.requestId !== requestId)
          return;
        const action = activeNavigationSettleCleanupRef.current;
        if (
          action?.owner === "request" &&
          scrollRequestLandingIssuedRef.current === requestId
        ) {
          action.cancel();
          if (activeNavigationSettleCleanupRef.current === action) {
            activeNavigationSettleCleanupRef.current = null;
            chatTimelineRef.current?.cancelPendingScroll();
          }
        }
        settleScrollRequest(requestId, "cancelled");
      };
      signal.addEventListener("abort", cancel, { once: true });
      return () => signal.removeEventListener("abort", cancel);
    },
    [settleScrollRequest],
  );

  useLayoutEffect(() => {
    const request = scrollRequestRef.current;
    if (request === null || request.jump?.signal.aborted) return;
    if (handledScrollRequestIdRef.current === request.requestId) return;
    handledScrollRequestIdRef.current = request.requestId;
    // A jump from outside the tile targets the transcript: an open-as-chat
    // view covering it would hide where the jump lands.
    closeSubagentDrillIn();
    if (quoteGlideOutsideItsView(request, botChatView(courierSkin))) {
      // A reply quote's jump belongs to the view it was pressed in. The
      // chat's other view, mounted by a switch while it was on its
      // way, keeps its own place and retires it: it was never this list's
      // pending landing, so the tile is told directly.
      reportScrollRequestCancelled(request.requestId);
      scrollRequestRef.current = null;
      return;
    }
    // A newer request supersedes whatever the previous one was still doing.
    const superseded = pendingScrollRequestLandingRef.current;
    if (superseded !== null)
      settleScrollRequest(superseded.requestId, "cancelled");
    if (request.kind === "end") {
      // The owner sends the reader to the end, as a message they send does:
      // the chip is not owed after it.
      unreadChipArmedRef.current = false;
      unreadChipRetiredRef.current = true;
      setUnreadChipSide(null);
      scrollToEnd(
        request.animated ?? true,
        "end-request",
        () => request.jump?.signal.aborted !== true,
        () => onEndRequestTaken?.(request.requestId),
      );
      scrollRequestRef.current = null;
      return;
    }
    const messageId =
      request.kind === "boundary" ? request.rowId : request.messageId;
    const blockId = request.kind === "boundary" ? null : request.blockId;
    const stopJump = watchRequestAbort(request.jump?.signal, request.requestId);
    const landing: PendingScrollRequestLanding = {
      kind: request.kind,
      viewOffset: request.viewOffset,
      source: "owner",
      requestId: request.requestId,
      holdAt: holdActivityTarget(messageId),
      ...(stopJump === undefined ? {} : { stopJump }),
      jump: request.jump,
      messageId: messageId,
      blockId: resolvedScrollBlockId(blockId),
      ...quoteLandingGlide(request),
      // A request can arrive at a tile that is already concealed, and nothing
      // on this path reads `visible`. Issuing it into a box this tile's own
      // hide collapsed is the same defect the hide-time suspension exists for,
      // reached by its other entrance, so it starts parked and the show issues
      // it. Only a RECORDED collapsed hide parks it: a tile merely mounted
      // hidden has none, and keeps the behaviour it has without this.
      state: concealedWithCollapsedBoxRef.current ? "suspended" : "pending",
    };
    // Same prelude as `navigateToMessage`: a cross-tile jump is an explicit
    // navigation, so it releases any pending hydration restore and the live
    // follow before registering this landing, and the ring paints at issue so
    // an already-in-view target rings immediately (re-armed on real landing).
    releaseForExplicitNavigation();
    pendingScrollRequestLandingRef.current = landing;
    setScrolledActiveUserMessageIdIfChanged(messageId);
    if (ringsAtIssue(request, landing.glide && motionEnabledRef.current)) {
      const drawn = drawnChatBlock(renderedMessagesRef.current, landing);
      showNavigationHighlight(drawn.messageId, drawn.blockId);
    } else clearNavigationHighlight();
    // Deliberately NOT the animated `navigateToMessage` path: the landing
    // effect right below issues `landScrollRequestRow` in this same commit,
    // and keeps retrying while the row key is not rendered yet.
    scrollRequestRef.current = null;
  }, [
    closeSubagentDrillIn,
    clearNavigationHighlight,
    courierSkin,
    holdActivityTarget,
    releaseForExplicitNavigation,
    reportScrollRequestCancelled,
    onEndRequestTaken,
    scrollRequest?.requestId,
    scrollToEnd,
    setScrolledActiveUserMessageIdIfChanged,
    settleScrollRequest,
    watchRequestAbort,
    showNavigationHighlight,
  ]);

  // A request whose row was not in the rendered index when it arrived (cold
  // row on the windowed line, a tile that learned about the message before
  // its own stream delivered it, or an out-of-slice reveal held back by a
  // pinned row) is re-attempted as the rows or pin set change, rather than
  // burned. Only while it has not been ISSUED: an issued landing owns its own
  // re-issue loop and re-reads the index itself.
  useLayoutEffect(() => {
    const pending = pendingScrollRequestLandingRef.current;
    if (pending === null) return;
    // A collapsed hide parked this landing, so a row hydrating while the tile
    // is concealed must not re-attempt it into a viewport that cannot answer;
    // the show resumes it. The test is the suspension, never `visible`: with a
    // box that survives concealment this retry runs while hidden on purpose,
    // settles there, and is over before the show - gating it on visibility
    // would carry that placement into the reader's view instead.
    if (pending.state === "suspended") return;
    if (scrollRequestLandingIssuedRef.current === pending.requestId) return;
    if (pending.source !== "new-line" && pending.holdAt) {
      if (transcriptWindow?.unavailableRowIds.includes(pending.messageId)) {
        settleScrollRequest(pending.requestId, "exhausted");
        return;
      }
      pending.holdAt(
        skeletonOrdinalByRowId(rowSkeleton).get(pending.messageId) ?? null,
      );
    }
    // An unrelated range may hydrate the old target before the recount
    // confirms its identity. Retry on the answer as well as on row changes.
    if (
      pending.unread &&
      (unreadReport?.pending || transcriptWindow?.invalidated)
    )
      return;
    if (landScrollRequestRow(pending)) {
      scrollRequestLandingIssuedRef.current = pending.requestId;
    }
  }, [
    fullscreenPinnedRowKeys,
    landScrollRequestRow,
    listRows,
    activityTargets,
    rowSkeleton,
    settleScrollRequest,
    transcriptWindow?.unavailableRowIds,
    scrollRequest?.requestId,
    unreadReport?.pending,
    transcriptWindow?.invalidated,
  ]);

  // --- Transcript completion signal ----------------------------------------

  // The transcript observer uses the store's provenance to identify live
  // completions. They feed both the shared region and the "New reply" latch;
  // the separate fallback observer never changes that latch. It reads the rows
  // this view keeps, so a bot turn the bot view hides announces nothing, and
  // before they join: a turn's last row carries its completion even when what
  // it holds is drawn on an earlier row's line.
  // A turn with only quiet lines, shortcuts or unconfirmed posts has no reply to
  // announce, mark as new or read aloud.
  const replyMessages = useMemo(
    () =>
      courierSkin && rowsInView.some(isSilentRow)
        ? replyRows(rowsInView)
        : rowsInView,
    [courierSkin, rowsInView],
  );
  const announcement = useChatAnnouncements({
    messages: replyMessages,
    baselineEpoch,
    coldRewrittenMessageIds,
    hydrationSequence,
  });
  // The pill reads only rows on screen: an old turn ending inside a closed
  // fold is no new reply.
  const newestCompletionFolded = useRef(false);
  useLayoutEffect(() => {
    const newest = replyMessages.findLast(
      (message) => message.role === "assistant",
    );
    newestCompletionFolded.current =
      newest !== undefined && hiddenByFold(newest);
  }, [hiddenByFold, replyMessages]);
  useLayoutEffect(() => {
    if (announcement === null) return;
    // Turn completion below the fold stays anchored - no
    // auto-reveal. The pill flips to "New reply" instead, unless the reader
    // is already at the tail (nothing to signal).
    if (timelineScrollModeRef.current === "following-end") return;
    if (newestCompletionFolded.current) return;
    setUnseenUpdate("completion");
  }, [announcement]);

  const sourceTail = useRef<OutsideArrivalTail | null>(null);
  useLayoutEffect(() => {
    if (!foldsActivity) return;
    const previous = sourceTail.current;
    const key = unfoldedChatRows.at(-1)?.key;
    if (!key || isUnplacedRowKey(key)) return;
    const sameSession = previous?.baselineEpoch === baselineEpoch;
    if (sameSession && previous.key === key) return;
    const arrived =
      sameSession &&
      appendedOutsideArrival(unfoldedChatRows, previous, activityTargets);
    // A replacement stream can omit the last line briefly. Compare the
    // complete replacement to the last real tail instead of that gap.
    if (!arrived && transcriptWindow && !everyRowIsNamed) return;
    sourceTail.current = { key, baselineEpoch };
    if (arrived && timelineScrollModeRef.current !== "following-end")
      setUnseenUpdate((prior) => prior ?? "arrival");
  }, [
    activityTargets,
    baselineEpoch,
    everyRowIsNamed,
    foldsActivity,
    transcriptWindow,
    unfoldedChatRows,
  ]);

  // --- Stateful scroll-to-end pill -------------------------------------------

  // The last reply this view draws: a bot turn the bot view hides neither
  // runs nor rests as far as its reader is concerned.
  const lastAssistantMessage = replyMessages
    .filter((message) => message.role === "assistant" && !hiddenByFold(message))
    .at(-1);
  const turnRunning =
    lastAssistantMessage !== undefined &&
    lastAssistantMessage.completedAt === null;
  // The turn finishing releases a reader the end fell onto while it ran.
  useLayoutEffect(() => {
    if (!turnRunning) followLatchRef.current?.reconcileTurnAtRest();
  }, [turnRunning]);
  useStopReadingOnNewReply(instanceId, lastAssistantMessage?.id ?? null);
  const contextWorkingVerb = use(WorkingVerbContext);
  const workingVerb =
    contextWorkingVerb ??
    pickWorkingVerb(lastAssistantMessage?.workingVerbSeed ?? taskId);
  // Behavior contract: pill visibility mirrors the latch's single live
  // follow authority: immediate hide at the edge and immediate show on the
  // first confirmed reader departure.
  const goToUnreadLine = useCallback((): void => {
    const line = unreadLineRef.current;
    if (line !== null) landOnUnreadLine(line);
  }, [landOnUnreadLine]);
  const scrollToEndPillState = resolveScrollToEndPillState({
    visible:
      showScrollToBottom || conversationViewport?.endOutsideRows === true,
    turnRunning,
    unseenUpdate,
    workingVerb,
  });
  // The rail navigates the transcript, which an open-as-chat view covers; it
  // would float over that view (z-40), so it steps aside until the view closes.
  const showTurnMinimap =
    subagentDrillIn.openId === null &&
    shouldMountChatTurnMinimap({
      hasContent,
      shown: minimapShown,
      mobileViewport: isMobileViewport,
    });

  const blankPlaceholders =
    projectBotRows &&
    scrollMode === "following-end" &&
    listRows.at(-1)?.kind === "hydrated";

  const timeline = (
    <PlaceholderPaintLogContext value={placeholderPaintLog}>
      <BlankPlaceholdersContext value={blankPlaceholders}>
        <ChatTimeline
          firstMessageHeader={
            includesFirstMessage ? props.firstMessageHeader : null
          }
          oldHistory={timelineOldHistory}
          rows={listRows}
          rowIndex={listIndex}
          readerAnchor={readerAnchor}
          readerAnchorSourceForProp={readerAnchorSource}
          onReaderAnchorSource={setReaderAnchorSource}
          onVisibleRowRangeChange={onChatTimelineVisibleRowsChange}
          taskTitle={taskTitle}
          backgroundToolBlockIds={backgroundToolBlockIds}
          getMessageActions={getMessageActions}
          nextStepActions={nextStepActions}
          listRef={chatTimelineRef}
          onScroll={handleScroll}
          openingTail={limitOpeningDraw}
          initialScrollAtEnd={initialScrollAtEnd}
          initialParkAtEnd={initialParkAtEnd}
          initialScrollIndex={initialScrollIndexAnchor}
          contentInsetEndAdjustment={endInset}
          onFollowIntentChange={onFollowIntentChange}
          onReaderGesture={handleTimelineReaderGesture}
          onReaderContact={blockReveal.clearReveal}
          followLatchRef={followLatchRef}
          isFollowCorrectionSuppressed={isFollowCorrectionSuppressed}
          resolveSuppressedEndLanding={resolveSuppressedEndLanding}
          isReattachSuppressed={isReattachSuppressed}
          isTailOutsideList={isTailOutsideList}
          isFollowTailRowCurrent={isFollowTailRowCurrent}
          onFollowProofComplete={completeFollowProof}
          followIndexedRowCount={transcriptWindow?.rowCount}
          followOmittedOrdinals={followOmittedOrdinals}
          isFollowIndexedGapOmitted={isFollowIndexedGapOmitted}
          isTranscriptWindowInvalidated={transcriptWindow?.invalidated === true}
          navigationHighlightedMessageId={
            navigationHighlight?.messageId ?? null
          }
          navigationHighlightedBlockId={navigationHighlight?.blockId ?? null}
          navigationHighlightedGeneration={navigationHighlight?.generation}
          rowHeightMemory={rowHeightMemory}
          onItemSizeChanged={onChatTimelineItemSizeChanged}
          onRowMount={onChatTimelineRowMount}
          onListMetricsChange={onListMetricsChange}
          data-testid="chat-messages-scroll"
          data-scroll-mode={scrollMode}
        />
      </BlankPlaceholdersContext>
    </PlaceholderPaintLogContext>
  );
  const transcript = (
    <NewestConnectionNotesContext value={connectionNotes}>
      <FailureAtEndContext value={failureEnd}>{timeline}</FailureAtEndContext>
    </NewestConnectionNotesContext>
  );

  return (
    <ChatOpenStoreScopeProvider value={instanceId}>
      <RequestAnswerPlacementsContext.Provider value={requestAnswers}>
        <ActivityGroupOpenStoreProvider store={activityGroupOpenStore}>
          {/* One menu for the whole transcript, naming the region under the
            pointer: timestamps, activity rows and reasoning blocks
            repeat on every message, and a root per item was a Radix menu per
            row of a long chat. The minimap is inside it too (L-144). */}
          <OpenSubagentAsChatContext.Provider value={subagentDrillIn.open}>
            <LayoutClusterContextMenu>
              <div
                ref={attachTranscript}
                data-chat-empty={empty ? "" : undefined}
                data-testid="chat-transcript-container"
                // The conversation the lower dock's line covers: a press on the
                // line never reaches what it hides here (`chat-lower-dock.tsx`).
                data-chat-transcript=""
                // Ctrl/Cmd+A selects the transcript, not the whole window (#592).
                // Marked here rather than on the chat tile's transcript wrapper: that
                // wrapper also holds the absolutely-positioned lower-surfaces dock
                // (composer, approvals, todo), which must stay out of the selection.
                // The timeline is virtualized, so this covers the mounted rows.
                // While an open-as-chat view covers it the view declares the root
                // instead (an outer root would shadow it), so Ctrl/Cmd+A selects
                // the conversation on screen, not the transcript underneath.
                data-selection-root={
                  subagentDrillIn.openId === null ? "" : undefined
                }
                onPointerDown={handleTranscriptPointerDown}
                onClickCapture={frozen?.size ? guardFrozenAction : undefined}
                onKeyDownCapture={frozen?.size ? guardFrozenAction : undefined}
                onSubmitCapture={frozen?.size ? guardFrozenAction : undefined}
                className={cn(
                  "relative flex-1 overflow-hidden",
                  activityLines.size > 0 &&
                    "max-sm:[&_[data-chat-scroll-pill]]:right-2 max-sm:[&_[data-chat-scroll-pill]]:left-auto max-sm:[&_[data-chat-scroll-pill]]:translate-x-0",
                  railDrawsTurns &&
                    CHAT_TRANSCRIPT_RAIL_ROOM_CLASS[minimapSide],
                )}
                style={
                  readingWidth.maxWidth === undefined
                    ? undefined
                    : ({
                        "--chat-column-max": readingWidth.maxWidth,
                      } as CSSProperties)
                }
              >
                {/* What an open-as-chat view covers is inert while it is open:
                  covering it is visual only, so without this Shift+Tab walks
                  back into the hidden timeline and a screen reader reads both
                  conversations. `contents` leaves the layout untouched. The
                  quote popover stays outside: it serves selections in the
                  view too. Closing drops `inert` in the same commit, before
                  the view's layout effect returns focus to the open control. */}
                <div
                  className="contents"
                  inert={subagentDrillIn.openId !== null}
                >
                  <WebhookRequestArrival messages={messages} />
                  <RevealUnreadReplyContext value={goToUnreadLine}>
                    <ActivityTabContext
                      value={{ epicId, chatId: taskId, instanceId, hostId }}
                    >
                      {/* History and kind may arrive after first paint. Keep the list
                          in one slot while its presentation settles. */}
                      <DetailedUnreadRowContext
                        value={
                          courierSkin ? null : (unreadLine?.rowKey ?? null)
                        }
                      >
                        {!courierSkin && (
                          <DetailedUnreadReport
                            closedOver={closedOutsideRows}
                            rows={chatRows}
                            project={projectForBotView}
                            onUnreadLineChange={setUnreadReport}
                          />
                        )}
                        <CourierThreadProvider
                          enabled={courierSkin}
                          rowStartRef={rowStartRef}
                          closedOver={closedOutsideRows}
                          rows={chatRows}
                          chatId={taskId}
                          onUnreadLineChange={setUnreadReport}
                        >
                          <CourierTouchLayer
                            enabled={courierSkin}
                            holdView={holdCourierView}
                          >
                            <CourierActionRoom
                              enabled={courierSkin}
                              marksAtRight={marksAtRight}
                            >
                              {transcript}
                            </CourierActionRoom>
                          </CourierTouchLayer>
                        </CourierThreadProvider>
                      </DetailedUnreadRowContext>
                    </ActivityTabContext>
                  </RevealUnreadReplyContext>
                  {/* The minimap rail is untappable on touch and its hover-expand
                never fires; hide it below md and reclaim the right edge.
                `contents` keeps the absolutely-positioned rail's layout
                identical on desktop (>=768px). The `side` setting is a user
                preference, not a viewport rule, so it cannot stand in for this. */}
                  {showTurnMinimap ? (
                    <div className="contents max-md:hidden">
                      <ChatTurnMinimap
                        ref={minimapHotspotRef}
                        rows={chatRows}
                        activity={
                          activityTargets.size && !heldScreen
                            ? {
                                source: unfoldedChatRows,
                                opened: openedActivity,
                                targets: activityTargets,
                              }
                            : undefined
                        }
                        listStartRef={listStartRef}
                        transcriptWindow={transcriptWindow}
                        senderFirst={false}
                        inViewRefreshRef={minimapInViewRefreshRef}
                        listRef={chatTimelineRef}
                        atEndRef={isAtEndRef}
                        topOffsetAdjustmentRef={listTopOffsetAdjustmentRef}
                        viewportRef={transcriptContainerRef}
                        bottomInset={endInset}
                        onSelect={onMinimapItemSelect}
                        shown={minimapShown}
                        side={minimapSide}
                        onRailDrawsChange={setRailDrawsTurns}
                      />
                    </div>
                  ) : null}
                  {hasContent ? (
                    <ScrollToEndPill
                      state={scrollToEndPillState}
                      onClick={() => {
                        const newest =
                          conversationViewportRef.current?.requestNewest;
                        if (newest) newest();
                        else scrollToEnd(true, "pill", undefined, undefined);
                      }}
                      bottomOffsetPx={endInset + 4}
                      // A bot's conversation says what the bot is doing in
                      // its working line; its button is only an arrow.
                      variant={courierSkin ? "arrow" : "words"}
                    />
                  ) : null}
                  {unreadLine !== null && unreadChipSide !== null ? (
                    <UnreadLineChip
                      count={unreadLine.count}
                      more={unreadLine.more}
                      side={unreadChipSide}
                      onClick={goToUnreadLine}
                    />
                  ) : null}
                </div>
                {/* Where a quote goes is the surface's (`QuoteSinkContext`):
                  this chat's draft unless a bot's view says otherwise, and
                  nowhere, no quote offered, in a view without a box. */}
                <QuoteArea
                  epicId={epicId}
                  chatId={taskId}
                  containerRef={transcriptContainerRef}
                  active={quoteAreaActive}
                  bottomOverlayInsetPx={endInset}
                  // A task chat's quote goes into its draft, and under an
                  // open-as-chat view the composer holding it is hidden. So a
                  // quote taken there, by the button or the native item,
                  // returns to the chat, as a terminal quote reveals the chat
                  // it was added to.
                  onQuoted={closeSubagentDrillIn}
                />
                <SubagentChatView
                  drillIn={subagentDrillIn}
                  messages={messages}
                  bottomInset={endInset}
                  scrollRef={subagentViewScrollRef}
                  transcriptRef={transcriptContainerRef}
                />
              </div>
            </LayoutClusterContextMenu>
          </OpenSubagentAsChatContext.Provider>
          {hostId !== null &&
          transcriptWindow !== null &&
          props.awaitsAccess !== true ? (
            <>
              <ChatFindIndexSource
                hostId={props.readerSession?.servingHostId ?? hostId}
                {...(props.readerSession?.poolStream === undefined
                  ? {}
                  : { poolStream: props.readerSession.poolStream })}
                epicId={epicId}
                chatId={taskId}
                // An old chat's classic part draws the whole transcript.
                corpus={
                  courierSkin && oldHistoryCutNow === null
                    ? "conversation"
                    : "transcript"
                }
                drawsNames={projectBotRows}
                demandSource={chatFindIndexDemand}
                hasUnhydratedRows={chatFindIndexHasUnhydratedRows}
                onAnswer={setChatFindIndexAnswer}
              />
              <ChatFindIndexReadSource
                hostId={props.readerSession?.servingHostId ?? hostId}
                {...(props.readerSession?.poolStream === undefined
                  ? {}
                  : { poolStream: props.readerSession.poolStream })}
                epicId={epicId}
                chatId={taskId}
                transcriptWindow={transcriptWindow}
                baselineEpoch={baselineEpoch}
                read={findIndexRead}
                requestFindReadOrdinal={onFindReadOrdinalChange}
                onReadFailed={onChatFindIndexReadFailed}
                onReadHidden={onChatFindIndexReadHidden}
              />
            </>
          ) : null}
          <ChatLiveAnnouncements
            epicId={epicId}
            chatId={taskId}
            hostId={hostId}
            messages={messages}
            baselineEpoch={baselineEpoch}
            hydrationSequence={hydrationSequence}
            coldRewrittenMessageIds={coldRewrittenMessageIds}
            visible={visible}
            taskTitle={taskTitle}
            completion={announcement}
          />
        </ActivityGroupOpenStoreProvider>
      </RequestAnswerPlacementsContext.Provider>
    </ChatOpenStoreScopeProvider>
  );
}
