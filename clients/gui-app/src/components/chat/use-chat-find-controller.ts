import { announceChatTimelineReveal } from "@/components/chat/chat-timeline-follow-latch";
import {
  buildChatFindRows,
  buildSubagentChatFindRows,
  createChatFindAdapter,
  queryMountedChatFindUnit,
  queryMountedChatMessageRoot,
  queryMountedChatMessageRoots,
  subagentChatFindRowId,
  threadOpeningFindRow,
  type ChatFindAdapter,
  type ChatFindLandingOutcome,
  type ChatFindReconcileTarget,
  type ChatFindRevealTarget,
  type ChatFindUnitReading,
} from "@/components/chat/chat-find";
import { subagentCardPath } from "@/components/chat/segments/subagent-display";
import {
  CHAT_FIND_INDEX_ABSENT,
  ChatFindIndexDemandSource,
  FULLY_LOADED_TRANSCRIPT,
  type ChatFindIndexAnswer,
  type ChatFindIndexRead,
  type ChatFindTranscriptPlacement,
} from "@/components/chat/chat-find-index";
import type { DrawnReplyQuoteReader } from "@/components/chat/drawn-reply-quote";
import {
  serializeChatCollapsibleKey,
  type ChatCollapsibleKey,
} from "@/components/chat/chat-collapsible-key";
import {
  chatTimelineLocationForMessage,
  selectActiveUserMessageId,
  type ChatTimelineNavigationLocation,
} from "@/components/chat/chat-messages-scroll-helpers";
import { useScopedChatSession } from "@/components/chat/use-open-chat-requests";
import { useReferenceChipLabels } from "@/components/chat/use-reference-chip-labels";
import { useTranscriptQueuePauseReasonSupport } from "@/components/chat/use-transcript-queue-pause-reason-support";
import { THREAD_OPENING_FIND_ID } from "@/components/courier/courier-find-units";
import { outsideBotName, useOutsideBot } from "@/components/chat/outside-bot";
import type { FoldedOutsideRows } from "@/components/courier/courier-outside-folds";
import { useProposalFindText } from "@/components/chat/segments/use-proposal-find-text";
import { useCourierNames } from "@/components/courier/use-courier-names";
import { useThreadOpening } from "@/components/courier/use-thread-opening";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import { shownPath } from "@traycer/protocol/host/agent/gui/path-display";
import { useRegionShown } from "@/lib/layout-overrides";
import { DrawnMarkdownTexts } from "@/markdown/drawn-markdown-text";
import { isThinkingShown } from "@/stores/layout/layout-store";
import {
  useChatFindActiveTargetClearEpoch,
  useReconcileChatFindActiveTarget,
  useSetChatFindActiveTarget,
  useSetChatFindForcedOpen,
} from "@/stores/chats/chat-find-force-store-context";
import { arrayShallowEq } from "@/stores/epics/open-epic/projection-helpers";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

const FIND_REVEAL_ANCHOR_RETRY_LIMIT = 3;

interface FindOpenedTargetState {
  readonly messageId: string;
  readonly unitId: string;
  readonly chainKeyIds: ReadonlyArray<string>;
}

interface ChatFindControllerArgs {
  readonly instanceId: string;
  /**
   * The messages the list DRAWS (a bot conversation draws a projection of the
   * transcript); drives the notify-rows-changed lifecycle.
   */
  readonly messages: ReadonlyArray<ChatMessageModel>;
  /** The latest drawn messages, read lazily by the adapter's getRows supplier. */
  readonly messagesRef: RefObject<ReadonlyArray<ChatMessageModel>>;
  /**
   * The whole transcript, which an open card's conversation is drawn from in
   * every view: a bot conversation draws no card in its list.
   */
  readonly transcriptRef: RefObject<ReadonlyArray<ChatMessageModel>>;
  /**
   * Live background-tool promotion set. Drives the notify-rows-changed
   * lifecycle alongside `messages`: promotion changes which runs group
   * together, so it changes unit ids and owning chains even when no message
   * did, and a projection that missed it would be stale in exactly the way
   * that produces unpaintable matches.
   */
  readonly backgroundToolBlockIds: ReadonlySet<string>;
  /** Latest promotion set, read lazily by the adapter's getRows supplier. */
  readonly backgroundToolBlockIdsRef: RefObject<ReadonlySet<string>>;
  /**
   * Whether the transcript draws a long turn as several list rows - the SAME
   * decision `transcriptListRows` was given. Find's units carry the row key
   * they must scroll to, so a projection that split differently from the list
   * would name rows the list never built.
   */
  readonly splitLongTurns: boolean;
  /** How this transcript draws a reply's quote (`useDrawnReplyQuoteReader`). */
  readonly drawnReplyQuote: DrawnReplyQuoteReader | null;
  /** See `ChatFindRendering.isBotConversationRow`. */
  readonly isBotConversationRow: (message: ChatMessageModel) => boolean;
  /**
   * Caveat describing the rows `messagesRef` does NOT contain, read lazily
   * beside it.
   *
   * A ref-free supplier rather than a value, for the same reason the rows are:
   * a closed find bar must not re-register its adapter every time the window
   * hydrates.
   */
  readonly getFindCoverageMessage: () => string | null;
  /**
   * Where records and rows sit in the transcript (`ChatFindTranscriptPlacement`),
   * read with the rows.
   */
  readonly getFindPlacement: () => ChatFindTranscriptPlacement;
  /** Hydrate and land an older message by a row or message id (the tile's jump). */
  readonly requestIndexJump: (target: string) => void;
  /**
   * Hydrate a candidate older message's row without moving the viewport, so
   * the client scan can confirm it before it is counted; `null` ends the read.
   */
  readonly requestIndexRead: (read: ChatFindIndexRead | null) => void;
  readonly rowIndexByKeyRef: RefObject<ReadonlyMap<string, number>>;
  /**
   * The chat's first row, in the list's slice or not, or `null` with none: a
   * match in the thread's opening, above the rows, is reached by it.
   */
  readonly getFirstRowKey: () => string | null;
  /**
   * The first loaded message the reader sees any of, or one that is not loaded
   * below everything that is; `null` at the chat's start, where a thread's
   * opening stands above its rows.
   */
  readonly getTopVisibleMessageId: () => string | null;
  /** Whether the chat is on screen. */
  readonly visible: boolean;
  /**
   * Brings a chat row the list does not hold into it (the list holds a slice
   * of the chat) and calls `then` once it does.
   *
   * - `"revealing"`: slice re-seated; `then` runs after commit, or `onCancel`
   *   runs if a reader gesture or newer re-seat supersedes it first.
   * - `"blocked"`: a pinned row in this list prevents moving the slice.
   * - `"unchanged"`: nothing to re-seat for (already in slice, uncapped list,
   *   or chat has no such row yet).
   */
  readonly revealRowInSlice: (
    rowKey: string,
    then: () => void,
    onCancel: () => void,
  ) => "revealing" | "blocked" | "unchanged";
  readonly pieces?: FoldedOutsideRows["pieces"];
  /** True while the row is being added to the list by opening its container. */
  readonly openFoldOverRow: (messageId: string, rowKey: string) => boolean;
  readonly getScroller: () => HTMLElement | null;
  /** Calls afterSettle only once row navigation can no longer correct the scroll. */
  readonly scrollToLocation: (
    location: ChatTimelineNavigationLocation,
    afterSettle: () => void,
    onCancelled: () => void,
  ) => void;
  /** Manual-navigation cancel (find performs it first). */
  readonly cancelManualNavigation: () => void;
  /**
   * `ChatMessages`' reader-navigation generation: a reader gesture or a
   * navigation bumps it - find's own scroll too, through
   * `cancelManualNavigation`.
   */
  readonly getNavigationGeneration: () => number;
  readonly setScrolledActiveUserMessageIdIfChanged: (
    next: string | null,
  ) => void;
  /**
   * The card an open-as-chat view shows, or `null` while the transcript does.
   * While a card is open find searches ONLY its conversation, resolves anchors
   * under `getSubagentViewRoot()`, and never scrolls the covered timeline; a
   * change re-runs the open query over the new scope.
   */
  readonly openSubagentId: string | null;
  readonly getSubagentViewRoot: () => HTMLElement | null;
}

interface ChatFindController {
  /** Repaint the mounted highlight after a measured-item layout change. */
  readonly scheduleMountedHighlightSync: () => void;
  /** Find-side follow-up to the timeline's rendered-data change. */
  readonly onRenderedDataChange: () => void;
  /** What the index should be asked; feeds `ChatFindIndexSource`. */
  readonly indexDemand: ChatFindIndexDemandSource;
  /** The index's answer about older rows, for the adapter. */
  readonly setIndexAnswer: (answer: ChatFindIndexAnswer) => void;
  /** A transcript scroll request settled on `rowMessageId`. */
  readonly onTranscriptLandingSettled: (
    rowMessageId: string,
    outcome: ChatFindLandingOutcome,
  ) => void;
  /** A candidate's read could not be placed; see `notifyIndexReadFailed`. */
  readonly onIndexReadFailed: (messageId: string) => void;
  /** Focused draws no row of a candidate; see `notifyIndexReadHidden`. */
  readonly onIndexReadHidden: (messageId: string) => void;
}

/**
 * Owns chat find registration, active-match reveal/reconcile orchestration, and
 * the mounted-highlight resync loop. Lifted out of `chat-messages.tsx` so the
 * renderer returns to message-list orchestration and the find machinery has a
 * single home. The adapter pulls rows lazily via a `getRows()` supplier, so a
 * closed find bar pays no transcript-projection cost on streaming updates.
 */
export function useChatFindController(
  args: ChatFindControllerArgs,
): ChatFindController {
  const {
    instanceId,
    messages,
    messagesRef,
    transcriptRef,
    backgroundToolBlockIds,
    backgroundToolBlockIdsRef,
    splitLongTurns,
    drawnReplyQuote,
    isBotConversationRow,
    getFindCoverageMessage,
    getFindPlacement,
    requestIndexJump,
    requestIndexRead,
    rowIndexByKeyRef,
    getFirstRowKey,
    getTopVisibleMessageId,
    visible,
    revealRowInSlice,
    openFoldOverRow,
    getScroller,
    scrollToLocation,
    cancelManualNavigation,
    getNavigationGeneration,
    setScrolledActiveUserMessageIdIfChanged,
    openSubagentId,
    getSubagentViewRoot,
  } = args;

  // Read lazily by the adapter's suppliers, like `messagesRef`, so opening a
  // card does not re-register the adapter; the scope effect below keeps it.
  const openSubagentIdRef = useRef(openSubagentId);

  // One per transcript, outliving every adapter registration: the index query
  // subscribes to it before any adapter exists.
  const [indexDemand] = useState(() => new ChatFindIndexDemandSource());
  // How much of the navigation generation find's own scrolls account for: the
  // rest is the reader moving, which a read in flight has to yield to.
  const findNavigationBumpsRef = useRef(0);
  // The last answer, so an adapter created later (a re-registration) starts
  // from it rather than waiting for the index to answer again.
  const indexAnswerRef = useRef<ChatFindIndexAnswer>(CHAT_FIND_INDEX_ABSENT);
  const setFindForcedOpen = useSetChatFindForcedOpen();
  const setFindActiveTarget = useSetChatFindActiveTarget();
  const reconcileFindActiveTarget = useReconcileChatFindActiveTarget();
  const activeTargetClearEpoch = useChatFindActiveTargetClearEpoch();
  const tileFindContext = use(TileFindContext);
  // The renderer's answer for which notices it hides.
  const queuePauseReasonSupport = useTranscriptQueuePauseReasonSupport();
  const readChipLabels = useReferenceChipLabels();
  const readCourierNames = useCourierNames();
  const botName = outsideBotName(useOutsideBot());
  const chatFindAdapterRef = useRef<ChatFindAdapter | null>(null);
  const proposalText = useProposalFindText(
    useCallback(() => {
      chatFindAdapterRef.current?.notifyRowsChanged();
    }, []),
  );
  const threadOpening = useThreadOpening();
  const session = useScopedChatSession();
  // Read when the adapter asks. Any of them taken in directly would register a
  // new adapter as it changes, and drop the search the old one is holding.
  const latest = {
    pieces: args.pieces,
    botName,
    drawnReplyQuote,
    getFindPlacement,
    getFirstRowKey,
    getNavigationGeneration,
    getSubagentViewRoot,
    getTopVisibleMessageId,
    isBotConversationRow,
    openFoldOverRow,
    queuePauseReasonSupport,
    readChipLabels,
    readCourierNames,
    proposalText,
    requestIndexJump,
    requestIndexRead,
    session,
    threadOpening,
    visible,
  };
  const latestRef = useRef(latest);
  useLayoutEffect(() => {
    latestRef.current = latest;
  });

  const activeFindRevealRef = useRef<ChatFindRevealTarget | null>(null);
  const findRevealGenerationRef = useRef(0);
  const findRevealFrameRef = useRef<number | null>(null);
  const findRevealAnchorMissCountRef = useRef(0);
  const findRevealSkipUnitScrollRef = useRef(false);
  const findRowNavigationPendingRef = useRef(false);
  const findOpenedChainRef = useRef<ReadonlyArray<ChatCollapsibleKey>>([]);
  const findOpenedTargetRef = useRef<FindOpenedTargetState | null>(null);
  // Opening/reconciling a unit does not prove navigation ever reached it.
  const findRevealedUnitRef = useRef<{
    readonly messageId: string;
    readonly unitId: string;
  } | null>(null);
  const mountedHighlightSyncFrameRef = useRef<number | null>(null);

  const scrollToMessageForFindRef = useRef<
    (messageId: string, rowKey: string, afterSettle: () => void) => void
  >(() => undefined);
  const getMountedFindUnitRootRef = useRef<
    (messageId: string, unitId: string) => HTMLElement | null
  >(() => null);
  const getMountedMessageRootRef = useRef<
    (messageId: string) => HTMLElement | null
  >(() => null);
  const scheduleFindRevealStepRef = useRef<
    (generation: number, skipUnitScroll: boolean) => void
  >(() => undefined);

  const cancelFindRevealFrame = useCallback((): void => {
    if (findRevealFrameRef.current !== null) {
      window.cancelAnimationFrame(findRevealFrameRef.current);
      findRevealFrameRef.current = null;
    }
  }, []);

  const cancelMountedHighlightSyncFrame = useCallback((): void => {
    if (mountedHighlightSyncFrameRef.current !== null) {
      window.cancelAnimationFrame(mountedHighlightSyncFrameRef.current);
      mountedHighlightSyncFrameRef.current = null;
    }
  }, []);

  const scheduleMountedHighlightSync = useCallback((): void => {
    cancelMountedHighlightSyncFrame();
    mountedHighlightSyncFrameRef.current = window.requestAnimationFrame(() => {
      mountedHighlightSyncFrameRef.current = null;
      if (activeFindRevealRef.current !== null) {
        scheduleFindRevealStepRef.current(
          findRevealGenerationRef.current,
          findRevealSkipUnitScrollRef.current,
        );
        return;
      }
      chatFindAdapterRef.current?.syncMountedHighlight();
    });
  }, [cancelMountedHighlightSyncFrame]);

  useLayoutEffect(
    () => () => {
      cancelFindRevealFrame();
      cancelMountedHighlightSyncFrame();
    },
    [cancelFindRevealFrame, cancelMountedHighlightSyncFrame],
  );

  const scrollToMessageForFind = useCallback(
    (messageId: string, rowKey: string, afterSettle: () => void): void => {
      // The open conversation's one row is always mounted, and the timeline
      // under it is not what the reader is looking at: leave it where it is.
      if (openSubagentIdRef.current !== null) {
        afterSettle();
        return;
      }
      setScrolledActiveUserMessageIdIfChanged(
        selectActiveUserMessageId(messagesRef.current, messageId, false),
      );
      // By ROW KEY, not by message id: a long turn is drawn as several list
      // items and the match's unit lives in exactly one of them. For every
      // other row - and for part 0 - the two are the same string.
      const locate = (): ChatTimelineNavigationLocation | null =>
        chatTimelineLocationForMessage(rowKey, rowIndexByKeyRef.current, false);
      const generation = findRevealGenerationRef.current;
      const onLandingCancelled = (): void => {
        if (findRevealGenerationRef.current !== generation) return;
        // The reader owns the viewport now. Retire the scrolling reveal, but
        // retain the active match so future mounts can paint it passively.
        findRevealGenerationRef.current += 1;
        findRowNavigationPendingRef.current = false;
        activeFindRevealRef.current = null;
        // A cancelled landing is not an already-revealed unit. The next Find
        // hop must supersede any navigation that took the viewport from it.
        findRevealedUnitRef.current = null;
        cancelFindRevealFrame();
        chatFindAdapterRef.current?.syncMountedHighlight();
      };
      const land = (location: ChatTimelineNavigationLocation): void => {
        scrollToLocation(location, afterSettle, onLandingCancelled);
      };
      const location = locate();
      if (location !== null) {
        land(location);
        return;
      }
      // A row of the chat outside the list's slice: land once the slice
      // around it is in place.
      const revealOutcome = revealRowInSlice(
        rowKey,
        () => {
          if (findRevealGenerationRef.current !== generation) return;
          const revealed = locate();
          if (revealed === null) afterSettle();
          else land(revealed);
        },
        onLandingCancelled,
      );
      if (revealOutcome === "blocked") {
        // A pinned row holds the current slice. Retire the scrolling reveal so
        // a later data change after the pin closes cannot jump over wherever
        // the reader moved, while retaining the active match for passive
        // highlight on future mount.
        onLandingCancelled();
        return;
      }
      if (revealOutcome === "unchanged") afterSettle();
    },
    [
      cancelFindRevealFrame,
      rowIndexByKeyRef,
      messagesRef,
      revealRowInSlice,
      scrollToLocation,
      setScrolledActiveUserMessageIdIfChanged,
    ],
  );

  const getMountedMessageRoot = useCallback(
    (messageId: string): HTMLElement | null => {
      const openId = openSubagentIdRef.current;
      if (openId !== null) {
        return messageId === subagentChatFindRowId(openId)
          ? latestRef.current.getSubagentViewRoot()
          : null;
      }
      const scroller = getScroller();
      if (scroller === null) return null;
      return messageId === THREAD_OPENING_FIND_ID
        ? queryMountedChatFindUnit(scroller, THREAD_OPENING_FIND_ID)
        : queryMountedChatMessageRoot(scroller, messageId);
    },
    [getScroller],
  );

  const getMountedFindUnitRoot = useCallback(
    (messageId: string, unitId: string): HTMLElement | null => {
      // An open subagent conversation is one root by construction, and it is
      // not in the transcript scroller at all.
      const scroller =
        openSubagentIdRef.current === null ? getScroller() : null;
      if (scroller === null) {
        const messageRoot = getMountedMessageRoot(messageId);
        return messageRoot === null
          ? null
          : queryMountedChatFindUnit(messageRoot, unitId);
      }
      // It stands above the rows, in none of them.
      if (unitId === THREAD_OPENING_FIND_ID) {
        return getMountedMessageRoot(THREAD_OPENING_FIND_ID);
      }
      // Across every mounted part of the turn: a long turn is drawn as several
      // list items and the unit may be in a later one than the first mounted.
      return queryMountedChatMessageRoots(
        scroller,
        messageId,
      ).reduce<HTMLElement | null>(
        (found, root) => found ?? queryMountedChatFindUnit(root, unitId),
        null,
      );
    },
    [getMountedMessageRoot, getScroller],
  );

  useLayoutEffect(() => {
    scrollToMessageForFindRef.current = scrollToMessageForFind;
  }, [scrollToMessageForFind]);

  useLayoutEffect(() => {
    getMountedMessageRootRef.current = getMountedMessageRoot;
  }, [getMountedMessageRoot]);

  useLayoutEffect(() => {
    getMountedFindUnitRootRef.current = getMountedFindUnitRoot;
  }, [getMountedFindUnitRoot]);

  const applyFindOpenedChain = useCallback(
    (nextChain: ReadonlyArray<ChatCollapsibleKey>): void => {
      const nextKeyIds = new Set(nextChain.map(serializeChatCollapsibleKey));
      findOpenedChainRef.current.forEach((key) => {
        if (!nextKeyIds.has(serializeChatCollapsibleKey(key))) {
          setFindForcedOpen(key, false);
        }
      });
      nextChain.forEach((key) => {
        setFindForcedOpen(key, true);
      });
      findOpenedChainRef.current = nextChain.slice();
    },
    [setFindForcedOpen],
  );

  const applyFindOpenedTarget = useCallback(
    (target: ChatFindReconcileTarget, forceApply: boolean): boolean => {
      const chainKeyIds = target.owningChain.map(serializeChatCollapsibleKey);
      const previousTarget = findOpenedTargetRef.current;
      const targetChanged =
        previousTarget === null ||
        previousTarget.messageId !== target.messageId ||
        previousTarget.unitId !== target.unitId ||
        !arrayShallowEq(previousTarget.chainKeyIds, chainKeyIds);
      if (!forceApply && !targetChanged) return false;
      // LegendList's own `maintainVisibleContentPosition` is the sole passive
      // stability mechanism (behavior contract) - the chain-open flows
      // directly into it, with no bespoke scroll-preservation wrapper.
      applyFindOpenedChain(target.owningChain);
      const interviewKey = target.owningChain.find(
        (key) => key.kind === "interview",
      );
      const findTarget =
        interviewKey === undefined
          ? null
          : { key: interviewKey, unitId: target.unitId };
      if (forceApply) {
        setFindActiveTarget(findTarget);
      } else {
        reconcileFindActiveTarget(findTarget);
      }
      findOpenedTargetRef.current = {
        messageId: target.messageId,
        unitId: target.unitId,
        chainKeyIds,
      };
      return true;
    },
    [applyFindOpenedChain, reconcileFindActiveTarget, setFindActiveTarget],
  );

  const releaseFindOpenedChain = useCallback(
    (clearActiveTarget: boolean): void => {
      findOpenedChainRef.current.forEach((key) => {
        setFindForcedOpen(key, false);
      });
      findOpenedChainRef.current = [];
      findOpenedTargetRef.current = null;
      if (clearActiveTarget) setFindActiveTarget(null);
    },
    [setFindActiveTarget, setFindForcedOpen],
  );

  // Leaves `findRevealedUnitRef`: every key typed is a new search, and the one
  // whose match stays in the unit must not move the page.
  const clearFindReveal = useCallback((): void => {
    findRevealGenerationRef.current += 1;
    activeFindRevealRef.current = null;
    findRowNavigationPendingRef.current = false;
    findRevealAnchorMissCountRef.current = 0;
    cancelFindRevealFrame();
    releaseFindOpenedChain(true);
  }, [cancelFindRevealFrame, releaseFindOpenedChain]);

  useLayoutEffect(() => {
    if (activeTargetClearEpoch === 0) return;
    findRevealGenerationRef.current += 1;
    activeFindRevealRef.current = null;
    findRevealedUnitRef.current = null;
    findRowNavigationPendingRef.current = false;
    findRevealAnchorMissCountRef.current = 0;
    cancelFindRevealFrame();
    releaseFindOpenedChain(false);
    chatFindAdapterRef.current?.dismissActiveMatch();
  }, [activeTargetClearEpoch, cancelFindRevealFrame, releaseFindOpenedChain]);

  const scheduleFindRevealStep = useCallback(
    (generation: number, skipUnitScroll: boolean): void => {
      // Row mounts and measurements also request reveal steps. They must not
      // bypass the row landing or cancel the frame that starts it.
      if (findRowNavigationPendingRef.current) return;
      cancelFindRevealFrame();
      findRevealFrameRef.current = window.requestAnimationFrame(() => {
        findRevealFrameRef.current = null;
        if (findRevealGenerationRef.current !== generation) return;
        const target = activeFindRevealRef.current;
        if (target === null) return;
        const unitRoot = getMountedFindUnitRootRef.current(
          target.messageId,
          target.unitId,
        );
        if (unitRoot === null) {
          // Opening old history can expose another closed line. The rescan
          // supplies its split row key before this step runs on the new list.
          if (
            latestRef.current.openFoldOverRow(target.messageId, target.rowKey)
          )
            return;
          findRowNavigationPendingRef.current = true;
          scrollToMessageForFindRef.current(
            target.messageId,
            target.rowKey,
            () => {
              if (findRevealGenerationRef.current !== generation) return;
              findRowNavigationPendingRef.current = false;
              const messageRoot = getMountedMessageRootRef.current(
                target.messageId,
              );
              if (messageRoot === null) return;
              if (
                findRevealAnchorMissCountRef.current <
                FIND_REVEAL_ANCHOR_RETRY_LIMIT
              ) {
                findRevealAnchorMissCountRef.current += 1;
                scheduleFindRevealStepRef.current(generation, skipUnitScroll);
                return;
              }
              target.paintFallback();
              if (activeFindRevealRef.current?.matchKey === target.matchKey) {
                activeFindRevealRef.current = null;
                findRevealedUnitRef.current = {
                  messageId: target.messageId,
                  unitId: target.unitId,
                };
              }
            },
          );
          return;
        }
        findRevealAnchorMissCountRef.current = 0;
        // An in-place hop stays in the same already-open unit, so re-centering
        // the row would churn the layout (flicker) for no reason. Skip the
        // unit re-center and let the active-match paint scroll only the inner
        // scroll container to the next occurrence.
        if (!skipUnitScroll) {
          announceChatTimelineReveal(unitRoot);
          unitRoot.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: "auto",
          });
        }
        findRevealFrameRef.current = window.requestAnimationFrame(() => {
          findRevealFrameRef.current = null;
          if (findRevealGenerationRef.current !== generation) return;
          if (activeFindRevealRef.current?.matchKey !== target.matchKey) return;
          target.paint();
          if (activeFindRevealRef.current.matchKey === target.matchKey) {
            activeFindRevealRef.current = null;
            findRevealedUnitRef.current = {
              messageId: target.messageId,
              unitId: target.unitId,
            };
          }
        });
      });
    },
    [cancelFindRevealFrame],
  );

  useLayoutEffect(() => {
    scheduleFindRevealStepRef.current = scheduleFindRevealStep;
  }, [scheduleFindRevealStep]);

  const requestFindReveal = useCallback(
    (target: ChatFindRevealTarget): void => {
      if (openSubagentIdRef.current === null) {
        const generationBefore = latestRef.current.getNavigationGeneration();
        cancelManualNavigation();
        // Find's own scroll is not the reader moving.
        findNavigationBumpsRef.current +=
          latestRef.current.getNavigationGeneration() - generationBefore;
      }
      // Consecutive matches inside the same already-revealed unit are an
      // in-place hop: the row is mounted and positioned, so scrolling the row
      // and re-centering the unit would visibly flicker. Detect it against the
      // last completed reveal, never the passively reconciled open chain.
      const previousTarget = findRevealedUnitRef.current;
      const sameUnit =
        previousTarget !== null &&
        previousTarget.messageId === target.messageId &&
        previousTarget.unitId === target.unitId;
      const generation = findRevealGenerationRef.current + 1;
      findRevealGenerationRef.current = generation;
      activeFindRevealRef.current = target;
      findRevealedUnitRef.current = null;
      findRevealAnchorMissCountRef.current = 0;
      findRevealSkipUnitScrollRef.current = sameUnit;
      findRowNavigationPendingRef.current = !sameUnit;
      // LegendList remeasures a row's height via its own per-row
      // ResizeObserver, so the chain-open below picks up the target row's OWN
      // layout change without an explicit nudge. Content ABOVE the viewport
      // changing size (a deeply nested chain-open) is corrected by LegendList's
      // own `maintainVisibleContentPosition`, unconditionally enabled - no
      // bespoke scroll-preservation wrapper needed here.
      applyFindOpenedTarget(target, true);
      cancelFindRevealFrame();
      if (latestRef.current.openFoldOverRow(target.messageId, target.rowKey)) {
        // Resume on the list commit, once the row can be located.
        findRowNavigationPendingRef.current = false;
        findRevealSkipUnitScrollRef.current = false;
        return;
      }
      findRevealFrameRef.current = window.requestAnimationFrame(() => {
        findRevealFrameRef.current = null;
        if (findRevealGenerationRef.current !== generation) return;
        const current = activeFindRevealRef.current;
        if (current === null) return;
        if (!sameUnit) {
          scrollToMessageForFind(current.messageId, current.rowKey, () => {
            if (findRevealGenerationRef.current !== generation) return;
            findRowNavigationPendingRef.current = false;
            scheduleFindRevealStep(generation, false);
          });
          return;
        }
        scheduleFindRevealStep(generation, true);
      });
    },
    [
      applyFindOpenedTarget,
      cancelFindRevealFrame,
      cancelManualNavigation,
      scheduleFindRevealStep,
      scrollToMessageForFind,
    ],
  );

  const requestFindReconcile = useCallback(
    (target: ChatFindReconcileTarget): void => {
      const active = activeFindRevealRef.current;
      if (
        active?.matchKey === target.matchKey &&
        active.rowKey !== target.rowKey
      )
        activeFindRevealRef.current = { ...active, rowKey: target.rowKey };
      applyFindOpenedTarget(target, false);
    },
    [applyFindOpenedTarget],
  );

  // Thinking's Shown regroups runs as surely as promotion does.
  const thinkingShown = useRegionShown("thinking");
  useLayoutEffect(() => {
    chatFindAdapterRef.current?.notifyRowsChanged();
  }, [
    args.pieces,
    botName,
    backgroundToolBlockIds,
    drawnReplyQuote,
    isBotConversationRow,
    messages,
    queuePauseReasonSupport,
    thinkingShown,
    threadOpening,
  ]);

  useLayoutEffect(() => {
    if (openSubagentIdRef.current === openSubagentId) return;
    openSubagentIdRef.current = openSubagentId;
    // A new scope is a new search space: an open query re-runs over it from
    // its first match, exactly as typing it afresh would - a passive rescan
    // would try to keep a match that no longer exists in this scope.
    const adapter = chatFindAdapterRef.current;
    if (adapter === null) return;
    const { requestId, query, matchCase } = adapter.getSnapshot();
    if (query.length === 0) return;
    void adapter.search({ requestId, query, matchCase });
  }, [openSubagentId]);

  useLayoutEffect(() => {
    if (tileFindContext === null) return undefined;

    let markdownTexts = new DrawnMarkdownTexts();
    const adapter = createChatFindAdapter({
      tileInstanceId: instanceId,
      getRows: (query) => {
        const roots = mentionRootsFromWorktreeBinding(
          latestRef.current.session.getState().worktreeBinding,
        );
        const reading: ChatFindUnitReading = {
          tileInstanceId: instanceId,
          outsideBotName: latestRef.current.botName,
          markdownText: markdownTexts.forSearch(
            query,
            latestRef.current.readChipLabels(),
          ),
          shownPath: (path) => shownPath(path, roots),
          courierNames: latestRef.current.readCourierNames(),
          proposalText: latestRef.current.proposalText,
        };
        const openId = openSubagentIdRef.current;
        if (openId !== null) {
          return buildSubagentChatFindRows(
            subagentCardPath(transcriptRef.current, openId)?.at(-1) ?? null,
            reading,
          );
        }
        const rows = buildChatFindRows(
          messagesRef.current,
          instanceId,
          backgroundToolBlockIdsRef.current,
          {
            pieces: latestRef.current.pieces,
            hideReasoning: !isThinkingShown(),
            queuePauseReasonProtocolSupported:
              latestRef.current.queuePauseReasonSupport,
            splitLongTurns,
            drawnReplyQuote: latestRef.current.drawnReplyQuote,
            isBotConversationRow: latestRef.current.isBotConversationRow,
            ...reading,
          },
        );
        const opening = latestRef.current.threadOpening;
        const firstRowKey = latestRef.current.getFirstRowKey();
        return opening === null || firstRowKey === null
          ? rows
          : [threadOpeningFindRow(opening, firstRowKey, reading), ...rows];
      },
      releaseRows: () => {
        markdownTexts = new DrawnMarkdownTexts();
      },
      // A card's conversation lives inside one loaded turn: the windowed
      // line's caveat and the transcript placement describe transcript rows,
      // which an open card never searches. A `null` caveat is also what keeps
      // the index's older hits out of the card's stops.
      getCoverageMessage: () =>
        openSubagentIdRef.current === null ? getFindCoverageMessage() : null,
      getPlacement: () =>
        openSubagentIdRef.current === null
          ? latestRef.current.getFindPlacement()
          : FULLY_LOADED_TRANSCRIPT,
      getQueuePauseReasonSupport: () =>
        latestRef.current.queuePauseReasonSupport,
      getReaderNavigationGeneration: () =>
        latestRef.current.getNavigationGeneration() -
        findNavigationBumpsRef.current,
      getTopVisibleMessageId: () =>
        openSubagentIdRef.current === null
          ? latestRef.current.getTopVisibleMessageId()
          : null,
      isOnScreen: () => latestRef.current.visible,
      indexDemand,
      jumpToIndexHit: (target) => latestRef.current.requestIndexJump(target),
      readIndexHit: (read) => latestRef.current.requestIndexRead(read),
      revealMatch: requestFindReveal,
      reconcileMatch: requestFindReconcile,
      clearReveal: clearFindReveal,
      getMountedMessageRoot: (messageId) => getMountedMessageRoot(messageId),
      getMountedUnitRoot: (messageId, unitId) =>
        getMountedFindUnitRootRef.current(messageId, unitId),
    });
    adapter.setIndexAnswer(indexAnswerRef.current);
    chatFindAdapterRef.current = adapter;
    // Registering searches for what the bar already holds, as it does when the
    // reader switches the view: they are reading, not looking for a match.
    const unregisterAdapter = adapter.countOnly(() =>
      tileFindContext.registerAdapter(adapter),
    );

    return () => {
      unregisterAdapter();
      if (chatFindAdapterRef.current === adapter) {
        chatFindAdapterRef.current = null;
      }
      adapter.dispose();
    };
  }, [
    backgroundToolBlockIdsRef,
    clearFindReveal,
    getFindCoverageMessage,
    getMountedMessageRoot,
    indexDemand,
    instanceId,
    messagesRef,
    requestFindReconcile,
    requestFindReveal,
    splitLongTurns,
    tileFindContext,
    transcriptRef,
  ]);

  const setIndexAnswer = useCallback((answer: ChatFindIndexAnswer): void => {
    indexAnswerRef.current = answer;
    chatFindAdapterRef.current?.setIndexAnswer(answer);
  }, []);

  const onTranscriptLandingSettled = useCallback(
    (rowMessageId: string, outcome: ChatFindLandingOutcome): void => {
      chatFindAdapterRef.current?.notifyTranscriptLanding(
        rowMessageId,
        outcome,
      );
    },
    [],
  );

  const onIndexReadFailed = useCallback((messageId: string): void => {
    chatFindAdapterRef.current?.notifyIndexReadFailed(messageId);
  }, []);

  const onIndexReadHidden = useCallback((messageId: string): void => {
    chatFindAdapterRef.current?.notifyIndexReadHidden(messageId);
  }, []);

  const onRenderedDataChange = useCallback((): void => {
    const activeReveal = activeFindRevealRef.current;
    if (activeReveal !== null) {
      scheduleFindRevealStep(
        findRevealGenerationRef.current,
        findRevealSkipUnitScrollRef.current,
      );
      return;
    }
    chatFindAdapterRef.current?.syncMountedHighlight();
  }, [scheduleFindRevealStep]);

  return {
    scheduleMountedHighlightSync,
    onRenderedDataChange,
    indexDemand,
    setIndexAnswer,
    onTranscriptLandingSettled,
    onIndexReadFailed,
    onIndexReadHidden,
  };
}
