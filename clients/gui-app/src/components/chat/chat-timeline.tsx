import { SandboxSetupTranscriptContext } from "@/components/sandbox-setup/sandbox-setup-transcript-context";
import { OldHistoryFoldRow } from "@/components/courier/old-history-fold-row";
import { SandboxSetupSwitchRows } from "@/components/sandbox-setup/sandbox-setup-transcript";
import {
  sameSetupTranscriptLayout,
  setupTranscriptLayout,
  setupTranscriptRows,
} from "@/components/sandbox-setup/sandbox-setup-transcript-model";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import {
  useChatTimelineRowShare,
  useChatTimelineRowSharedStore,
  type ChatTimelineRowShare,
  type ChatTimelineRowSharedState,
  type ChatTimelineRowSharedStore,
} from "@/components/chat/chat-timeline-row-share";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import {
  createContext,
  memo,
  use,
  useCallback,
  useLayoutEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  LegendList,
  type LegendListRef,
  type LegendListReaderAnchor,
  type MaintainVisibleContentPositionConfig,
  type OnViewableItemsChangedInfo,
} from "@legendapp/list/react";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import { appLogger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import { ChatEmptyState } from "@/components/chat/chat-empty-state";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { CourierPullRequestCard } from "@/components/courier/courier-cards";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { CourierRowAuthor } from "@/components/courier/courier-row-author";
import {
  CourierSkinContext,
  useCourierSkin,
} from "@/components/courier/courier-skin-context";
import {
  CourierPullRequestCardsContext,
  CourierThreadContext,
  useCourierThreadMarks,
  type CourierPullRequestCards,
} from "@/components/courier/courier-thread-context";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { useTimestampsShown } from "@/components/chat/use-timestamp-drawn";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  ChatMessage,
  type ChatMessageActions,
} from "@/components/chat/chat-message";
import {
  CHAT_NAVIGATION_HIGHLIGHT_CLASSNAME,
  COURIER_NAVIGATION_HIGHLIGHT_CLASSNAME,
  NavigationHighlightStoreContext,
  useNavigationHighlightStore,
  useRowNavigationHighlight,
} from "@/components/chat/chat-navigation-highlight";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { chatTimelineGetItemType } from "@/components/chat/chat-messages-scroll-helpers";
import { registerPanelResizeParticipant } from "@/lib/layout/panel-resizing-class";
import {
  captureChatTimelineVisibleRows,
  clearChatTimelineVisibleRows,
} from "@/components/chat/chat-timeline-panel-resize-snapshot";
import {
  computeStableTranscriptListRows,
  didTranscriptListKeySequenceChange,
  EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
  transcriptListKeySequence,
  type StableTranscriptListRowsState,
} from "./chat-stable-rows";
import { useFullscreenPinnedRowKeys } from "@/lib/sandbox/overlay-owner";
import { ChatTranscriptPlaceholderRow } from "./chat-transcript-placeholder-row";
import type { ChatTranscriptRowHeightMemory } from "./chat-transcript-row-height-memory";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import {
  assistantTurnPartLastSegment,
  type TranscriptRowPart,
} from "@/stores/chats/assistant-turn-parts";
import {
  useChatTimelineFollowLatch,
  type ChatTimelineFollowLatch,
  type ChatTimelineReaderGesture,
} from "./chat-timeline-follow-latch";

/**
 * Shared, closure-free row context. Row components read business-logic
 * callbacks from context instead of a per-item closure, so `renderItem`
 * stays referentially stable and LegendList's own memo boundary is never
 * invalidated by it.
 *
 * Navigation highlight is NOT in this object: a shared context value would
 * re-render every mounted row on a highlight move. Rows subscribe to
 * {@link NavigationHighlightStoreContext} with a per-row selector instead.
 */
const ChatTimelineRowCtx = createContext<ChatTimelineRowSharedStore | null>(
  null,
);

/** The library's default 10% isNearEnd threshold. */
const CHAT_TIMELINE_NEAR_END_THRESHOLD = 0.1;

/** The two configurations the timeline alternates between, at module scope so
 *  each keeps one identity and a commit that does not move between them hands
 *  the list the same object. See the prop itself for what selects which. */
const CHAT_TIMELINE_MVCP_SIZE_ONLY: MaintainVisibleContentPositionConfig<TranscriptListRow> =
  { data: false, size: true };
const CHAT_TIMELINE_MVCP_WITH_DATA: MaintainVisibleContentPositionConfig<TranscriptListRow> =
  { data: true, size: true };

/** Both arms are pinned by the prop-capture cases in `chat-timeline.test.tsx`,
 *  which observe what the list actually received rather than calling this. */
function resolveChatTimelineMvcp(
  keySequenceChanged: boolean,
): MaintainVisibleContentPositionConfig<TranscriptListRow> {
  return keySequenceChanged
    ? CHAT_TIMELINE_MVCP_WITH_DATA
    : CHAT_TIMELINE_MVCP_SIZE_ONLY;
}

// Spacer alignment: the old 40px header/footer were unsanctioned drift.
// Consumers read the live measured size via `onListMetricsChange`, so they
// adapt automatically; nothing here is a hardcoded assumption elsewhere.
const CHAT_TIMELINE_LIST_HEADER = (
  <div aria-hidden="true" className="h-3 sm:h-4" />
);
const CHAT_TIMELINE_LIST_FOOTER = (
  <div aria-hidden="true" className="h-3 sm:h-4" />
);

/** LegendList's own `initialScrollIndex` shape - a row index plus
 *  the exact pixel offset/anchoring edge to bootstrap-scroll to. */
export interface ChatTimelineInitialScrollAnchor {
  readonly index: number;
  readonly viewOffset: number;
  readonly viewPosition: number;
}

/**
 * The part of LegendList's `onItemSizeChanged` payload this component reads.
 * Declared locally because the library types it inline on the prop rather than
 * exporting it; a narrower parameter is assignable to the wider callback.
 */
interface ChatTimelineItemSizeInfo {
  readonly size: number;
  // A queued measurement may outlive the row removed from LegendList's data.
  readonly itemData: TranscriptListRow | undefined;
}

/**
 * The part of the patched `onItemSizeOscillation` payload this component
 * reads, declared locally for the same reason as `ChatTimelineItemSizeInfo`.
 */
interface ChatTimelineItemSizeOscillationInfo {
  readonly itemKey: string;
  readonly itemData: TranscriptListRow;
  readonly sizes: ReadonlyArray<number>;
}

/**
 * An old chat's cut as the list draws it: which rows belong to the
 * conversation from before bots in tasks, drawn classic, and what the fold's
 * toggle does.
 */
export interface ChatTimelineOldHistory {
  readonly isOldRow: (row: TranscriptListRow) => boolean;
  readonly onToggleFold: () => void;
  /**
   * Whether the fold has just arrived: its divider, if the list draws it in
   * that frame, draws itself in.
   */
  readonly foldEasingIn: boolean;
}

export interface ChatTimelineProps {
  /**
   * An old chat's cut, or `null` for every other chat: each old row is drawn
   * classic whatever the chat's skin, and the fold item opens and closes.
   */
  readonly oldHistory: ChatTimelineOldHistory | null;
  /**
   * The rows to draw, hydrated bodies and placeholders together: the slice of
   * the chat's rows the owner keeps within the browser's height cap
   * (`transcript-row-slice.ts`), which for a chat under the cap is every row.
   * Within the slice the list is full-length on the windowed line:
   * `transcriptListRows` fills every ordinal the window says exists, so
   * scrolling reaches the slice's real rows rather than only what happens to be
   * loaded. On the legacy line every row is hydrated.
   */
  readonly rows: ReadonlyArray<TranscriptListRow>;
  /**
   * Which ROW indexes the viewport is showing, from LegendList's viewability
   * pass - `[fromIndex, toIndex)` over `rows`, buffered by the list's render
   * window so hydration modestly prefetches around the reading line. The
   * windowed line turns this into ordinal-range hydration requests; on the
   * legacy line the ranges resolve to no ordinals and the report is inert.
   */
  readonly onVisibleRowRangeChange?: (
    fromIndex: number,
    toIndex: number,
  ) => void;
  readonly taskTitle: string;
  readonly backgroundToolBlockIds: ReadonlySet<string>;
  readonly getMessageActions: (
    message: ChatMessageModel,
  ) => ChatMessageActions | null;
  readonly nextStepActions: NextStepActionHandler | null;
  /** Imperative handle for a future controller (scrollToIndex, getState). */
  readonly listRef: RefObject<LegendListRef | null>;
  readonly onScroll?: () => void;
  readonly className?: string;
  readonly "data-testid"?: string;
  /** Test-observability only: echoes the controller's current follow-vs-free
   *  scroll state. Not read by any production code. */
  readonly "data-scroll-mode"?: string;
  /**
   * Whether the initial mount starts at the tail, following it: `true` for a
   * fresh, never-scrolled-in chat with no saved reading position. The
   * controller passes `false` when restoring a tab whose saved reading position
   * was NOT the tail, so the initial DOM position does not contradict the
   * restored position; `initialScrollIndex` below carries the exact row-level
   * restore.
   */
  readonly initialScrollAtEnd?: boolean;
  /**
   * The initial mount parks at the tail with the reader NOT following: a saved
   * reading position has no row to land on yet, and the restore waiting for it
   * still owns the view. LegendList with neither initial prop sits at offset 0,
   * the first message, which is nowhere the reader was.
   */
  readonly initialParkAtEnd?: boolean;
  /**
   * Restored row bootstrap, passed straight through as LegendList's own
   * `initialScrollIndex`: the saved pixel offset, self-correcting as
   * variable-height rows are measured. `null` for the ordinary
   * fresh-open/no-restore case.
   */
  readonly initialScrollIndex?: ChatTimelineInitialScrollAnchor | null;
  /** Composer + queued-surface overlay height, reserved as bottom content inset. */
  readonly contentInsetEndAdjustment?: number;
  readonly onFollowIntentChange?: (isFollowing: boolean) => void;
  readonly onReaderGesture?: (gesture: ChatTimelineReaderGesture) => void;
  /** Reader input `onReaderGesture` does not report (a touch contact, a Tab
   *  into the transcript, a move nobody announced): drop whatever was about
   *  to move the view. */
  readonly onReaderContact?: () => void;
  /** Controller bridge for explicit reader/navigation ownership changes. */
  readonly followLatchRef?: RefObject<ChatTimelineFollowLatch | null>;
  /** Explicit bootstrap/restoration ownership gate for automatic correction. */
  readonly isFollowCorrectionSuppressed?: () => boolean;
  /** Releases that gate only for a controller-validated reader end landing. */
  readonly resolveSuppressedEndLanding?: () => boolean;
  /**
   * True while the transcript's store is structurally recovering. A detached
   * reader is not reattached by a strict-bottom landing until it returns
   * false; this timeline adds its own geometry settle on top.
   */
  readonly isReattachSuppressed?: () => boolean;
  /**
   * True while `rows` ends before the chat's latest row. Nothing grants follow
   * then: the list's bottom is not the chat's.
   */
  readonly isTailOutsideList?: () => boolean;
  readonly readerAnchor?: LegendListReaderAnchor | undefined;
  readonly readerAnchorSourceForProp?:
    | ChatTimelineFollowLatch["readerAnchor"]
    | null;
  readonly onReaderAnchorSource?: (
    source: ChatTimelineFollowLatch["readerAnchor"] | null,
  ) => void;
  /**
   * Whether the transcript window is voided and its replacement index has not
   * returned: the rows are skeleton and placeholders at estimated heights, so
   * the follow latch issues no automatic correction until it is false.
   */
  readonly isTranscriptWindowInvalidated: boolean;
  /** Message row receiving the temporary external-navigation highlight. */
  readonly navigationHighlightedMessageId?: string | null;
  /**
   * Card inside that row to flash instead of the whole message. `null` (or
   * omitted) paints the row, which is correct for delivered A2A, user prompts,
   * and event rows.
   */
  readonly navigationHighlightedBlockId?: string | null;
  /**
   * Where this transcript's measured row heights are kept, so a placeholder for
   * a row the list has already drawn stands at the height that row really
   * takes. `null` on the legacy line, which holds every body and never draws a
   * placeholder at all.
   */
  readonly rowHeightMemory?: ChatTranscriptRowHeightMemory | null;
  /** Notifies presentational consumers after LegendList remeasures any row. */
  readonly onItemSizeChanged?: () => void;
  /** Fires for every mounted virtual row, including cached equal-size rows. */
  readonly onRowMount?: (messageId: string) => void;
  /**
   * The list's measured space above its first row: the header, plus the pad
   * that holds a bot's short conversation at the bottom of its pane. The
   * free-scrolling save path needs it as the top-offset adjustment that
   * `initialScrollIndex` / `scrollToIndex` re-add on restore (the
   * exact-pixel contract) - `positionAtIndex` is content-relative and does
   * not include it.
   */
  readonly onListMetricsChange?: (metrics: {
    readonly topOffsetAdjustment: number;
  }) => void;
}

/**
 * LegendList-owned chat transcript. Renders our existing `ChatMessage` rows
 * unchanged. Bottom-follow is a strict 1px edge, owned by
 * `useChatTimelineFollowLatch` (see that module) rather than LegendList's
 * own `maintainScrollAtEnd`, which this component never enables.
 * `maintainVisibleContentPosition` stays on unconditionally, but only on its
 * SIZE channel - it keeps an already-detached reader's view pixel-stable
 * against unrelated growth, which never pulls toward the tail. See the prop
 * itself for why the data channel is off. There is no app-owned scroll mode
 * here.
 */
export const ChatTimeline = memo(function ChatTimeline({
  rows: inputRows,
  onVisibleRowRangeChange,
  taskTitle,
  backgroundToolBlockIds,
  getMessageActions,
  nextStepActions,
  listRef,
  onScroll,
  className,
  initialScrollAtEnd = true,
  initialParkAtEnd = false,
  initialScrollIndex = null,
  contentInsetEndAdjustment = 0,
  onFollowIntentChange,
  onReaderGesture,
  onReaderContact,
  followLatchRef,
  isFollowCorrectionSuppressed,
  resolveSuppressedEndLanding,
  isReattachSuppressed,
  isTailOutsideList,
  readerAnchor,
  readerAnchorSourceForProp,
  onReaderAnchorSource,
  isTranscriptWindowInvalidated,
  navigationHighlightedMessageId,
  navigationHighlightedBlockId,
  rowHeightMemory = null,
  onItemSizeChanged,
  onRowMount,
  onListMetricsChange,
  oldHistory,
  ...rest
}: ChatTimelineProps) {
  const rows = useStableChatTimelineRows(listRef, inputRows);
  // A bot's last group keeps its own spacing above what is docked under the
  // transcript, so the list adds no footer of its own.
  const courierSkin = useCourierSkin();
  const courierScope = useCourierChatScope();
  const thread =
    courierScope !== null && courierScope.botChatId !== courierScope.chatId;

  const keySequenceChanged = useCommittedKeySequenceChanged(listRef, rows);

  // Set from a row-shape-changing commit until its layout has settled; see
  // the effect that owns it below.
  const structuralCommitUnsettledRef = useRef(false);
  const isLatchReattachSuppressed = useCallback(
    (): boolean =>
      structuralCommitUnsettledRef.current || isReattachSuppressed?.() === true,
    [isReattachSuppressed],
  );

  // See the hook's own doc comment. Bottom-follow is owned entirely here
  // now - LegendList's own `maintainScrollAtEnd` is never passed at all
  // below.
  const followLatch = useChatTimelineFollowLatch(
    listRef,
    initialScrollAtEnd,
    rows.length > 0,
    {
      onFollowIntentChange,
      onReaderGesture,
      isCorrectionSuppressed: isFollowCorrectionSuppressed,
      resolveSuppressedEndLanding,
      isReattachSuppressed: isLatchReattachSuppressed,
      isTailOutsideList,
      onReaderContact,
    },
  );

  useLayoutEffect(() => {
    if (!followLatchRef) return;
    followLatchRef.current = followLatch;
    return () => {
      followLatchRef.current = null;
    };
  }, [followLatch, followLatchRef]);

  const readerAnchorSource = followLatch.readerAnchor;
  const noteReaderAnchorSupplied = followLatch.noteReaderAnchorSupplied;
  useLayoutEffect(() => {
    if (!onReaderAnchorSource) return;
    onReaderAnchorSource(readerAnchorSource);
    return () => onReaderAnchorSource(null);
  }, [onReaderAnchorSource, readerAnchorSource]);

  const canHoldReaderAnchor = followLatch.canHoldReaderAnchor;
  const committedReaderAnchor = useMemo(() => {
    if (
      readerAnchor === undefined ||
      readerAnchorSourceForProp !== readerAnchorSource
    ) {
      return undefined;
    }
    return {
      ...readerAnchor,
      canHold: () => canHoldReaderAnchor(readerAnchor.generation),
    };
  }, [
    canHoldReaderAnchor,
    readerAnchor,
    readerAnchorSource,
    readerAnchorSourceForProp,
  ]);
  useInsertionEffect(() => {
    if (committedReaderAnchor !== undefined) {
      noteReaderAnchorSupplied(committedReaderAnchor.generation);
    }
  }, [noteReaderAnchorSupplied, committedReaderAnchor]);

  // A row whose MCP App is fullscreen stays mounted wherever the list scrolls:
  // unmounting it would destroy the app's document (`overlay-owner.ts`).
  const pinnedRowKeys = useFullscreenPinnedRowKeys();
  const alwaysRender = useMemo(
    () =>
      pinnedRowKeys.length === 0 ? undefined : { keys: [...pinnedRowKeys] },
    [pinnedRowKeys],
  );

  const navigationHighlightStore = useNavigationHighlightStore(
    navigationHighlightedMessageId,
    navigationHighlightedBlockId,
  );

  const header = use(ChatTimelineHeaderContext);
  const setupTranscript = use(SandboxSetupTranscriptContext);
  const [lastSetupWorktreeKey, setLastSetupWorktreeKey] = useState<
    string | null
  >(null);
  // `rows` is rebuilt on every streamed delta. The layout keeps its identity
  // until what the setup rows draw moves, so neither `extraData` nor the list
  // header and footer change on a delta that leaves the setup rows alone.
  const setupLayout = useStableValue(
    setupTranscript === null
      ? null
      : setupTranscriptLayout(rows, setupTranscript, lastSetupWorktreeKey),
    sameSetupTranscriptLayout,
  );
  const setupRows = useMemo(
    () => (setupLayout === null ? null : setupTranscriptRows(setupLayout)),
    [setupLayout],
  );
  // With no setup rows at all, the row the cards last followed is kept, so
  // cards that return while it is a placeholder stay with it.
  if (setupRows !== null && setupRows.worktreeKey !== lastSetupWorktreeKey) {
    setLastSetupWorktreeKey(setupRows.worktreeKey);
  }
  const setupHeader = setupRows?.header;
  const listHeader = useMemo(
    () => (
      <>
        {CHAT_TIMELINE_LIST_HEADER}
        {header}
        {setupHeader}
      </>
    ),
    [header, setupHeader],
  );
  const listFooter = useMemo(
    () => (
      <>
        {setupRows === null ? null : (
          <SandboxSetupSwitchRows switches={setupRows.footer} />
        )}
        {/* While every row is a placeholder no row carries the cards. */}
        <CourierStandalonePullRequestCards />
        {courierSkin ? null : CHAT_TIMELINE_LIST_FOOTER}
      </>
    ),
    [courierSkin, setupRows],
  );

  // Whether the list anchors a bot's conversation to the bottom; the effect
  // that switches it is with the pad it brings, below.
  const [alignAtEnd, setAlignAtEnd] = useState(false);
  const sharedState = useMemo<ChatTimelineRowSharedState>(
    () => ({
      taskTitle,
      backgroundToolBlockIds,
      getMessageActions,
      nextStepActions,
      onRowMount,
      leadingHeader: alignAtEnd ? (
        <>
          {header}
          {setupHeader}
        </>
      ) : null,
    }),
    [
      taskTitle,
      backgroundToolBlockIds,
      getMessageActions,
      nextStepActions,
      onRowMount,
      alignAtEnd,
      header,
      setupHeader,
    ],
  );
  const rowSharedStore = useChatTimelineRowSharedStore(sharedState);

  // `endBuffered` is the last BUFFERED index, inclusive; the consumer takes
  // an end-exclusive range. Reported from the buffered bounds rather than the
  // strictly-visible ones so hydration warms the rows the list is about to
  // mount, not only the ones already on screen.
  const handleViewableItemsChanged = useCallback(
    (info: OnViewableItemsChangedInfo<TranscriptListRow>): void => {
      onVisibleRowRangeChange?.(info.startBuffered, info.endBuffered + 1);
    },
    [onVisibleRowRangeChange],
  );

  // A mounted row re-runs `renderItem` only when its item or `extraData`
  // changes, so everything it closes over besides the item is `extraData`:
  // `setupRows` and the old-history cut are passed as it. `rowHeightMemory` is a mount-lifetime
  // object. ChatTimelineRow subscribes to its own share of the shared state
  // through ChatTimelineRowCtx (`chat-timeline-row-share.ts`), past
  // LegendList's memo.
  const renderTranscriptRow = useCallback(
    (
      item: Exclude<TranscriptListRow, { readonly kind: "fold" }>,
      leading: ReactNode,
    ) => {
      // A placeholder reserves its row's last measured height and paints none
      // of the setup rows. That height holds them only if they were drawn at
      // that measure; otherwise the row grows by their height once when it
      // hydrates, and the list holds the reader's position.
      if (item.kind === "placeholder") {
        return (
          <>
            {leading}
            <ChatTranscriptPlaceholderRow
              entry={item.entry}
              ordinal={item.ordinal}
              heightMemory={rowHeightMemory}
            />
          </>
        );
      }
      const row = (
        <ChatTimelineRow
          rowKey={item.key}
          message={item.model}
          part={item.part}
        />
      );
      // One shape with or without setup rows: the row keeps its slot, so setup
      // rows appearing or going never remount it and lose its local state.
      const updates = setupRows?.beforeRows.get(item.key);
      return (
        <>
          {leading}
          {updates === undefined ? null : (
            <SandboxSetupSwitchRows switches={updates} />
          )}
          {row}
          {setupRows?.afterWorktree?.rowKey === item.key
            ? setupRows.afterWorktree.content
            : null}
        </>
      );
    },
    [rowHeightMemory, setupRows],
  );

  // The fold's arrival is offered to its divider for one frame: a divider the
  // list draws in that frame is the one the reader sees arrive, and draws
  // itself in; one drawn later was scrolled to, and is simply there.
  const foldArrivalOfferedRef = useRef(false);
  const foldEasingIn = oldHistory?.foldEasingIn === true;
  useLayoutEffect(() => {
    if (!foldEasingIn) return;
    foldArrivalOfferedRef.current = true;
    const withdraw = requestAnimationFrame(() => {
      foldArrivalOfferedRef.current = false;
    });
    return () => {
      cancelAnimationFrame(withdraw);
      foldArrivalOfferedRef.current = false;
    };
  }, [foldEasingIn]);
  const takeFoldArrival = useCallback((): boolean => {
    const offered = foldArrivalOfferedRef.current;
    foldArrivalOfferedRef.current = false;
    return offered;
  }, []);

  const renderItem = useCallback(
    ({ item, index }: { item: TranscriptListRow; index: number }) => {
      const leading = index === 0 ? <ChatTimelineLeadingHeader /> : null;
      if (item.kind === "fold") {
        return (
          <>
            {leading}
            {oldHistory === null ? null : (
              <OldHistoryFoldRow
                open={item.open}
                onToggle={oldHistory.onToggleFold}
                messageCount={item.messageCount}
                takeArrival={takeFoldArrival}
              />
            )}
          </>
        );
      }
      if (oldHistory?.isOldRow(item) === true) {
        return (
          <CourierSkinContext value={false}>
            <CourierThreadContext value={null}>
              {renderTranscriptRow(item, leading)}
            </CourierThreadContext>
          </CourierSkinContext>
        );
      }
      return renderTranscriptRow(item, leading);
    },
    [oldHistory, renderTranscriptRow, takeFoldArrival],
  );
  // An old row and a bubble draw the same message differently, so they never
  // share a measured height.
  const getItemType = useMemo(
    () =>
      oldHistory === null
        ? chatTimelineGetItemType
        : (item: TranscriptListRow) =>
            oldHistory.isOldRow(item)
              ? `old:${chatTimelineGetItemType(item)}`
              : chatTimelineGetItemType(item),
    [oldHistory],
  );
  const extraData = useMemo(
    () => ({ setupRows, oldHistory }),
    [oldHistory, setupRows],
  );

  const handleScroll = useCallback(() => {
    followLatch.observeLiveGeometry();
    onScroll?.();
  }, [followLatch, onScroll]);

  // Item-layout and footer/header-layout are two of the real LegendList
  // maintain triggers that never re-enter this component's render - consult
  // the latch right here, at the actual callback boundary, not through a
  // prop the library reads later.
  const handleItemSizeChanged = useCallback(
    (info: ChatTimelineItemSizeInfo) => {
      // Only a HYDRATED row's measurement says anything true about how tall
      // that row is. A placeholder measures at whatever height the memory just
      // told it to stand at, so recording one would be the memory reading its
      // own estimate back in as evidence for that estimate.
      if (rowHeightMemory !== null && info.itemData?.kind === "hydrated") {
        // `rowId` is the ROW and the part is the list item: a long turn is
        // drawn as several items, and the placeholder that later stands in for
        // that ordinal stands in for all of them at once.
        rowHeightMemory.recordMeasuredHeight({
          rowId: info.itemData.model.id,
          partIndex: info.itemData.part?.index ?? 0,
          partCount: info.itemData.part?.count ?? 1,
          ordinal: info.itemData.ordinal,
          height: info.size,
        });
      }
      followLatch.followEndIfPermitted();
      onItemSizeChanged?.();
    },
    [followLatch, onItemSizeChanged, rowHeightMemory],
  );

  // The patched list pins a row whose measured height keeps flipping between
  // commits instead of re-measuring it until React gives up and the tile
  // crashes, and reports it once per measurement pass. A streaming row can
  // repeat that every token, so the log names each row once: which row it is
  // and the heights it flipped between, never its text.
  const loggedOscillatingRowKeysRef = useRef(new Set<string>());
  const handleItemSizeOscillation = useCallback(
    (info: ChatTimelineItemSizeOscillationInfo) => {
      const loggedKeys = loggedOscillatingRowKeysRef.current;
      if (loggedKeys.has(info.itemKey)) return;
      loggedKeys.add(info.itemKey);
      const row = info.itemData;
      appLogger.warn(
        "[transcript] a row's height never settled; its size is pinned for this pass",
        {
          itemKey: info.itemKey,
          messageId: row.kind === "hydrated" ? row.model.id : null,
          rowKind: row.kind === "hydrated" ? row.model.role : row.kind,
          sizes: info.sizes,
        },
      );
    },
    [],
  );

  const headerSizeRef = useRef(0);
  const endPaddingRef = useRef(0);
  const reportTopOffsetAdjustment = useCallback((): void => {
    onListMetricsChange?.({
      topOffsetAdjustment: headerSizeRef.current + endPaddingRef.current,
    });
  }, [onListMetricsChange]);
  const handleMetricsChange = useCallback(
    (metrics: { readonly headerSize: number; readonly footerSize: number }) => {
      followLatch.followEndIfPermitted();
      headerSizeRef.current = metrics.headerSize;
      reportTopOffsetAdjustment();
    },
    [followLatch, reportTopOffsetAdjustment],
  );

  // A bot's short conversation sits at the bottom of its pane, above the
  // message box, where a long one ends once it fills the pane. The list pads
  // between its header and its rows for that, so the conversation's own
  // header moves to the first row. A thread reads from the top, its start and
  // then its messages, so it has no pad. Every restore and landing re-adds
  // the pad, so the list computes it and the timeline reports what the list
  // says. The list announces only changes, and measures before this effect
  // could listen, so the pad is switched on here once listening: its first
  // value then arrives as a change.
  const hasRows = rows.length > 0;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!courierSkin || thread || !hasRows || list === null) {
      setAlignAtEnd(false);
      if (endPaddingRef.current !== 0) {
        endPaddingRef.current = 0;
        reportTopOffsetAdjustment();
      }
      return;
    }
    const unlisten = list
      .getState()
      .listen("alignItemsAtEndPadding", (padding) => {
        endPaddingRef.current = padding;
        reportTopOffsetAdjustment();
      });
    setAlignAtEnd(true);
    return unlisten;
  }, [courierSkin, hasRows, listRef, reportTopOffsetAdjustment, thread]);

  // The geometry half of reattach suppression. A commit that changes the row
  // shape - a row's key or its kind, so a placeholder replaced by its hydrated
  // row counts - arms the MVCP data walk, and the library applies its adjusts
  // over the frames after it - any of which can clamp a detached reader to the
  // strict bottom for a moment. Hold suppression until `scrollHeight` has held
  // still for two consecutive frames with no end correction outstanding, then
  // reconcile once under the ordinary clamp contract: a reader the settled
  // layout leaves at the strict bottom has no "away" left to keep. Declared
  // before the maintain effect below so this commit's own maintenance already
  // sees the flag. A later structural commit restarts the wait; one that
  // changes no key and no kind leaves it running.
  //
  // A row-shape commit that overlaps a void or replaces its window also opens
  // the latch's structural hold. An end written while those rows stand at
  // estimates meets a scrollable size WebKit can revert or clamp. Ordinary
  // appends must be corrected in their own commit, before the prompt paints.
  // The first requested frame runs before this commit paints; the hold closes
  // in the second, after the replacement has rendered.
  const structuralSettleFrameRef = useRef<number | null>(null);
  const previousWindowInvalidatedRef = useRef(isTranscriptWindowInvalidated);
  useLayoutEffect(() => {
    if (!keySequenceChanged) return;
    if (structuralSettleFrameRef.current !== null) {
      cancelAnimationFrame(structuralSettleFrameRef.current);
    }
    // An ordinary append can be followed before its first paint. Only a
    // voided window's replacement needs the extra frame: clearing the window
    // bit in this same commit must not flush into estimated replacement rows.
    const holdForRekey =
      previousWindowInvalidatedRef.current || isTranscriptWindowInvalidated;
    if (holdForRekey) followLatch.openStructuralHold();
    structuralCommitUnsettledRef.current = true;
    const readScrollHeight = (): number | null => {
      const node = listRef.current?.getScrollableNode();
      return node ? node.scrollHeight : null;
    };
    let previousScrollHeight = readScrollHeight();
    let stillFrames = 0;
    // The loop runs at least two frames: one check can count one still frame.
    let framesChecked = 0;
    const checkSettled = (): void => {
      framesChecked += 1;
      // A later ordinary row-shape commit can cancel the replacement's loop.
      // The hold belongs to the latch, so its restarted loop must close it
      // even though that later commit did not open one. The close is a no-op
      // when no hold is open.
      if (framesChecked === 2) followLatch.closeStructuralHold();
      const scrollHeight = readScrollHeight();
      stillFrames =
        scrollHeight === previousScrollHeight &&
        !followLatch.hasPendingEndCorrection()
          ? stillFrames + 1
          : 0;
      previousScrollHeight = scrollHeight;
      if (stillFrames < 2) {
        structuralSettleFrameRef.current = requestAnimationFrame(checkSettled);
        return;
      }
      structuralSettleFrameRef.current = null;
      structuralCommitUnsettledRef.current = false;
      followLatch.followEndIfPermitted();
    };
    structuralSettleFrameRef.current = requestAnimationFrame(checkSettled);
  }, [
    followLatch,
    isTranscriptWindowInvalidated,
    keySequenceChanged,
    listRef,
    rows,
  ]);

  // The voided window holds automatic correction too, from the void until its
  // index returns. After the structural settle above: a commit that ends the
  // void and reshapes the rows has opened the structural hold before this
  // clears the window's, so the correction owed waits for the structural
  // close. Before the maintain effect below, which this commit's bits gate.
  useLayoutEffect(() => {
    followLatch.setWindowInvalidated(isTranscriptWindowInvalidated);
    previousWindowInvalidatedRef.current = isTranscriptWindowInvalidated;
  }, [followLatch, isTranscriptWindowInvalidated]);

  useLayoutEffect(() => {
    const settleFrame = structuralSettleFrameRef;
    return () => {
      if (settleFrame.current !== null) {
        cancelAnimationFrame(settleFrame.current);
      }
    };
  }, []);

  // The data-change and content-inset maintain triggers DO go through a
  // React commit (both are props), so a layout effect - synchronous, before
  // paint - is the right boundary for them; the viewport-layout trigger has
  // its own ResizeObserver inside the latch hook itself, since no prop
  // change accompanies a pure container resize.
  useLayoutEffect(() => {
    followLatch.followEndIfPermitted();
  }, [rows, contentInsetEndAdjustment, followLatch]);

  // Registers this mounted timeline as a panel-resize
  // participant so a divider drag's capture pass (see
  // `lib/layout/panel-resizing-class.ts`) can mark ITS OWN currently visible
  // rows right before the freeze class lands - see `ChatTimelineRow`'s own
  // doc comment for the freeze mechanism. `useLayoutEffect`, not `useEffect`:
  // registration must be live before the browser can paint a state where a
  // drag could start. Cleared defensively on unmount (in addition to
  // unregistering) even though the unmounted DOM is about to be discarded
  // anyway - matches the explicit "cleared ... at end/unmount"
  // contract.
  useLayoutEffect(() => {
    const capture = (): void => {
      const node = listRef.current?.getScrollableNode();
      if (node) captureChatTimelineVisibleRows(node);
    };
    const clear = (): void => {
      const node = listRef.current?.getScrollableNode();
      if (node) clearChatTimelineVisibleRows(node);
    };
    const unregister = registerPanelResizeParticipant({ capture, clear });
    return () => {
      clear();
      unregister();
    };
  }, [listRef]);

  if (rows.length === 0) {
    return <ChatTimelineWithoutRows header={header} listHeader={listHeader} />;
  }

  return (
    <NavigationHighlightStoreContext value={navigationHighlightStore}>
      <ChatTimelineRowCtx value={rowSharedStore}>
        <LegendList<TranscriptListRow>
          ref={listRef}
          data={rows}
          readerAnchor={committedReaderAnchor}
          keyExtractor={chatTimelineKeyExtractor}
          getItemType={getItemType}
          renderItem={renderItem}
          extraData={extraData}
          estimatedItemSize={90}
          alwaysRender={alwaysRender}
          // Keep LegendList's proximity threshold explicit for onEndReached and
          // presentation consumers. Follow ownership deliberately reads only
          // fresh DOM geometry inside the latch; this 10% band can never
          // re-attach a detached reader.
          onEndReachedThreshold={CHAT_TIMELINE_NEAR_END_THRESHOLD}
          initialScrollAtEnd={initialScrollAtEnd || initialParkAtEnd}
          initialScrollIndex={initialScrollIndex ?? undefined}
          contentInsetEndAdjustment={contentInsetEndAdjustment}
          // The library's own `maintainScrollAtEnd` is never passed - every
          // one of its internal call sites (data/item/footer/layout) no-ops
          // when this prop is falsy, so leaving it unset makes them
          // categorically unreachable. Bottom-follow is reimplemented in
          // `chat-timeline-follow-latch.ts` and driven imperatively from
          // the callbacks below instead - see that module's doc comment for
          // why the library's own cached threshold could not be trusted,
          // render-gated or not.
          //
          // The explicit zero still narrows `isWithinMaintainScrollAtEndThreshold`
          // (used internally by the library's own content-inset compensation)
          // to `distanceFromEnd <= 0` rather than its 10%-of-viewport default.
          // The separate `isAtEnd` calculation owns the 1px edge tolerance.
          maintainScrollAtEndThreshold={0}
          // SIZE is always on: it keeps a detached reader pixel-stable when
          // content above the viewport changes HEIGHT - a nested chain-open in
          // find, a row remeasuring above the reader.
          //
          // DATA rides the row shape, because the two things it is asked to
          // tell apart arrive on the same signal. The library treats any row
          // object it cannot prove equal as a structural data change, and while
          // that channel is on it arms an MVCP anchor lock on every such pass.
          // A held lock stops the library recalculating item positions inline
          // and defers them to an animation frame; a row that grows is laid out
          // by the browser immediately while the offsets of the rows after it
          // are only rewritten a frame later, so the frame in between paints
          // those rows inside the grown row's band. A streaming reply hands over
          // a changed array on every token, well inside the lock's 300ms expiry,
          // so leaving DATA on holds that lock - and that overlap - for the
          // whole stream.
          //
          // The rows themselves distinguish the two: a streaming token changes a
          // row's CONTENT in place, while an insert, a removal, a move, or a
          // placeholder replaced by its hydrated row under the same key changes
          // the row shape - each row's key and kind. Only structural changes
          // need the data anchor lock, so that channel is on for exactly those
          // commits.
          // Content-only passes can still refresh unmeasured height estimates;
          // patches/@legendapp%2Flist@3.3.4.patch compensates via the SIZE channel,
          // without the lock, while recalculating positions inline before paint.
          //
          // Deliberately NOT `itemsAreEqual`: the library reuses that same
          // comparator to decide whether a mounted container refreshes its item
          // data, so calling same-key rows equal would freeze a streaming row's
          // rendered content in place.
          maintainVisibleContentPosition={resolveChatTimelineMvcp(
            keySequenceChanged,
          )}
          onItemSizeChanged={handleItemSizeChanged}
          onItemSizeOscillation={handleItemSizeOscillation}
          onScroll={handleScroll}
          onMetricsChange={handleMetricsChange}
          onViewableItemsChanged={handleViewableItemsChanged}
          showsVerticalScrollIndicator
          className={cn(
            // The Legend List node is the sole scroll owner. It deliberately uses
            // the app-wide thin, transparent-track scrollbar theme from index.css.
            // Its gutter is always reserved, and the lower surfaces overlay
            // reserves the same one, so the transcript's column and the message
            // box's share both edges whether or not the transcript scrolls.
            "h-full overflow-x-hidden overflow-y-auto overscroll-y-contain [overflow-anchor:none] [scrollbar-gutter:stable]",
            // The message box overlays the list's foot. A scroll that brings
            // something into view (a jump to a card, a focused control)
            // stops above it rather than under it.
            "scroll-pb-(--transcript-end-inset)",
            className,
          )}
          style={
            {
              "--transcript-end-inset": `${contentInsetEndAdjustment}px`,
            } as CSSProperties
          }
          {...TRANSCRIPT_LAYOUT_PASSIVE}
          ListHeaderComponent={
            alignAtEnd ? CHAT_TIMELINE_LIST_HEADER : listHeader
          }
          ListFooterComponent={listFooter}
          alignItemsAtEnd={alignAtEnd}
          {...rest}
        />
      </ChatTimelineRowCtx>
    </NavigationHighlightStoreContext>
  );
});

/**
 * The transcript body is non-editable chrome, so the layout editor dims it
 * while a session is live (4.2). It is marked HERE rather than on the tile's
 * transcript container, which is an ancestor of the minimap's region - a
 * `filter` above a region would dim the region too.
 *
 * Spread rather than written as an attribute because the list's props are
 * typed, and a lone `data-*` JSX attribute on them is an excess property.
 */
const TRANSCRIPT_LAYOUT_PASSIVE = { "data-layout-passive": "opacity-only" };

function chatTimelineKeyExtractor(item: TranscriptListRow): string {
  return item.key;
}

/**
 * The space under one row.
 *
 * A turn drawn as several list items has to look exactly like the one it
 * replaces: the row gap belongs under its LAST part, and the boundaries inside
 * it carry none. Each part's body already pads itself `py-1` at both ends, so
 * two adjacent parts meet at 8px - the same `gap-2` the body puts between two
 * items of one part.
 */
function chatTimelineRowBottomPaddingClassName(
  part: TranscriptRowPart | null,
): string {
  if (part !== null && part.index < part.count - 1) return "pb-0";
  return "pb-6";
}

/** The assistant estimate (14rem) is tuned for
 *  multi-paragraph turns; a synthesized `role: "system"` row (the fork
 *  marker, the collapsed setup card) is a single hairline-ruled line, so
 *  reusing that estimate overshoots badly for the pre-measurement paint. */
function chatTimelineRowSizeHintClassName(
  role: ChatMessageModel["role"],
): string {
  if (role === "user") return "[contain-intrinsic-size:auto_8rem]";
  if (role === "system") return "[contain-intrinsic-size:auto_4rem]";
  return "[contain-intrinsic-size:auto_14rem]";
}

/**
 * Module-scope cache (never `useState`/`useRef`-owned - not a hook value the
 * compiler tracks for immutability at all), keyed by each `ChatTimeline`
 * mount's own `listRef` object - a stable identity for the lifetime of that
 * mounted instance (a fresh mount naturally starts a fresh cache entry, and
 * multiple simultaneously-mounted tiles never share one - which now includes
 * the retained-but-deselected chats a pane keeps alive, since pane chat
 * retention changed that). Same shape as
 * `rendered-messages.ts`'s per-context `WeakMap`s.
 *
 * The earlier `useState`-held `Map`
 * mutated mid-render was flagged as a lint loophole, not real purity - a
 * speculative/discarded React render still executes `useMemo`'s callback and
 * could publish a cache write that a LATER, actually-committed render then
 * reads. This shape is safe under that scenario for the same reason
 * `rendered-messages.ts`'s caches are: every read is immediately followed by
 * a fresh, from-scratch correctness check against the CURRENT real input,
 * never a trust-the-cache-blindly hit. Walking the scenario -
 * `computeStableChatTimelineRows(rows, previous)` per row either (a) reuses
 * `previous.byId.get(row.id)` ONLY when `isChatMessageUnchanged` confirms
 * every tracked field matches the CURRENT real `row`, or (b) falls back to
 * `row` itself - the fresh object the CURRENT real props already carry,
 * never a value derived FROM `previous`. So if a discarded speculative
 * render (rows never actually committed) writes a polluted `previous` into
 * the cache, the next REAL render can only ever (a) correctly reuse a
 * reference when its content genuinely, byte-for-byte matches what's
 * already cached - reuse is never wrong merely because of which past render
 * produced the cached value - or (b) miss and fall back to its own real,
 * already-correct `row` - never displaying wrong content. The one possible
 * cost of pollution is a missed reuse opportunity (an extra `ChatMessage`
 * memo-bail re-render), the same failure mode `rendered-messages.ts`'s own
 * cache-key mismatch path has, not a correctness bug.
 */
const stableChatTimelineRowsCache = new WeakMap<
  RefObject<LegendListRef | null>,
  StableTranscriptListRowsState
>();

/**
 * The row shape each mounted timeline last RENDERED, keyed by that
 * mount's `listRef` exactly as `stableChatTimelineRowsCache` is. Written only
 * from a layout effect, so a render React discards never advances it - which
 * is the whole point of keeping it separate from the row-reuse cache above,
 * whose entry is published during render by design.
 */
const committedChatTimelineKeysCache = new WeakMap<
  RefObject<LegendListRef | null>,
  ReadonlyArray<string>
>();

/** Returns a structurally-shared copy of `rows`: for each row whose content
 *  hasn't changed since last call, the previous object reference is reused.
 *  `messages` is rebuilt wholesale on every store update (every streaming
 *  token), so this runs on nearly every render - a `use-mounted-pane-tabs.ts`
 *  -style adjust-state-during-render retry would cost a genuine extra render
 *  pass on that hot path, not just a Strict Mode dev artifact. See
 *  `stableChatTimelineRowsCache`'s own doc comment for the cache shape and
 *  why it stays correct under a discarded speculative render.
 *
 *  Row reuse is all this decides. Anything that has to reason about what the
 *  list last RENDERED - the row shape the MVCP data channel rides - reads
 *  `committedChatTimelineKeysCache` instead, precisely because this entry is
 *  published during render and a discarded render can move it. */
function useStableChatTimelineRows(
  listRef: RefObject<LegendListRef | null>,
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyArray<TranscriptListRow> {
  return useMemo(() => {
    const previous =
      stableChatTimelineRowsCache.get(listRef) ??
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE;
    const next = computeStableTranscriptListRows(rows, previous);
    stableChatTimelineRowsCache.set(listRef, next);
    return next.result;
  }, [rows, listRef]);
}

/**
 * Whether `rows` changes the row shape - a row's key or its kind, by index -
 * relative to the shape this timeline last actually RENDERED: the signal
 * `maintainVisibleContentPosition` and the structural settle both ride.
 *
 * The baseline is published from a layout effect, never from render, and that
 * is the whole design: React discards renders, and a baseline a discarded one
 * advanced makes the real render that replaces it compare against a sequence
 * nothing ever rendered. Concretely - committed `[A,B]`, a discarded render of
 * `[A,B,C]`, then a real `[A,B,C']` - a render-time baseline would compare
 * three keys against three, call the genuine insertion settled content, and
 * hand it to the library with its anchor off. A discarded render runs no
 * layout effect, so it cannot move this.
 *
 * `listRef` is used only as the per-mount map key, exactly as
 * `stableChatTimelineRowsCache` uses it; its `current` is never read here.
 */
function useCommittedKeySequenceChanged(
  listRef: RefObject<LegendListRef | null>,
  rows: ReadonlyArray<TranscriptListRow>,
): boolean {
  const keySequenceChanged = useMemo(
    () =>
      didTranscriptListKeySequenceChange(
        committedChatTimelineKeysCache.get(listRef),
        rows,
      ),
    [listRef, rows],
  );

  useLayoutEffect(() => {
    committedChatTimelineKeysCache.set(
      listRef,
      transcriptListKeySequence(rows),
    );
  }, [listRef, rows]);

  return keySequenceChanged;
}

/**
 * One transcript row. A live profile measured a divider drag
 * across two heavy transcripts at ~2x the idle frame budget (19.5-24% of
 * frames over 1.5x budget, 50-75ms long tasks); a count-only ResizeObserver
 * pass recorded substantial multi-row churn per pointermove (~22 entries in
 * a typical callback - not literally every mounted row on every event).
 * During a panel-resize drag (`traycer-panel-resizing` on `<html>`),
 * `ChatTimeline`'s capture pass (wired through
 * `registerPanelResizeParticipant`) marks each row that was on-screen at
 * drag START with `data-panel-resize-visible`; only UNMARKED rows flip to
 * `content-visibility: hidden` below - marked rows stay live and can still
 * re-render/remeasure normally. The `auto` keyword in the per-role
 * `contain-intrinsic-size` hints below means a row that was already laid out
 * before the drag keeps its own last-remembered size once hidden; the
 * accompanying role length (8rem/4rem/14rem) is only the fallback for a row
 * that mounts already-frozen, i.e. has no remembered size to fall back on
 * (CSS Sizing Level 4's "last remembered size" - `auto` prefers it when one
 * exists, the length is the no-memory fallback, not the other way around).
 * So LegendList's measured heights survive the freeze untouched and one
 * reflow on release restores content at the final width.
 */
/** The header the first row draws while the list anchors to the bottom. */
function ChatTimelineLeadingHeader(): ReactNode {
  const store = use(ChatTimelineRowCtx);
  const subscribe = store?.subscribe ?? subscribeToNothing;
  const read = useCallback(() => store?.get().leadingHeader ?? null, [store]);
  return useSyncExternalStore(subscribe, read, read);
}

function subscribeToNothing(): () => void {
  return () => undefined;
}

const ChatTimelineRow = memo(function ChatTimelineRow({
  rowKey,
  message,
  part,
}: {
  rowKey: string;
  message: ChatMessageModel;
  part: TranscriptRowPart | null;
}) {
  const sharedStore = use(ChatTimelineRowCtx);
  if (sharedStore === null) {
    throw new Error("ChatTimelineRow must render inside ChatTimeline");
  }
  const share = useChatTimelineRowShare(sharedStore, message);
  const readingWidth = useReadingWidthStyle();
  const marks = useCourierThreadMarks();
  const highlightStore = use(NavigationHighlightStoreContext);
  const navigationHighlight = useRowNavigationHighlight(
    highlightStore,
    message.id,
  );
  const { onRowMount } = share;
  const highlightRow = navigationHighlight === "row";

  // LegendList's size callback is not a mount callback: a recycled row whose
  // cached height is unchanged does not report a size delta. Find needs this
  // commit-boundary signal to resume a pending reveal for every real row mount.
  useLayoutEffect(() => {
    onRowMount?.(message.id);
  }, [message.id, onRowMount]);

  if (marks !== null) {
    return (
      <CourierTimelineRow
        rowKey={rowKey}
        message={message}
        part={part}
        marks={marks}
        highlightRow={highlightRow}
        share={share}
      />
    );
  }

  return (
    <div
      data-message-id={message.id}
      data-row-key={rowKey}
      data-navigation-highlighted={highlightRow ? "true" : undefined}
      className={cn(
        // The message box's column, as a bot's row has it: the reading width
        // caps the content box inside the box's own 1rem gutter, so the
        // transcript and the message box share both edges at any width.
        "mx-auto box-content w-[calc(100%-2rem)] rounded-lg px-4 transition-[background-color,box-shadow] duration-300 [contain:layout_paint_style] [.traycer-panel-resizing_&:not([data-panel-resize-visible])]:[content-visibility:hidden]",
        // The gap BELOW a row, which a split turn's inner boundaries must not
        // have: each part's own `py-1` meets its neighbour's for exactly the
        // `gap-2` the turn has between items when it is drawn whole.
        chatTimelineRowBottomPaddingClassName(part),
        readingWidth.className,
        highlightRow && CHAT_NAVIGATION_HIGHLIGHT_CLASSNAME,
        chatTimelineRowSizeHintClassName(message.role),
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <ChatMessage
        message={message}
        actions={share.actions}
        backgroundToolBlockIds={share.backgroundToolBlockIds}
        nextStepActions={share.nextStepActions}
        part={part}
      />
    </div>
  );
});

/**
 * What a row of a bot's conversation ends on: a bubble, whose line shows
 * nothing at rest and opens over the gap below it, or anything else. A
 * bubble's time is inside the bubble.
 */
type CourierRowEnding = "closed-line" | "other";

function courierRowEnding(input: {
  readonly message: ChatMessageModel;
  readonly part: TranscriptRowPart | null;
}): CourierRowEnding {
  const { message } = input;
  if (message.role === "user") return "closed-line";
  if (message.role !== "assistant" || message.runState !== null) {
    return "other";
  }
  const last = assistantTurnPartLastSegment(message.segments, input.part);
  return last?.kind === "text" && last.browserSession === undefined
    ? "closed-line"
    : "other";
}

/**
 * The gap below a row of a bot's conversation: a run's end stands apart, and
 * anything else, a split turn's inner boundary included, is the `gap-2` the
 * turn has between items when it is drawn whole. A run never ends mid-turn.
 * Off a phone, a row ending on a closed line keeps the line's height instead,
 * for the line to open in: a list item paints nothing outside its own box. A
 * phone's line opens in place, and its rows stand closer.
 */
function courierRowBottomPaddingClassName(
  endsRun: boolean,
  ending: CourierRowEnding,
  phone: boolean,
): string {
  if (phone) return endsRun ? "pb-3.75" : "pb-2";
  if (ending === "closed-line") return "pb-6.5";
  return endsRun ? "pb-4.5" : "pb-2";
}

/**
 * A transcript that draws no row: the conversation's header, and a bot
 * conversation's pull request cards on their own where the first row would
 * be (`standalone`), or the empty state when it has neither.
 */
function ChatTimelineWithoutRows(props: {
  readonly header: ReactNode;
  readonly listHeader: ReactNode;
}) {
  const pullRequestCards = use(CourierPullRequestCardsContext);
  if (
    props.header === null &&
    (pullRequestCards === null || pullRequestCards.standalone.length === 0)
  ) {
    return <ChatEmptyState />;
  }
  return (
    <div className="flex h-full flex-col overflow-y-auto overscroll-y-contain">
      {props.listHeader}
      <CourierStandalonePullRequestCards />
    </div>
  );
}

/**
 * A bot conversation's pull request cards while it draws no row, which the
 * provider decides (`standalone`): after the header and every row, so after
 * the placeholders of history not loaded yet, which keep their place as they
 * load. Nothing once a row is drawn, when each card goes with its row.
 */
function CourierStandalonePullRequestCards() {
  const pullRequestCards = use(CourierPullRequestCardsContext);
  const readingWidth = useReadingWidthStyle();
  if (pullRequestCards === null || pullRequestCards.standalone.length === 0) {
    return null;
  }
  return (
    <div
      data-testid="courier-standalone-pull-requests"
      className={cn(
        "mx-auto box-content w-[calc(100%-2rem)] px-4",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <CourierPullRequestCardList
        cards={{
          pullRequests: pullRequestCards.standalone,
          open: pullRequestCards.open,
        }}
        className="pb-4.5"
      />
    </div>
  );
}

/** Above the first message the person had not seen when the chat came on screen. */
function CourierNewDivider() {
  return (
    <div
      data-unread-divider
      className="flex items-center gap-2.5 pb-3 text-ui-xs font-semibold text-info-foreground before:h-px before:flex-1 before:bg-info-foreground/45 after:h-px after:flex-1 after:bg-info-foreground/45"
    >
      New
    </div>
  );
}

/**
 * The time under a run that ends on a card, which has no line of its own;
 * none while the Layout setting hides message times.
 */
const COURIER_CARD_RUN_TIME_CLASSNAME =
  "self-start px-1 pt-2 text-ui-xs text-muted-foreground tabular-nums";

/**
 * One row of a bot's conversation: the reading column, the day separator that
 * opens a day, the pull requests its turn opened that no bubble followed, and
 * the time under a run of cards it ends, at the gap below it that
 * {@link courierRowBottomPaddingClassName} gives. The first drawn row also
 * carries, above it, the pull requests of turns before it the view draws
 * nothing of.
 *
 * The column is the message box's: the reading width caps the row's content
 * box, inside the same 1rem gutter the box keeps from the pane's edges, so
 * bubbles and box share both edges at any width.
 */
function CourierTimelineRow({
  rowKey,
  message,
  part,
  marks,
  highlightRow,
  share,
}: {
  rowKey: string;
  message: ChatMessageModel;
  part: TranscriptRowPart | null;
  marks: CourierThreadMarks;
  highlightRow: boolean;
  share: ChatTimelineRowShare;
}) {
  const pullRequestCards = use(CourierPullRequestCardsContext);
  const readingWidth = useReadingWidthStyle();
  // A phone's line opens in place, growing its row while it is open.
  const phone = useIsMobileViewport();
  const day = marks.dayBefore.get(rowKey);
  // Follows the Timestamps setting, as every bubble's own time does.
  const timesShown = useTimestampsShown();
  const cardRunTime = timesShown
    ? (marks.cardRunTime.get(rowKey) ?? null)
    : null;
  const cards = rowPullRequestCards(pullRequestCards, message.id, part);
  const { actions } = share;
  const ending =
    cards.below === null && cardRunTime === null
      ? courierRowEnding({ message, part })
      : "other";
  return (
    <div
      data-message-id={message.id}
      data-row-key={rowKey}
      data-navigation-highlighted={highlightRow ? "true" : undefined}
      className={cn(
        "mx-auto box-content flex w-[calc(100%-2rem)] flex-col rounded-lg px-4 transition-[background-color,box-shadow] duration-300 [contain:layout_paint_style] [.traycer-panel-resizing_&:not([data-panel-resize-visible])]:[content-visibility:hidden]",
        courierRowBottomPaddingClassName(
          marks.runEnd.has(rowKey),
          ending,
          phone,
        ),
        readingWidth.className,
        highlightRow && COURIER_NAVIGATION_HIGHLIGHT_CLASSNAME,
        chatTimelineRowSizeHintClassName(message.role),
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {day === undefined ? null : (
        <span className="self-center pt-2 pb-4.5 text-ui-xs text-muted-foreground">
          {day}
        </span>
      )}
      {cards.above === null ? null : (
        // Earlier than the row: the gap under them is a run's end.
        <CourierPullRequestCardList cards={cards.above} className="pb-4.5" />
      )}
      {marks.unreadFrom === rowKey ? <CourierNewDivider /> : null}
      <CourierRowAuthor rowKey={rowKey} message={message} marks={marks}>
        <ChatMessage
          message={message}
          actions={actions}
          backgroundToolBlockIds={share.backgroundToolBlockIds}
          nextStepActions={share.nextStepActions}
          part={part}
        />
      </CourierRowAuthor>
      {cards.below === null ? null : (
        <CourierPullRequestCardList cards={cards.below} className="pt-2" />
      )}
      {cardRunTime === null ? null : (
        <span className={COURIER_CARD_RUN_TIME_CLASSNAME}>{cardRunTime}</span>
      )}
    </div>
  );
}

/** Pull request cards in one place, and what their Open does. */
interface PullRequestCardsHere {
  readonly pullRequests: ReadonlyArray<PrLightItem>;
  readonly open: () => void;
}

/**
 * The cards a row draws above its message, on its first part only, and at
 * its end, on its last part only; `null` where it draws none.
 */
function rowPullRequestCards(
  cards: CourierPullRequestCards | null,
  messageId: string,
  part: TranscriptRowPart | null,
): {
  readonly above: PullRequestCardsHere | null;
  readonly below: PullRequestCardsHere | null;
} {
  if (cards === null) return { above: null, below: null };
  const here = (
    pullRequests: ReadonlyArray<PrLightItem> | undefined,
    drawn: boolean,
  ): PullRequestCardsHere | null =>
    pullRequests === undefined || !drawn
      ? null
      : { pullRequests, open: cards.open };
  return {
    above: here(
      cards.aboveMessageId.get(messageId),
      part === null || part.index === 0,
    ),
    below: here(
      cards.byMessageId.get(messageId),
      part === null || part.index === part.count - 1,
    ),
  };
}

/** A row's pull request cards, above or below it. */
function CourierPullRequestCardList(props: {
  readonly cards: PullRequestCardsHere;
  readonly className: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2", props.className)}>
      {props.cards.pullRequests.map((pr) => (
        <CourierPullRequestCard
          key={pr.prUrl}
          pr={pr}
          onOpen={props.cards.open}
        />
      ))}
    </div>
  );
}
