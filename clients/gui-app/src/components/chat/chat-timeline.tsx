import { ActivityFoldScope } from "./activity-fold-scope";
import { useTileBodyVisibleWhile } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { segmentKey } from "@/stores/chats/segment-block-ids";
import { useSetActivityGroupOpen } from "@/stores/chats/activity-group-open-store-context";
import { useHoldChatPaint } from "./chat-first-paint";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { courierLineFindUnitId } from "@/components/courier/courier-find-units";
import { CourierLine } from "@/components/courier/courier-line";
import {
  isLinesOnly,
  leadingLineCount,
} from "@/components/courier/courier-lines";
import { SandboxSetupTranscriptContext } from "@/components/sandbox-setup/sandbox-setup-transcript-context";
import { OldHistoryFoldRow } from "@/components/courier/old-history-fold-row";
import { OutsideActivityRow } from "@/components/courier/outside-fold-divider";
import type { ActivityItem } from "@/components/courier/outside-activity";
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
  renderedRowStamp,
  renderedTailIsCurrent,
} from "@/components/chat/chat-rendered-tail-proof";
import { useCommittedReaderAnchor } from "@/components/chat/chat-reader-anchor-projection";
import {
  createContext,
  memo,
  use,
  useCallback,
  useLayoutEffect,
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
import { appLogger } from "@/lib/logger";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { cn } from "@/lib/utils";
import { ChatEmptyState } from "@/components/chat/chat-empty-state";
import { BotServiceLines } from "@/components/chat/bot-service-lines";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { TranscriptEndInsetContext } from "@/components/chat/transcript-end-inset-context";
import {
  TranscriptShownContext,
  type TranscriptShownListener,
} from "@/components/chat/transcript-shown-context";
import { useCourierActionPlacement } from "@/components/courier/use-courier-action-room";
import { useCourierTouchLine } from "@/components/courier/use-courier-touch-line";
import { CourierCardRunTime } from "@/components/courier/courier-bubble-stamp";
import { CourierRowAuthor } from "@/components/courier/courier-row-author";
import {
  CourierSkinContext,
  useCourierSkin,
} from "@/components/courier/courier-skin-context";
import {
  CourierThreadContext,
  useCourierThreadMarks,
  DetailedUnreadRowContext,
  NewActivityLineContext,
  RevealUnreadReplyContext,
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
  useReplayNavigationHighlight,
  useRowNavigationHighlightGeneration,
} from "@/components/chat/chat-navigation-highlight";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { chatTimelineGetItemType } from "@/components/chat/chat-messages-scroll-helpers";
import { registerPanelResizeParticipant } from "@/lib/layout/panel-resizing-class";
import {
  holdOffscreenRowWidths,
  releaseRowWidths,
} from "@/components/chat/chat-timeline-panel-resize-snapshot";
import {
  computeStableTranscriptListRows,
  didTranscriptListKeySequenceChange,
  EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
  type StableTranscriptListRowsState,
} from "./chat-stable-rows";
import { useFullscreenPinnedRowKeys } from "@/lib/sandbox/overlay-owner";
import { ChatTranscriptPlaceholderRow } from "./chat-transcript-placeholder-row";
import type { ChatTranscriptRowHeightMemory } from "./chat-transcript-row-height-memory";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptRowPart } from "@/stores/chats/assistant-turn-parts";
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

function resolveChatTimelineMvcp(
  keySequenceChanged: boolean,
): MaintainVisibleContentPositionConfig<TranscriptListRow> {
  return keySequenceChanged
    ? CHAT_TIMELINE_MVCP_WITH_DATA
    : CHAT_TIMELINE_MVCP_SIZE_ONLY;
}

// Report the measured header size through `onListMetricsChange` for restores.
const CHAT_TIMELINE_LIST_HEADER = (
  <div aria-hidden="true" className="h-3 sm:h-4" />
);
const CHAT_TIMELINE_LIST_FOOTER = (
  <div aria-hidden="true" className="h-3 sm:h-4" />
);

function TimelineFoot(props: {
  readonly classic: boolean;
  readonly aboveDock: boolean;
}): ReactNode {
  if (!props.classic) return <CourierActionFoot aboveLine={props.aboveDock} />;
  return props.aboveDock ? null : CHAT_TIMELINE_LIST_FOOTER;
}

/** Leave the full 1.25rem extension of Below buttons above the working
 * line. Without the line the buttons can share the row's bottom padding. */
function CourierActionFoot(props: { readonly aboveLine: boolean }): ReactNode {
  const placement = useCourierActionPlacement();
  const touch = useCourierTouchLine();
  return !touch && placement === "below" ? (
    <div aria-hidden className={props.aboveLine ? "h-5" : "h-3"} />
  ) : null;
}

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
  readonly whole?: boolean;
  readonly isOldRow: (row: TranscriptListRow) => boolean;
  readonly onToggleFold: () => void;
  readonly foldRef: (row: HTMLDivElement | null) => void;
  /**
   * Whether the fold has just arrived: its divider, if the list draws it in
   * that frame, draws itself in.
   */
  readonly foldEasingIn: boolean;
}

export interface ChatTimelineProps {
  readonly foldTurnId?: string | null;
  /** A chat tile reserves the line in its dock. Standalone transcripts keep their footer. */
  readonly aboveDock?: boolean | undefined;
  readonly firstMessageHeader?: ReactNode;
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
  /** Navigation positions in this exact slice, when already built by the owner. */
  readonly rowIndex?: ReadonlyMap<string, number>;
  /**
   * Which ROW indexes the viewport is showing, from LegendList's viewability
   * pass - `[fromIndex, toIndex)` over `rows`, buffered by the list's render
   * window so hydration modestly prefetches around the reading line. The
   * windowed line turns this into ordinal-range hydration requests; on the
   * legacy line the ranges resolve to no ordinals and the report is inert.
   * `topIndex` is the first row in view, which the buffered ones can precede.
   */
  readonly onVisibleRowRangeChange?: (
    fromIndex: number,
    toIndex: number,
    topIndex: number,
    bottomIndex: number,
  ) => void;
  readonly taskTitle: string;
  readonly backgroundToolBlockIds: ReadonlySet<string>;
  readonly getMessageActions: (
    message: ChatMessageModel,
  ) => ChatMessageActions | null;
  readonly nextStepActions: NextStepActionHandler | null;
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
  readonly openingTail?: boolean;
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
  readonly isFollowTailRowCurrent?: (row: TranscriptListRow) => boolean;
  readonly onFollowProofComplete?: (() => void) | undefined;
  readonly followIndexedRowCount?: number | undefined;
  readonly followOmittedOrdinals?: ReadonlySet<number> | undefined;
  readonly isFollowIndexedGapOmitted?:
    | ((ordinal: number) => boolean)
    | undefined;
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
  /** Monotonic landing counter so repeated jumps to the same target replay the highlight animation. */
  readonly navigationHighlightedGeneration?: number;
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
  readonly onRowMount?: (messageId: string, row: HTMLElement | null) => void;
  /**
   * The list's measured space above its first row: its header, as the list
   * pads nothing above its rows. The free-scrolling save path needs it as the top-offset adjustment that
   * `initialScrollIndex` / `scrollToIndex` re-add on restore (the
   * exact-pixel contract) - `positionAtIndex` is content-relative and does
   * not include it.
   */
  readonly onListMetricsChange?: (metrics: {
    readonly topOffsetAdjustment: number;
  }) => void;
}

function useOpeningDrawDistance(openingTail: boolean | undefined) {
  // Render only the viewport until the first end position has painted.
  const [visibleOnly, setVisibleOnly] = useState(openingTail);
  useLayoutEffect(() => {
    if (!visibleOnly) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setVisibleOnly(false));
    });
    return () => cancelAnimationFrame(frame);
  }, [visibleOnly]);
  return visibleOnly ? 0 : undefined;
}

/**
 * LegendList-owned chat transcript. Renders our existing `ChatMessage` rows
 * unchanged. Bottom-follow is a strict 1px edge, owned by
 * `useChatTimelineFollowLatch` (see that module) rather than LegendList's
 * own `maintainScrollAtEnd`, which this component never enables.
 * Keep SIZE anchoring on to stabilize detached readers through layout
 * changes. Enable DATA when the committed nonempty list changes length,
 * row keys or row kinds.
 */
export const ChatTimeline = memo(function ChatTimeline({
  rows: inputRows,
  foldTurnId,
  aboveDock,
  firstMessageHeader,
  rowIndex,
  onVisibleRowRangeChange,
  taskTitle,
  backgroundToolBlockIds,
  getMessageActions,
  nextStepActions,
  listRef,
  onScroll,
  className,
  initialScrollAtEnd = true,
  openingTail,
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
  isFollowTailRowCurrent,
  onFollowProofComplete,
  followIndexedRowCount,
  followOmittedOrdinals,
  isFollowIndexedGapOmitted,
  readerAnchor,
  readerAnchorSourceForProp,
  onReaderAnchorSource,
  isTranscriptWindowInvalidated,
  navigationHighlightedMessageId,
  navigationHighlightedBlockId,
  navigationHighlightedGeneration,
  rowHeightMemory = null,
  onItemSizeChanged,
  onRowMount,
  onListMetricsChange,
  oldHistory,
  ...rest
}: ChatTimelineProps) {
  const drawDistance = useOpeningDrawDistance(openingTail);
  const [mount] = useState(() => ({}));
  const { result: rows, byKey } = useMemo(() => {
    const previous =
      stableRows.get(mount) ?? EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE;
    const next = computeStableTranscriptListRows(
      rowIndex === undefined ? inputRows : { rows: inputRows, byKey: rowIndex },
      previous,
    );
    stableRows.set(mount, next);
    return next;
  }, [inputRows, mount, rowIndex]);
  const courierSkin = useCourierSkin();
  // Detailed rows keep their usual spacing between messages. Only the
  // last one meets the dock, with the same gap as a Focused bubble.
  // Without a dock, keep the footer the transcript opened with until
  // its old rows fold. Adding a footer changes the reader's starting row.
  const [openedClassic] = useState(!courierSkin);
  const { classic, lastAboveDock } = useMemo(() => {
    const classic =
      !courierSkin ||
      ((aboveDock || openedClassic) && oldHistory?.whole === true);
    return {
      classic,
      lastAboveDock: aboveDock && classic ? rows.at(-1)?.key : undefined,
    };
  }, [courierSkin, aboveDock, openedClassic, oldHistory, rows]);
  const readerView = useMemo(
    () => rowIndex && { focused: courierSkin, index: rowIndex },
    [courierSkin, rowIndex],
  );

  const { keySequenceChanged, retainedTail } = useCommittedRowChange(
    mount,
    rows,
    byKey,
  );

  // Set from a row-shape-changing commit until its layout has settled; see
  // the effect that owns it below.
  const structuralCommitUnsettledRef = useRef(false);
  const isLatchReattachSuppressed = useCallback(
    (): boolean =>
      structuralCommitUnsettledRef.current || isReattachSuppressed?.() === true,
    [isReattachSuppressed],
  );
  const isPassiveReattachProven = useCallback(
    (key: string): boolean => {
      const list = listRef.current;
      return (
        list !== null &&
        isFollowTailRowCurrent !== undefined &&
        renderedTailIsCurrent(list, rows, key, {
          indexedRowCount: followIndexedRowCount,
          omittedOrdinals: followOmittedOrdinals,
          isIndexedGapOmitted: isFollowIndexedGapOmitted,
          onProven: onFollowProofComplete,
          isCurrent: (row, element) => {
            if (!isFollowTailRowCurrent(row)) return false;
            if (row.kind === "placeholder" && row.unavailable === true) {
              const rendered = element.querySelector(
                "[data-follow-unavailable]",
              );
              if (!(rendered instanceof HTMLElement)) return false;
              const style = getComputedStyle(rendered);
              return (
                style.visibility !== "hidden" &&
                style.display !== "none" &&
                rendered.getAttribute("data-follow-unavailable") ===
                  renderedRowStamp(row)
              );
            }
            if (row.kind !== "hydrated") return false;
            const rendered = element.querySelector("[data-row-key]");
            if (!(rendered instanceof HTMLElement)) return false;
            const style = getComputedStyle(rendered);
            return (
              style.visibility !== "hidden" &&
              rendered.getAttribute("data-row-key") === row.key &&
              rendered.getAttribute("data-follow-stamp") ===
                renderedRowStamp(row.model)
            );
          },
        })
      );
    },
    [
      followIndexedRowCount,
      followOmittedOrdinals,
      isFollowIndexedGapOmitted,
      isFollowTailRowCurrent,
      listRef,
      onFollowProofComplete,
      rows,
    ],
  );

  const followLatch = useChatTimelineFollowLatch(
    listRef,
    initialScrollAtEnd,
    rows.length > 0,
    {
      readerView,
      onFollowIntentChange,
      onReaderGesture,
      isCorrectionSuppressed: isFollowCorrectionSuppressed,
      resolveSuppressedEndLanding,
      isReattachSuppressed: isLatchReattachSuppressed,
      isTailOutsideList,
      isPassiveReattachProven,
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

  const foldScroller = useCallback(
    () => listRef.current?.getScrollableNode() ?? null,
    [listRef],
  );
  // The rows of the last commit: a fold that starts now has paid for them.
  const paidKeys = useRef(byKey);
  // The same logical slice can span multiple physical rows. A gap between
  // nonadjacent rows is real content, never a pending shrink.
  const canWaitForPlacement = useCallback(
    (row: string, steer: string) => {
      const index = paidKeys.current.get(row);
      return (
        index !== undefined &&
        paidKeys.current.get(steer) === index + 1 &&
        followLatch.canFoldActivity()
      );
    },
    [followLatch],
  );
  const beginFold = useCallback<typeof followLatch.beginActivityFold>(
    (node, carried, exit) =>
      followLatch.beginActivityFold(node, carried, {
        ...exit,
        paid: paidKeys.current,
      }),
    [followLatch],
  );
  const priorFoldTurn = useRef(foldTurnId);
  useLayoutEffect(() => {
    paidKeys.current = byKey;
    if (priorFoldTurn.current && priorFoldTurn.current !== foldTurnId)
      followLatch.releaseActivityFold(true);
    priorFoldTurn.current = foldTurnId;
  }, [byKey, foldTurnId, followLatch]);

  const readerAnchorSource = followLatch.readerAnchor;
  const noteReaderAnchorSupplied = followLatch.noteReaderAnchorSupplied;
  useLayoutEffect(() => {
    if (!onReaderAnchorSource) return;
    onReaderAnchorSource(readerAnchorSource);
    return () => onReaderAnchorSource(null);
  }, [onReaderAnchorSource, readerAnchorSource]);

  const canHoldReaderAnchor = followLatch.canHoldReaderAnchor;
  const committedReaderAnchor = useCommittedReaderAnchor({
    anchor: readerAnchor,
    sourceIsCurrent: readerAnchorSourceForProp === readerAnchorSource,
    canHold: canHoldReaderAnchor,
    noteSupplied: noteReaderAnchorSupplied,
  });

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
    navigationHighlightedGeneration,
  );

  const header = use(ChatTimelineHeaderContext);
  const setupTranscript = use(SandboxSetupTranscriptContext);
  const shownListener = use(TranscriptShownContext);
  const drawsList = rows.length > 0;
  const rowsHeld = useRowsHeldUnseen(shownListener);
  const waitingForRows = drawsList && rowsHeld;
  const visible = useTileBodyVisibleWhile(waitingForRows);
  // Shown once the list holds the rows it shows at the heights they are drawn
  // at: it can become ready on a first measure its rows have since left, and
  // move them a frame later when it takes their new size.
  const loadedRef = useRef(false);
  const reportShownOnceMeasured = useCallback((): void => {
    const list = listRef.current;
    if (
      shownListener === null ||
      !loadedRef.current ||
      !visible ||
      shownListener.isShown() ||
      list === null ||
      !listHoldsDrawnSizes(list, rows.length)
    )
      return;
    shownListener.shown();
  }, [listRef, rows.length, shownListener, visible]);
  const handleLoad = useCallback((): void => {
    loadedRef.current = true;
    reportShownOnceMeasured();
  }, [reportShownOnceMeasured]);
  useLayoutEffect(() => {
    // An empty timeline unmounts the list. The next one needs its own load.
    if (!drawsList) {
      loadedRef.current = false;
      return;
    }
    shownListener?.mounted();
    // A move can finish after the list loaded. Check its current measurements
    // when the listener attaches and when a retained tab becomes visible.
    reportShownOnceMeasured();
  }, [drawsList, shownListener, reportShownOnceMeasured]);
  useHoldChatPaint(waitingForRows);
  const [lastSetupWorktreeKey, setLastSetupWorktreeKey] = useState<
    string | null
  >(null);
  // `rows` is rebuilt on every streamed delta. The layout keeps its identity
  // until what the setup rows draw moves, so neither `extraData` nor the list
  // header changes on a delta that leaves the setup rows alone.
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
        {firstMessageHeader}
        {CHAT_TIMELINE_LIST_HEADER}
        {header}
        {setupHeader}
      </>
    ),
    [firstMessageHeader, header, setupHeader],
  );
  // The list takes a null footer for no footer, which changes how it holds to
  // the end, so the fragment keeps one present in a bot's chat.
  const listFooter = useMemo(
    () => (
      <>
        <BotServiceLines />
        <TimelineFoot classic={classic} aboveDock={aboveDock === true} />
      </>
    ),
    [classic, aboveDock],
  );

  const sharedState = useMemo<ChatTimelineRowSharedState>(
    () => ({
      taskTitle,
      backgroundToolBlockIds,
      getMessageActions,
      nextStepActions,
      onRowMount,
    }),
    [
      taskTitle,
      backgroundToolBlockIds,
      getMessageActions,
      nextStepActions,
      onRowMount,
    ],
  );
  const rowSharedStore = useChatTimelineRowSharedStore(sharedState);

  // `endBuffered` is the last BUFFERED index, inclusive; the consumer takes
  // an end-exclusive range. Reported from the buffered bounds rather than the
  // strictly-visible ones so hydration warms the rows the list is about to
  // mount, not only the ones already on screen.
  const handleViewableItemsChanged = useCallback(
    (info: OnViewableItemsChangedInfo<TranscriptListRow>): void => {
      onVisibleRowRangeChange?.(
        info.startBuffered,
        info.endBuffered + 1,
        info.start,
        info.end,
      );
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
    (item: Exclude<TranscriptListRow, { readonly kind: "fold" }>) => {
      // A placeholder reserves its row's last measured height and paints none
      // of the setup rows. That height holds them only if they were drawn at
      // that measure; otherwise the row grows by their height once when it
      // hydrates, and the list holds the reader's position.
      if (item.kind === "placeholder") {
        return (
          <ChatTranscriptPlaceholderRow
            entry={item.entry}
            ordinal={item.ordinal}
            heightMemory={rowHeightMemory}
            unavailableStamp={
              item.unavailable === true ? renderedRowStamp(item) : undefined
            }
          />
        );
      }
      const row = (
        <ChatTimelineRow
          rowKey={item.key}
          aboveDock={lastAboveDock === item.key}
          message={item.model}
          part={item.part}
          activity={item.activity ?? null}
        />
      );
      // One shape with or without setup rows: the row keeps its slot, so setup
      // rows appearing or going never remount it and lose its local state.
      return (
        <>
          {row}
          {setupRows?.afterWorktree?.rowKey === item.key
            ? setupRows.afterWorktree.content
            : null}
        </>
      );
    },
    [lastAboveDock, rowHeightMemory, setupRows],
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
    ({ item }: { item: TranscriptListRow }) => {
      if (item.kind === "fold") {
        return oldHistory === null ? null : (
          <OldHistoryFoldRow
            ref={oldHistory.foldRef}
            open={item.open}
            onToggle={oldHistory.onToggleFold}
            messageCount={item.messageCount}
            takeArrival={takeFoldArrival}
          />
        );
      }
      if (!courierSkin || oldHistory?.isOldRow(item) === true) {
        return (
          <CourierSkinContext value={false}>
            <CourierThreadContext value={null}>
              {renderTranscriptRow(item)}
            </CourierThreadContext>
          </CourierSkinContext>
        );
      }
      return renderTranscriptRow(item);
    },
    [courierSkin, oldHistory, renderTranscriptRow, takeFoldArrival],
  );
  // An old row and a bubble draw the same message differently, so they never
  // share a measured height.
  const getItemType = useMemo(
    () =>
      oldHistory === null || oldHistory.whole
        ? chatTimelineGetItemType
        : (item: TranscriptListRow) =>
            oldHistory.isOldRow(item)
              ? `old:${chatTimelineGetItemType(item)}`
              : chatTimelineGetItemType(item),
    [oldHistory],
  );
  const extraData = useMemo(
    () => ({ setupRows, oldHistory, courierSkin, lastAboveDock }),
    [oldHistory, setupRows, courierSkin, lastAboveDock],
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
      reportShownOnceMeasured();
    },
    [followLatch, onItemSizeChanged, reportShownOnceMeasured, rowHeightMemory],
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

  // A conversation reads from the top, a short one included: the list pads
  // nothing above its rows, so its header's size is all a restore re-adds
  // above row one.
  const handleMetricsChange = useCallback(
    (metrics: { readonly headerSize: number; readonly footerSize: number }) => {
      followLatch.followEndIfPermitted();
      onListMetricsChange?.({ topOffsetAdjustment: metrics.headerSize });
    },
    [followLatch, onListMetricsChange],
  );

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
  // Hold end writes during a void and while a new tail stands at estimates
  // that WebKit can revert or clamp. Follow insertions above the old end
  // before paint, even when a newer reply arrived in the same snapshot or
  // the window was voided again before this commit. Otherwise the virtualizer
  // can unmount the old last row for a frame.
  // The first requested frame runs before this commit paints; the hold closes
  // in the second, after the replacement has rendered.
  const structuralSettleFrameRef = useRef<number | null>(null);
  const previousWindowInvalidatedRef = useRef(isTranscriptWindowInvalidated);
  const shapedRowsRef = useRef<readonly TranscriptListRow[] | null>(null);
  useLayoutEffect(() => {
    if (!keySequenceChanged) return;
    if (structuralSettleFrameRef.current !== null) {
      cancelAnimationFrame(structuralSettleFrameRef.current);
    }
    // This effect also runs when only the void changes. Those rows were
    // followed by the commit that brought them.
    const bringsRows = shapedRowsRef.current !== rows;
    shapedRowsRef.current = rows;
    if (isTranscriptWindowInvalidated && retainedTail && bringsRows) {
      followLatch.openRetainedTailPass();
    } else if (
      isTranscriptWindowInvalidated ||
      (previousWindowInvalidatedRef.current && !retainedTail)
    ) {
      followLatch.openStructuralHold();
    }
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
    retainedTail,
    listRef,
    rows,
  ]);

  // The voided window holds automatic correction too, from the void until its
  // index returns. Open any structural hold above before clearing the window
  // hold here, so a correction owed for a new tail waits for it to settle.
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

  // Register before paint so even an immediate divider drag can hold
  // offscreen rows at their starting widths (see `ChatTimelineRow`).
  // Clear held widths on unmount as well as at drag end.
  useLayoutEffect(() => {
    const capture = (): void => {
      const node = listRef.current?.getScrollableNode();
      if (node) holdOffscreenRowWidths(node);
    };
    const clear = (): void => {
      const node = listRef.current?.getScrollableNode();
      if (node) releaseRowWidths(node);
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
    <ActivityFoldScope
      turnId={foldTurnId}
      scroller={foldScroller}
      canFollow={followLatch.canFoldActivity}
      canWait={canWaitForPlacement}
      holdArrival={followLatch.holdFoldArrival}
      onExit={beginFold}
    >
      <NavigationHighlightStoreContext value={navigationHighlightStore}>
        <ChatTimelineRowCtx value={rowSharedStore}>
          <TranscriptEndInsetContext value={contentInsetEndAdjustment}>
            <LegendList<TranscriptListRow>
              ref={listRef}
              data={rows}
              readerAnchor={committedReaderAnchor}
              keyExtractor={chatTimelineKeyExtractor}
              getItemType={getItemType}
              renderItem={renderItem}
              extraData={extraData}
              estimatedItemSize={90}
              drawDistance={drawDistance}
              alwaysRender={alwaysRender}
              // Keep LegendList's proximity threshold explicit for onEndReached and
              // presentation consumers. Follow ownership deliberately reads only
              // fresh DOM geometry inside the latch; this 10% band can never
              // re-attach a detached reader.
              onEndReachedThreshold={CHAT_TIMELINE_NEAR_END_THRESHOLD}
              initialScrollAtEnd={initialScrollAtEnd || initialParkAtEnd}
              initialScrollIndex={initialScrollIndex ?? undefined}
              contentInsetEndAdjustment={contentInsetEndAdjustment}
              // The explicit zero narrows `isWithinMaintainScrollAtEndThreshold`
              // (used internally by the library's own content-inset compensation)
              // to `distanceFromEnd <= 0` rather than its 10%-of-viewport
              // default. The separate `isAtEnd` calculation owns the 1px edge
              // tolerance.
              maintainScrollAtEndThreshold={0}
              // SIZE is always on: it keeps a detached reader pixel-stable when
              // content above the viewport changes HEIGHT - a nested chain-open in
              // find, a row remeasuring above the reader.
              //
              // DATA rides the row shape, because the two things it is asked to
              // tell apart arrive on the same signal. The library treats any row
              // object it cannot prove equal as a structural data change, and while
              // that channel is on it arms an MVCP anchor lock on every such pass.
              // A held lock anchors every pass on one row and leaves new sizes to
              // an animation frame; until it runs, the patched library only draws
              // the rows in their new places. A streaming reply hands over a changed
              // array on every token, well inside the lock's 300ms expiry, so
              // leaving DATA on would hold that lock for the whole stream.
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
                CHAT_TIMELINE_SCROLLER_CLASS,
                rowsHeld && "invisible",
                className,
              )}
              style={
                {
                  "--transcript-end-inset": `${contentInsetEndAdjustment}px`,
                } as CSSProperties
              }
              {...TRANSCRIPT_LAYOUT_PASSIVE}
              ListHeaderComponent={listHeader}
              ListFooterComponent={listFooter}
              onLoad={handleLoad}
              {...rest}
            />
          </TranscriptEndInsetContext>
        </ChatTimelineRowCtx>
      </NavigationHighlightStoreContext>
    </ActivityFoldScope>
  );
});

/**
 * The list's scroller. The Legend List node is the sole scroll owner. It
 * deliberately uses the app-wide thin, transparent-track scrollbar theme from
 * index.css. Its gutter is always reserved, and the lower surfaces overlay
 * reserves the same one, so the transcript's column and the message box's
 * share both edges whether or not the transcript scrolls. The message box
 * overlays the list's foot: a scroll that brings something into view (a jump
 * to a card, a focused control) stops above it rather than under it.
 */
const CHAT_TIMELINE_SCROLLER_CLASS =
  "h-full overflow-x-hidden overflow-y-auto overscroll-y-contain [overflow-anchor:none] [scrollbar-gutter:stable] scroll-pb-(--transcript-end-inset)";

const subscribeNothing = (): (() => void) => () => undefined;

/** Whether the list's rows are held unseen until it is shown. */
function useRowsHeldUnseen(listener: TranscriptShownListener | null): boolean {
  return useSyncExternalStore(
    listener === null ? subscribeNothing : listener.subscribe,
    () => listener !== null && !listener.isShown(),
  );
}

/** Whether the list holds each row it draws at the height it is drawn at. */
function listHoldsDrawnSizes(list: LegendListRef, rowCount: number): boolean {
  const state = list.getState();
  let drawn = false;
  for (let index = 0; index < rowCount; index += 1) {
    const element: unknown = state.elementAtIndex(index);
    if (!(element instanceof HTMLElement)) continue;
    drawn = true;
    const size = state.sizeAtIndex(index);
    if (
      size === undefined ||
      Math.abs(size - element.getBoundingClientRect().height) > 0.5
    )
      return false;
  }
  return drawn;
}

/** The list's content box and item box, as Legend List lays them out. */
const SEEDED_CONTENT_CLASS =
  "box-border block min-h-full [overflow-anchor:none]";
const SEEDED_ITEM_CLASS = "[contain:layout_style_paint]";

const noSeededMessageActions = (): null => null;
const NO_SEEDED_TOOL_BLOCK_IDS: ReadonlySet<string> = new Set();
const SEEDED_ROW_SHARED_STATE: ChatTimelineRowSharedState = {
  taskTitle: "",
  backgroundToolBlockIds: NO_SEEDED_TOOL_BLOCK_IDS,
  getMessageActions: noSeededMessageActions,
  nextStepActions: null,
  onRowMount: undefined,
};

/**
 * Rows known before their chat draws any, each drawn where the chat's list
 * draws it and painted from the first frame: the list measures a row before
 * it shows it, and these have nothing to wait for. The rows take no actions;
 * the chat's own list replaces them (a new task's opening,
 * `OpeningChatTranscript`).
 */
export function SeededChatTimeline(props: {
  readonly aboveDock?: boolean | undefined;
  readonly firstMessageHeader?: ReactNode;
  readonly rows: ReadonlyArray<TranscriptListRow>;
  /** The message box's height, reserved under the last row as the list does. */
  readonly contentInsetEndAdjustment: number;
}): ReactNode {
  const { rows, contentInsetEndAdjustment } = props;
  const courierSkin = useCourierSkin();
  const header = use(ChatTimelineHeaderContext);
  const highlightStore = useNavigationHighlightStore(null, null, undefined);
  const rowSharedStore = useChatTimelineRowSharedStore(SEEDED_ROW_SHARED_STATE);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  // At the end, where a fresh chat's list starts, through every size the list,
  // its rows and the inset under them settle at, until the person scrolls up
  // and for as long as they stay there.
  const followsEndRef = useRef(true);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (scroller === null || content === null) return;
    let end = 0;
    const toEnd = (): void => {
      if (!followsEndRef.current) return;
      scroller.scrollTop = scroller.scrollHeight;
      end = scroller.scrollTop;
    };
    // A size that changed since leaves the list short of its end without a
    // scroll: only a position above the last one is the person's.
    const onScroll = (): void => {
      const { scrollTop, clientHeight, scrollHeight } = scroller;
      if (scrollHeight - clientHeight - scrollTop <= 1) {
        followsEndRef.current = true;
        end = scrollTop;
      } else if (scrollTop < end - 1) followsEndRef.current = false;
    };
    toEnd();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const start = headerRef.current;
    let height = start?.getBoundingClientRect().height ?? 0;
    const observer = new ResizeObserver(() => {
      const previous = height;
      height = start?.getBoundingClientRect().height ?? 0;
      if (followsEndRef.current) toEnd();
      else if (height !== previous && scroller.scrollTop >= previous) {
        // A detached reader already past the header keeps the same text
        // in view when setup changes height, as in the live list.
        scroller.scrollTop += height - previous;
      }
    });
    if (start !== null) observer.observe(start);
    observer.observe(scroller);
    observer.observe(content);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [rows, contentInsetEndAdjustment]);
  return (
    <NavigationHighlightStoreContext value={highlightStore}>
      <ChatTimelineRowCtx value={rowSharedStore}>
        <TranscriptEndInsetContext value={contentInsetEndAdjustment}>
          <div
            ref={scrollerRef}
            className={CHAT_TIMELINE_SCROLLER_CLASS}
            style={
              {
                "--transcript-end-inset": `${contentInsetEndAdjustment}px`,
              } as CSSProperties
            }
            {...TRANSCRIPT_LAYOUT_PASSIVE}
          >
            <div ref={contentRef} className={SEEDED_CONTENT_CLASS}>
              <div ref={headerRef}>
                {props.firstMessageHeader}
                {CHAT_TIMELINE_LIST_HEADER}
                {header}
              </div>
              <div className="relative">
                {rows.map((row) =>
                  row.kind === "hydrated" ? (
                    <div key={row.key} className={SEEDED_ITEM_CLASS}>
                      <ChatTimelineRow
                        rowKey={row.key}
                        aboveDock={
                          props.aboveDock === true && row === rows.at(-1)
                        }
                        message={row.model}
                        part={row.part}
                        activity={row.activity ?? null}
                      />
                    </div>
                  ) : null,
                )}
              </div>
              <div>
                <BotServiceLines />
                <TimelineFoot
                  classic={!courierSkin}
                  aboveDock={props.aboveDock === true}
                />
              </div>
              <div style={{ height: contentInsetEndAdjustment }} />
            </div>
          </div>
        </TranscriptEndInsetContext>
      </ChatTimelineRowCtx>
    </NavigationHighlightStoreContext>
  );
}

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
 * items of one part. Activity rows keep the smaller gap of a bot's conversation.
 */
function chatTimelineRowBottomPaddingClassName(
  part: TranscriptRowPart | null,
  closeToNext: boolean,
  activity: ActivityItem | null,
): string {
  if (part !== null && part.index < part.count - 1) {
    return "pb-0";
  }
  if (closeToNext || activity !== null)
    return "pb-2 [--chat-row-pad-bottom:0.5rem]";
  return "pb-6 [--chat-row-pad-bottom:1.5rem]";
}

// A discarded render can only offer candidates. Each reuse checks the
// current input and the state holds no reference to earlier generations.
const stableRows = new WeakMap<object, StableTranscriptListRowsState>();

// Only layout may advance this baseline. An abandoned render can prime
// row reuse, but its insertions must still anchor the next real commit.
const committedRows = new WeakMap<object, readonly TranscriptListRow[]>();

function useCommittedRowChange(
  mount: object,
  rows: readonly TranscriptListRow[],
  byKey: ReadonlyMap<string, number>,
): { readonly keySequenceChanged: boolean; readonly retainedTail: boolean } {
  const change = useMemo(() => {
    const previous = committedRows.get(mount);
    const last = rows.at(-1);
    const before = previous?.at(-1);
    const position = before && byKey.get(before.key);
    // A plain append leaves the old end at its original index.
    const pushedDown =
      position !== undefined &&
      previous !== undefined &&
      position >= previous.length &&
      rows[position].kind === "hydrated";
    return {
      keySequenceChanged: didTranscriptListKeySequenceChange(previous, rows),
      retainedTail:
        last?.kind === "hydrated" &&
        before?.kind === "hydrated" &&
        (last.key === before.key || pushedDown),
    };
  }, [byKey, mount, rows]);
  useLayoutEffect(() => {
    committedRows.set(mount, rows);
  }, [mount, rows]);
  return change;
}

/**
 * One transcript row. A live profile measured a divider drag
 * across two heavy transcripts at ~2x the idle frame budget (19.5-24% of
 * frames over 1.5x budget, 50-75ms long tasks); a count-only ResizeObserver
 * pass recorded substantial multi-row churn per pointermove (~22 entries in
 * a typical callback - not literally every mounted row on every event).
 * Layout containment lets `holdOffscreenRowWidths` preserve heights for
 * rows offscreen at drag start while visible rows reflow. Release the
 * held widths at drag end to reflow once at the final width.
 */
const ChatTimelineRow = memo(function ChatTimelineRow({
  rowKey,
  aboveDock,
  message,
  part,
  activity,
}: {
  rowKey: string;
  aboveDock: boolean;
  message: ChatMessageModel;
  part: TranscriptRowPart | null;
  activity: ActivityItem | null;
}) {
  const sharedStore = use(ChatTimelineRowCtx);
  if (sharedStore === null) {
    throw new Error("ChatTimelineRow must render inside ChatTimeline");
  }
  const share = useChatTimelineRowShare(sharedStore, message);
  const readingWidth = useReadingWidthStyle();
  const marks = useCourierThreadMarks();
  const detailedNew = use(DetailedUnreadRowContext);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const highlightStore = use(NavigationHighlightStoreContext);
  const highlightGeneration = useRowNavigationHighlightGeneration(
    highlightStore,
    message.id,
  );
  useReplayNavigationHighlight(highlightGeneration, rowRef);
  const { onRowMount } = share;
  const highlightRow = highlightGeneration > 0;

  const opensDay = marks?.dayBefore.has(rowKey);
  // LegendList's size callback is not a mount callback: a recycled row whose
  // cached height is unchanged does not report a size delta. Find needs this
  // commit-boundary signal to resume a pending reveal for every real row mount.
  // A jump needs the same signal when the row gains or loses a day heading.
  useLayoutEffect(() => {
    onRowMount?.(message.id, rowRef.current);
  }, [message.id, onRowMount, opensDay]);

  if (marks !== null) {
    // What the pointer shows the row's actions from: as wide as the list, as
    // tall as the row, and without what the list draws beside the row in the
    // same item, such as a sandbox tools update.
    return (
      <div ref={rowRef} data-courier-row-box="">
        <CourierTimelineRow
          rowKey={rowKey}
          message={message}
          part={part}
          activity={activity}
          marks={marks}
          highlightRow={highlightRow}
          share={share}
        />
      </div>
    );
  }

  const said = (
    <ChatMessage
      message={message}
      actions={share.actions}
      backgroundToolBlockIds={share.backgroundToolBlockIds}
      nextStepActions={share.nextStepActions}
      part={part}
    />
  );
  return (
    <div
      ref={rowRef}
      data-message-id={message.id}
      data-row-key={rowKey}
      data-steered-after={message.steeredAfterRowId}
      data-follow-stamp={renderedRowStamp(message)}
      data-navigation-highlighted={highlightRow ? "true" : undefined}
      className={cn(
        // The message box's column, as a bot's row has it
        // (`chat-transcript-column.ts`).
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "rounded-lg [contain:layout_paint_style]",
        chatTimelineRowBottomPaddingClassName(
          part,
          aboveDock || message.closeToNext === true,
          activity,
        ),
        readingWidth.className,
        highlightRow && CHAT_NAVIGATION_HIGHLIGHT_CLASSNAME,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {detailedNew === rowKey ? (
        <CourierNewDivider hidden={activity?.content.kind === "head"} />
      ) : null}
      {activity === null ? (
        said
      ) : (
        <OutsideActivityRow item={activity} message={message}>
          {said}
        </OutsideActivityRow>
      )}
    </div>
  );
});

/**
 * The gaps around a row of a bot's conversation. Under every row is the
 * `gap-2` a turn has between items when it is drawn whole, a split turn's
 * inner boundary included. The row's paint clip reaches far enough to draw
 * the bubble's actions outside that gap (`index.css`). A new run stands apart by
 * more, above the row that follows a run's end, so a run that grows leaves
 * every row already drawn as it was. A phone's runs stand closer.
 */
function courierRowPaddingClassName(
  afterRunEnd: boolean,
  phone: boolean,
  activity: ActivityItem | null,
): string {
  const above = phone
    ? "pt-1.75 [--chat-row-pad-top:0.4375rem]"
    : "pt-2.5 [--chat-row-pad-top:0.625rem]";
  return cn(
    afterRunEnd &&
      (activity === null || activity.content.kind === "head") &&
      above,
    "pb-2 [--chat-row-pad-bottom:0.5rem]",
  );
}

function ChatTimelineWithoutRows(props: {
  readonly header: ReactNode;
  readonly listHeader: ReactNode;
}) {
  if (props.header === null) {
    return <ChatEmptyState />;
  }
  return (
    <div className="flex h-full flex-col overflow-y-auto overscroll-y-contain">
      {props.listHeader}
    </div>
  );
}

function NewActivityDivider({ lineId }: { readonly lineId: string }) {
  const setOpen = useSetActivityGroupOpen();
  return <NewDivider reveal={() => setOpen(lineId, true)} />;
}

/** Above the first message the person had not seen when the chat came on screen. */
function CourierNewDivider({ hidden }: { readonly hidden: boolean }) {
  const reveal = use(RevealUnreadReplyContext);
  return <NewDivider reveal={hidden ? reveal : null} />;
}

function NewDivider({ reveal }: { readonly reveal: (() => void) | null }) {
  const Divider = reveal ? "button" : "div";
  return (
    <Divider
      type={Divider === "button" ? "button" : undefined}
      onClick={reveal ?? undefined}
      data-unread-divider
      data-legend-list-anchor-skip=""
      className="flex items-center gap-2.5 pb-3 text-ui-xs font-semibold text-info-foreground before:h-px before:flex-1 before:bg-info-foreground/45 after:h-px after:flex-1 after:bg-info-foreground/45"
    >
      New
    </Divider>
  );
}

/**
 * The time under a run that ends on a card, which has no line of its own;
 * none while the Layout setting hides message times.
 */
const COURIER_CARD_RUN_TIME_CLASSNAME =
  "self-start px-1 pt-2 text-ui-xs text-muted-foreground tabular-nums";

/**
 * One row of a bot's conversation, with its day separator and the time
 * under a run of cards it ends.
 *
 * The column is the message box's: the reading width caps the row's content
 * box, inside the same 1rem gutter the box keeps from the pane's edges, so
 * bubbles and box share both edges at any width.
 */
function CourierTimelineRow({
  rowKey,
  message,
  part,
  activity,
  marks,
  highlightRow,
  share,
}: {
  rowKey: string;
  message: ChatMessageModel;
  part: TranscriptRowPart | null;
  activity: ActivityItem | null;
  marks: CourierThreadMarks;
  highlightRow: boolean;
  share: ChatTimelineRowShare;
}) {
  const readingWidth = useReadingWidthStyle();
  // A phone's runs stand closer.
  const phone = useIsMobileViewport();
  const newLine = use(NewActivityLineContext);
  const day = marks.dayBefore.get(rowKey);
  // Follows the Timestamps setting, as every bubble's own time does.
  const timesShown = useTimestampsShown();
  const cardRunTime = timesShown
    ? (marks.cardRunTime.get(rowKey) ?? null)
    : null;
  const rowRef = useRef<HTMLDivElement | null>(null);
  return (
    <div
      ref={rowRef}
      data-message-id={message.id}
      data-row-key={rowKey}
      data-follow-stamp={renderedRowStamp(message)}
      data-navigation-highlighted={highlightRow ? "true" : undefined}
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex flex-col rounded-lg [contain:layout_paint_style]",
        courierRowPaddingClassName(
          marks.afterRunEnd.has(rowKey),
          phone,
          activity,
        ),
        // A skills line that has nothing to tell yet leaves no gap for it.
        "empty:p-0",
        readingWidth.className,
        highlightRow && COURIER_NAVIGATION_HIGHLIGHT_CLASSNAME,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {day === undefined ? null : (
        <span
          data-legend-list-anchor-skip=""
          data-courier-day-heading=""
          className="self-center pt-2 pb-4.5 text-ui-xs text-muted-foreground"
        >
          {day}
        </span>
      )}
      {activity !== null && marks.unreadFrom === rowKey ? (
        <CourierNewDivider hidden={activity.content.kind === "head"} />
      ) : null}
      {activity?.content.kind === "head" && newLine === rowKey ? (
        <NewActivityDivider lineId={activity.line.id} />
      ) : null}
      <CourierRowContent
        rowKey={rowKey}
        message={message}
        part={part}
        marks={marks}
        share={share}
        activity={activity}
      />
      {cardRunTime === null ? null : (
        <CourierCardRunTime
          time={cardRunTime}
          className={COURIER_CARD_RUN_TIME_CLASSNAME}
        />
      )}
    </div>
  );
}

/** What a row of a bot's conversation says: its lines, then its bubbles. */
function CourierRowContent(props: {
  readonly rowKey: string;
  readonly message: ChatMessageModel;
  readonly part: TranscriptRowPart | null;
  readonly marks: CourierThreadMarks;
  readonly share: ChatTimelineRowShare;
  readonly activity: ActivityItem | null;
}): ReactNode {
  const { rowKey, message, part, marks, share, activity } = props;
  // The lines a turn opens with, above its first part's divider and face:
  // they belong to no bubble. A turn of nothing but lines is only them.
  const leading =
    message.role === "assistant" && (part === null || part.index === 0)
      ? message.segments.slice(0, leadingLineCount(message.segments))
      : [];
  // Messages bots or threads sent this chat: a line naming them, with no
  // face, bubble or actions.
  const received = message.role === "user" ? courierExchangeOf(message) : null;
  const linesOnly = received !== null || isLinesOnly(message.segments);
  const said = (
    <ChatMessage
      message={message}
      actions={share.actions}
      backgroundToolBlockIds={share.backgroundToolBlockIds}
      nextStepActions={share.nextStepActions}
      part={part}
    />
  );
  const authored = (
    <CourierRowAuthor rowKey={rowKey} message={message} marks={marks}>
      {said}
    </CourierRowAuthor>
  );
  if (activity !== null) {
    return (
      <OutsideActivityRow item={activity} message={message}>
        {marks.otherPersonRows.has(rowKey) ? authored : said}
      </OutsideActivityRow>
    );
  }
  return (
    <>
      {leading.map((segment) => (
        <CourierLine key={segmentKey(segment)} item={segment} />
      ))}
      {received === null ? null : (
        <CourierBotExchangeLine
          exchange={received}
          findUnitId={courierLineFindUnitId(message.id)}
        />
      )}
      {marks.unreadFrom === rowKey ? (
        <CourierNewDivider hidden={false} />
      ) : null}
      {linesOnly ? null : authored}
    </>
  );
}
