import { FIND_VISIBLE_ATTR } from "@/lib/find-engine/find-blocks";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import { ChatFindHighlighter } from "@/components/chat/chat-find-highlighter";
import type { ChatCollapsibleKey } from "@/components/chat/chat-collapsible-key";
import {
  CHAT_FIND_INDEX_ABSENT,
  CHAT_FIND_INDEX_CHECKING_MESSAGE,
  CHAT_FIND_INDEX_MAX_PAGES,
  CHAT_FIND_INDEX_UNSEARCHED_MESSAGE,
  FULLY_LOADED_TRANSCRIPT,
  chatFindIndexCoverageMessage,
  olderChatFindIndexHits,
  type ChatFindIndexAnswer,
  type ChatFindIndexDemandSource,
  type ChatFindIndexRead,
  type ChatFindOlderHit,
  type ChatFindSearch,
  type ChatFindTranscriptPlacement,
} from "@/components/chat/chat-find-index";
import type { ChatFindRow } from "@/components/chat/chat-find-projection";
import type {
  TileFindAdapter,
  TileFindCapability,
  TileFindInput,
  TileFindStateSnapshot,
} from "@/stores/tile-find";

/** How a transcript landing the tile issued ended; see `ChatScrollRequestOutcome`. */
export type ChatFindLandingOutcome = "landed" | "exhausted" | "cancelled";

export interface ChatFindAdapter extends TileFindAdapter {
  // Signals that the transcript changed. The adapter rebuilds rows from
  // `getRows()` and rescans matches only while a find session has an active
  // query, so a closed bar pays no projection cost on streaming updates.
  notifyRowsChanged(): void;
  syncMountedHighlight(): void;
  /**
   * Runs `replay`, and only counts what it searches for: nothing is selected
   * and the page stays where it is until the reader's next step.
   */
  countOnly<T>(replay: () => T): T;
  /** Leave the current result without closing the query or discarding matches. */
  dismissActiveMatch(): void;
  /**
   * The index's answer about OLDER, unloaded rows (`chat-find-index.ts`). An
   * answer for another search than the bar's is ignored.
   */
  setIndexAnswer(answer: ChatFindIndexAnswer): void;
  /**
   * A transcript landing settled on `rowMessageId`. The hand-off point for an
   * index hit: its row is hydrated and in place, so the client scan's exact
   * match can be revealed without fighting the landing for the viewport.
   */
  notifyTranscriptLanding(
    rowMessageId: string,
    outcome: ChatFindLandingOutcome,
  ): void;
  /**
   * The read of `messageId` could not be placed - the host could not locate
   * its row, or it never landed. It stays unread: never counted, still "may
   * match", and the step moves on.
   */
  notifyIndexReadFailed(messageId: string): void;
  /**
   * Focused draws no row of the record being read, so the match in it is
   * dropped, as one the client scan does not find in rows it holds.
   */
  notifyIndexReadHidden(messageId: string): void;
  dispose(): void;
}

interface ChatFindAdapterOptions {
  readonly tileInstanceId: string;
  // Lazy supplier of the current transcript projection. Invoked when a search
  // opens, the query changes, or a notified message change must be rescanned -
  // never while the bar is closed. The rows are for `query` alone: they may
  // leave out text it cannot match in.
  readonly getRows: (query: string) => ReadonlyArray<ChatFindRow>;
  /** Lets go of what `getRows` keeps from one search to the next. */
  readonly releaseRows: () => void;
  /**
   * Lazy supplier of the caveat describing what `getRows()` could NOT see, read
   * at exactly the moments the rows are.
   *
   * On the windowed line (`chat.subscribe@1.8`) the transcript the client holds
   * is a subset, so every count this adapter publishes is a count over a
   * subset. `null` when the scan was complete - the legacy line always, and the
   * windowed line once every row is hydrated.
   */
  readonly getCoverageMessage: () => string | null;
  /**
   * Where records and rows sit in the transcript the tile holds, read with
   * the rows: which index hits describe text the rows do not show, where each
   * falls among them, and what navigating to one jumps to.
   */
  readonly getPlacement: () => ChatFindTranscriptPlacement;
  /**
   * The session's answer for the queue-paused notice
   * (`TranscriptQueuePauseReasonSupportContext`) the rows were built under,
   * read with them. A verdict is about what the rows paint, so a change of
   * answer - a re-open after a reconnect can move it either way - re-judges
   * every hit.
   */
  readonly getQueuePauseReasonSupport: () => boolean | null;
  /**
   * The reader's navigation generation, without find's own scrolls: a read
   * that lands after the reader moved elsewhere still learns its verdict, but
   * the step it served no longer owns the viewport.
   */
  readonly getReaderNavigationGeneration: () => number;
  /**
   * The first loaded message the reader sees any of, or one that is not loaded
   * below everything that is; `null` at the chat's start.
   */
  readonly getTopVisibleMessageId: () => string | null;
  /**
   * Whether the chat is on screen. While it is not, its list knows neither
   * where the reader is nor how to take them anywhere: a search only counts.
   */
  readonly isOnScreen: () => boolean;
  /** Where the adapter asks for index pages; see `ChatFindIndexDemandSource`. */
  readonly indexDemand: ChatFindIndexDemandSource;
  /**
   * Hydrate and land an older message - by a row id when the window can name
   * the row, else by the persisted message id - through the tile's own
   * transcript jump, the path the History hit list takes.
   */
  readonly jumpToIndexHit: (target: string) => void;
  /**
   * Hydrate a candidate's row WITHOUT moving the viewport, so the client scan
   * can confirm or drop it before it is counted; `null` ends the read.
   */
  readonly readIndexHit: (read: ChatFindIndexRead | null) => void;
  readonly revealMatch: (target: ChatFindRevealTarget) => void;
  readonly reconcileMatch: (target: ChatFindReconcileTarget) => void;
  readonly clearReveal: () => void;
  readonly getMountedMessageRoot: (messageId: string) => HTMLElement | null;
  readonly getMountedUnitRoot: (
    messageId: string,
    unitId: string,
  ) => HTMLElement | null;
}

export interface ChatFindRevealTarget {
  readonly messageId: string;
  /**
   * The list row to scroll to - the part of a long turn that paints this
   * match, and the message's own row for everything else.
   */
  readonly rowKey: string;
  readonly unitId: string;
  readonly owningChain: ReadonlyArray<ChatCollapsibleKey>;
  readonly matchKey: string;
  readonly paint: () => void;
  readonly paintFallback: () => void;
}

export interface ChatFindReconcileTarget {
  readonly messageId: string;
  /** See {@link ChatFindRevealTarget.rowKey}. */
  readonly rowKey: string;
  readonly unitId: string;
  readonly owningChain: ReadonlyArray<ChatCollapsibleKey>;
  readonly matchKey: string;
}

interface ChatFindMatch {
  readonly messageId: string;
  /** See {@link ChatFindRevealTarget.rowKey}. */
  readonly rowKey: string;
  readonly rowIndex: number;
  readonly unitId: string;
  readonly unitIndex: number;
  readonly start: number;
  readonly end: number;
  // Occurrence ordinal within the match's own unit. Drives the unit-scope paint
  // and the match key.
  readonly occurrenceInUnit: number;
  // Occurrence ordinal across the WHOLE message (all units, in render order).
  // Drives the message-scope fallback paint, whose root walks every unit - the
  // per-unit ordinal would point at the wrong occurrence there.
  readonly occurrenceInMessage: number;
  // Surrounding unit text immediately before/after this occurrence (capped to a
  // small window). Used to re-anchor the active match across mid-unit streaming
  // inserts, where neither the occurrence ordinal nor the absolute offset is
  // stable but the immediate neighbours are.
  readonly contextBefore: string;
  readonly contextAfter: string;
  readonly owningChain: ReadonlyArray<ChatCollapsibleKey>;
}

/**
 * One place the bar can navigate to, in transcript order: an exact match the
 * client scan found in a row it holds, or an older message the index says
 * contains the query. The second is a whole message, never a position - it
 * becomes exact matches once navigation hydrates it.
 */
type ChatFindStop =
  | {
      readonly kind: "client";
      /** Its row's transcript position; see {@link mergeStops}. */
      readonly key: number;
      readonly match: ChatFindMatch;
    }
  | {
      readonly kind: "index";
      readonly key: number;
      readonly hit: ChatFindOlderHit;
    };

interface PendingIndexJump {
  /** The message the index named. */
  readonly recordId: string;
  /** Every jump target tried for it so far: a landing on one of these is ours. */
  readonly attempted: ReadonlySet<string>;
}

/**
 * What reading an index hit concluded, for the rest of the search. Kept
 * because the read's rows can be evicted again: without it a confirmed
 * message would fall back to unread and a dropped one would be read twice.
 */
type ChatFindIndexVerdict =
  | "confirmed"
  | "dropped"
  | "unreadable"
  // Every NAMED row read without a match over a partial skeleton: nothing is
  // concluded, and until the skeleton changes a step does not read it again.
  | "unjudged";

/** A candidate being read for a step, and the step's direction. */
interface PendingIndexRead {
  readonly hit: ChatFindOlderHit;
  readonly direction: 1 | -1;
  /** The row (or record) id asked for now. */
  readonly target: string;
  readonly attempted: ReadonlySet<string>;
  /** The reader's navigation generation when the step began. */
  readonly readerGeneration: number;
}

/** A step waiting on the next index page before it can go on. */
interface AwaitingOlderPage {
  /** Where the reader stood: the walk continues just older than this. */
  readonly olderThanKey: number;
  /** The step's; a read the page leads to inherits it. */
  readonly readerGeneration: number;
}

/** Where a step can go: a counted stop, or a candidate it must read first. */
type ChatFindStepEntry =
  | { readonly kind: "stop"; readonly key: number; readonly index: number }
  | {
      readonly kind: "candidate";
      readonly key: number;
      readonly hit: ChatFindOlderHit;
    };

interface ChatFindScan {
  readonly stops: ReadonlyArray<ChatFindStop>;
  /** Unread older hits, in transcript order: never stops, never counted. */
  readonly candidates: ReadonlyArray<ChatFindOlderHit>;
  /**
   * Hits whose read could not be placed, or concluded nothing: "may match",
   * never navigable.
   */
  readonly unreadable: number;
  /**
   * Whether an older message is counted by less than all of its matches: once
   * for a whole message that is not loaded, or by its loaded rows alone.
   */
  readonly partlyCounted: boolean;
}

const CHAT_FIND_CAPABILITIES: ReadonlySet<TileFindCapability> =
  new Set<TileFindCapability>(["find"]);
const EMPTY_STOPS: ReadonlyArray<ChatFindStop> = [];
// How much neighbouring unit text to snapshot on each side of an occurrence for
// active-match re-anchoring across streaming inserts. Long enough to
// disambiguate occurrences of the same query, short enough to ignore edits that
// land elsewhere in the (often concatenated) unit.
const FIND_RECONCILE_CONTEXT_WINDOW = 32;

/**
 * The find bar's caveat for a transcript the client only partly holds.
 *
 * Takes the count rather than the window so the copy stays a pure function of
 * one number and this module keeps no dependency on the transcript store.
 * Phrased like the diff tiles' `bundleCoverageMessage`, because a user meets
 * these two caveats in the same bar and they should read as one feature.
 *
 * The case this matters most for is not a short count - it is **zero** matches
 * over a subset, which without the caveat reads as a definitive "not in this
 * chat".
 */
export function chatFindCoverageMessage(unhydratedRows: number): string | null {
  if (unhydratedRows <= 0) return null;
  const noun = unhydratedRows === 1 ? "message is" : "messages are";
  return `Partial results: ${unhydratedRows.toLocaleString()} older ${noun} not loaded.`;
}

export function createChatFindAdapter(
  options: ChatFindAdapterOptions,
): ChatFindAdapter {
  return new ChatFindAdapterImpl(options);
}

class ChatFindAdapterImpl implements ChatFindAdapter {
  readonly tileInstanceId: string;
  readonly tileKind = "chat" as const;
  readonly replace = null;

  private readonly getRows: (query: string) => ReadonlyArray<ChatFindRow>;
  private readonly releaseRows: () => void;
  private readonly getCoverageMessage: () => string | null;
  private readonly getPlacement: () => ChatFindTranscriptPlacement;
  private readonly getQueuePauseReasonSupport: () => boolean | null;
  private readonly getReaderNavigationGeneration: () => number;
  private readonly getTopVisibleMessageId: () => string | null;
  private readonly isOnScreen: () => boolean;
  private readonly indexDemand: ChatFindIndexDemandSource;
  private readonly jumpToIndexHit: (target: string) => void;
  private readonly readIndexHit: (read: ChatFindIndexRead | null) => void;
  private readonly revealMatch: (target: ChatFindRevealTarget) => void;
  private readonly reconcileMatch: (target: ChatFindReconcileTarget) => void;
  private readonly clearReveal: () => void;
  private readonly getMountedUnitRoot: (
    messageId: string,
    unitId: string,
  ) => HTMLElement | null;
  private readonly getMountedMessageRoot: (
    messageId: string,
  ) => HTMLElement | null;
  private readonly listeners = new Set<() => void>();
  private readonly highlighter: ChatFindHighlighter;
  private readonly mountedObserver: MutationObserver;
  private observedRoot: HTMLElement | null = null;
  private paintScope: "unit" | "message" = "unit";

  private rows: ReadonlyArray<ChatFindRow> = [];
  // Refreshed with `rows`, never independently: the caveat has to describe the
  // very scan whose counts are being published, and a window that hydrates
  // between the two reads would otherwise let a stale caveat outlive its scan.
  private coverage: string | null = null;
  private indexAnswer: ChatFindIndexAnswer = CHAT_FIND_INDEX_ABSENT;
  // Client matches and older index hits, merged in transcript order.
  private stops: ReadonlyArray<ChatFindStop> = EMPTY_STOPS;
  // `null` is "no stop selected": a search that was only counted
  // (`countOnly`), or older index hits arriving for one whose loaded rows
  // matched nothing. An asynchronous answer never navigates on its own -
  // hydrating and scrolling to a far-away row is the reader's call, one Enter
  // away.
  private activeStopIndex: number | null = null;
  // The match the reader was on before the words changed, or before words that
  // matched nothing. `null` in a new search, in one that was only counted, and
  // once the reader let go of the match.
  private matchBefore: ChatFindMatch | null = null;
  private countingOnly = false;
  // The search was only counted, and the reader has not stepped since.
  private awaitsFirstStep = false;
  private snapshot: TileFindStateSnapshot;
  private paintFrameId: number | null = null;
  private paintGeneration = 0;
  // Clearing the find target is an explicit user dismissal. Passive rescans
  // and virtual-row mount syncs must preserve that state until navigation or a
  // new search deliberately selects an active match again.
  private activeMatchDismissed = false;
  // Refreshed with `rows`, for the same reason `coverage` is.
  private placement: ChatFindTranscriptPlacement = FULLY_LOADED_TRANSCRIPT;
  private rowsQueuePauseReasonSupport: boolean | null = null;
  // The message an index-stop navigation jumped to, and the targets tried for
  // it, until a landing hands it to the client scan.
  private pendingIndexJump: PendingIndexJump | null = null;
  // Where the reader stood when the search began, until its older hits were
  // followed or the reader stepped: see `followOlderHits`.
  private followOlderFrom: number | null = null;
  // A step back past the oldest entry, while the page that continues it is on
  // its way.
  private awaitingOlderPage: AwaitingOlderPage | null = null;
  // Older hits not read yet, and the ones whose read could not be placed:
  // the caveat's "may match", never in `stops`.
  private candidates: ReadonlyArray<ChatFindOlderHit> = [];
  private unreadable = 0;
  private partlyCounted = false;
  // Per search, per window epoch and per queue-notice answer: what the rows
  // they were read from paint.
  private readonly verdicts = new Map<string, ChatFindIndexVerdict>();
  private verdictEpoch: number | null = null;
  private verdictQueuePauseReasonSupport: boolean | null = null;
  // The skeleton the `unjudged` verdicts were reached over.
  private unjudgedSkeletonState: string | null = null;
  // The candidate a step is reading before it may land there.
  private pendingRead: PendingIndexRead | null = null;

  constructor(options: ChatFindAdapterOptions) {
    this.tileInstanceId = options.tileInstanceId;
    this.getRows = options.getRows;
    this.releaseRows = options.releaseRows;
    this.getCoverageMessage = options.getCoverageMessage;
    this.getPlacement = options.getPlacement;
    this.getQueuePauseReasonSupport = options.getQueuePauseReasonSupport;
    this.getReaderNavigationGeneration = options.getReaderNavigationGeneration;
    this.getTopVisibleMessageId = options.getTopVisibleMessageId;
    this.isOnScreen = options.isOnScreen;
    this.indexDemand = options.indexDemand;
    this.jumpToIndexHit = options.jumpToIndexHit;
    this.readIndexHit = options.readIndexHit;
    this.revealMatch = options.revealMatch;
    this.reconcileMatch = options.reconcileMatch;
    this.clearReveal = options.clearReveal;
    this.getMountedMessageRoot = options.getMountedMessageRoot;
    this.getMountedUnitRoot = options.getMountedUnitRoot;
    this.highlighter = new ChatFindHighlighter();
    // Observed only while find has a target. Async diagram rendering can
    // replace the active unit's DOM without changing transcript rows.
    // Ignore our own hit attributes so a repaint cannot schedule itself.
    this.mountedObserver = new MutationObserver((records) => {
      if (records.some((record) => this.disturbsPaintedRoot(record))) {
        this.syncMountedHighlight();
      }
    });
    this.snapshot = createChatFindSnapshot({
      requestId: 0,
      status: "idle",
      query: "",
      matchCase: false,
      current: 0,
      total: 0,
      coverageMessage: null,
      activeUnitId: null,
      exactHighlight: "none",
    });
  }

  getSnapshot(): TileFindStateSnapshot {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  search(input: TileFindInput): void {
    const { requestId, query, matchCase } = input;
    if (query.length === 0) {
      this.endSearch(requestId, matchCase);
      return;
    }
    // The bar repeats words typed just before the view was drawn.
    const countOnly =
      this.countingOnly ||
      !this.isOnScreen() ||
      (this.awaitsFirstStep &&
        query === this.snapshot.query &&
        matchCase === this.snapshot.matchCase);
    this.matchBefore =
      countOnly || this.activeMatchDismissed
        ? null
        : (this.activeClientMatch() ?? this.matchBefore);
    this.dropPendingWork();
    // A settled query is what the index is asked about - the bar debounces
    // typing before it calls here, so this is that debounce too.
    const search = { query, matchCase };
    this.indexDemand.setSearch(search);
    // Opening or changing the query is the point at which rows must be built.
    this.rows = this.getRows(query);
    // Its message is gone when a helper's conversation opens over the chat.
    const kept = this.matchBefore?.messageId;
    if (!this.rows.some(({ messageId }) => messageId === kept)) {
      this.matchBefore = null;
    }
    this.coverage = this.getCoverageMessage();
    this.placement = this.getPlacement();
    this.rowsQueuePauseReasonSupport = this.getQueuePauseReasonSupport();
    this.applyScan(search);
    this.awaitsFirstStep = countOnly;
    this.activeStopIndex = countOnly ? null : this.firstStop();
    this.followOlderFrom = countOnly
      ? null
      : this.getReaderNavigationGeneration();
    this.publishMatchState({
      requestId,
      query,
      matchCase,
      navigate: !countOnly,
    });
  }

  countOnly<T>(replay: () => T): T {
    this.countingOnly = true;
    const result = replay();
    this.countingOnly = false;
    return result;
  }

  /**
   * Where a search starts: at the first LOADED match from the match the reader
   * was on, so one that still fits stays put as they type. In a new search,
   * from the topmost message they see. With none further on, at the nearest one
   * above. A search that has a loaded match never leaves it for an older hit by
   * itself.
   */
  private firstStop(): number | null {
    const from = this.matchBefore ?? {
      messageId: this.getTopVisibleMessageId(),
      unitIndex: 0,
      start: 0,
    };
    const loadedAt = this.rows.findIndex(
      (row) => row.messageId === from.messageId,
    );
    const fromRow =
      loadedAt === -1 && from.messageId !== null ? this.rows.length : loadedAt;
    let first: number | null = null;
    for (const [index, stop] of this.stops.entries()) {
      if (stop.kind !== "client") continue;
      first = index;
      const { rowIndex, unitIndex, end } = stop.match;
      // Its end: a word added in front moves the start of the same match back.
      const ahead =
        rowIndex - fromRow || unitIndex - from.unitIndex || end - from.start;
      if (ahead > 0) break;
    }
    return first;
  }

  next(): void {
    this.step(1);
  }

  previous(): void {
    this.step(-1);
  }

  /**
   * One step over counted stops AND unread candidates, in transcript order. A
   * candidate is read before the step may land on it (see
   * {@link settlePendingRead}); a press in the same direction while one is
   * being read waits for it, since skipping an unread candidate could skip a
   * real match. With no counted stop to start from, either key starts at the
   * newest candidate, the one nearest the reader, and walks back.
   */
  private step(pressed: 1 | -1): void {
    const { requestId, query, matchCase } = this.snapshot;
    if (query.length === 0) return;
    this.followOlderFrom = null;
    if (this.awaitsFirstStep) {
      this.awaitsFirstStep = false;
      this.activeStopIndex = this.firstStop();
      if (this.activeStopIndex !== null) {
        this.publishMatchState({ requestId, query, matchCase, navigate: true });
        return;
      }
    }
    const direction = this.stops.length === 0 ? -1 : pressed;
    const cancelling = this.pendingRead !== null;
    if (this.pendingRead !== null) {
      if (this.pendingRead.direction === direction) {
        // The same step again: no second read, but the press is the reader's
        // intent now, so the read may land where they asked even if they had
        // moved away since it began.
        this.pendingRead = {
          ...this.pendingRead,
          readerGeneration: this.getReaderNavigationGeneration(),
        };
        return;
      }
      this.cancelRead();
    }
    // Where the reader is as the step begins: whatever the step goes on to -
    // a read, a page - it owns the viewport only while this still holds.
    const readerGeneration = this.getReaderNavigationGeneration();
    const entries = this.stepEntries();
    if (entries.length === 0) {
      // Nothing loaded to step to, but an older page may hold a match: read
      // on into it, as a step back from the oldest entry does.
      if (this.olderPagesRemain()) {
        this.pendingIndexJump = null;
        this.awaitingOlderPage = {
          olderThanKey: Number.POSITIVE_INFINITY,
          readerGeneration,
        };
        this.requestNextIndexPage();
      }
      // The cancelled read's "checking" caveat must go.
      if (cancelling) {
        this.publishMatchState({
          requestId: this.snapshot.requestId,
          query: this.snapshot.query,
          matchCase: this.snapshot.matchCase,
          navigate: false,
        });
      }
      return;
    }
    this.activeMatchDismissed = false;
    this.pendingIndexJump = null;
    this.awaitingOlderPage = null;
    const at = this.activeEntryIndex(entries);
    if (direction === -1 && at === 0 && this.olderPagesRemain()) {
      // Stepping back from the OLDEST entry - an older hit, or a loaded match
      // when no older hit is loaded yet - is the one thing that reads another
      // index page. Stay put until it lands; the walk then continues into it
      // instead of wrapping to the newest match.
      this.awaitingOlderPage = {
        olderThanKey: entries[0].key,
        readerGeneration,
      };
      this.requestNextIndexPage();
      return;
    }
    const entry =
      direction === 1
        ? entries[at === null ? 0 : (at + 1) % entries.length]
        : entries[
            at === null
              ? entries.length - 1
              : (at - 1 + entries.length) % entries.length
          ];
    const navigate = this.enterEntry(entry, direction, readerGeneration);
    this.publishMatchState({
      requestId: this.snapshot.requestId,
      query: this.snapshot.query,
      matchCase: this.snapshot.matchCase,
      navigate,
    });
  }

  /** Counted stops and unread candidates, merged in transcript order. */
  private stepEntries(): ReadonlyArray<ChatFindStepEntry> {
    const entries: ChatFindStepEntry[] = this.stops.map((stop, index) => ({
      kind: "stop",
      key: stop.key,
      index,
    }));
    if (this.candidates.length === 0) return entries;
    for (const hit of this.candidates) {
      entries.push({ kind: "candidate", key: hit.sortKey, hit });
    }
    // Stable: a stop keeps its place before a candidate on an equal key.
    return entries.sort((left, right) => left.key - right.key);
  }

  private activeEntryIndex(
    entries: ReadonlyArray<ChatFindStepEntry>,
  ): number | null {
    if (this.activeStopIndex === null) return null;
    const at = entries.findIndex(
      (entry) => entry.kind === "stop" && entry.index === this.activeStopIndex,
    );
    return at === -1 ? null : at;
  }

  /**
   * Lands on a stop, or starts reading a candidate, for the step that began
   * at `readerGeneration`. Returns whether that is a navigation; a read is
   * not one - the viewport stays where it is.
   */
  private enterEntry(
    entry: ChatFindStepEntry,
    direction: 1 | -1,
    readerGeneration: number,
  ): boolean {
    if (entry.kind === "candidate") {
      const [target] = entry.hit.targets;
      this.pendingRead = {
        hit: entry.hit,
        direction,
        target,
        attempted: new Set([target]),
        readerGeneration,
      };
      this.readIndexHit({ messageId: entry.hit.messageId, target });
      return false;
    }
    // The reader moved since the step began: it does not land anywhere.
    if (this.getReaderNavigationGeneration() !== readerGeneration) return false;
    this.activeStopIndex = entry.index;
    this.activeMatchDismissed = false;
    return true;
  }

  /**
   * The step past `fromKey` that a dropped or unreadable candidate did not
   * complete. Returns whether it lands on a stop.
   */
  private continueStep(
    fromKey: number,
    direction: 1 | -1,
    readerGeneration: number,
  ): boolean {
    const entries = this.stepEntries();
    if (entries.length === 0) {
      // Every loaded hit is spent, but an older page may still hold one.
      if (this.olderPagesRemain()) {
        this.awaitingOlderPage = { olderThanKey: fromKey, readerGeneration };
        this.requestNextIndexPage();
      }
      return false;
    }
    if (direction === 1) {
      const entry = entries.find((candidate) => candidate.key > fromKey);
      return this.enterEntry(entry ?? entries[0], 1, readerGeneration);
    }
    const older = entries.findLast((candidate) => candidate.key < fromKey);
    if (older === undefined && this.olderPagesRemain()) {
      this.awaitingOlderPage = { olderThanKey: fromKey, readerGeneration };
      this.requestNextIndexPage();
      return false;
    }
    return this.enterEntry(
      older ?? entries[entries.length - 1],
      -1,
      readerGeneration,
    );
  }

  /**
   * Where the candidate being read stands after a rescan: confirmed once a row
   * of its record matches (the client scan, which asks the same hide
   * predicates the renderer does), dropped once every row of it is hydrated
   * and none does, else the next of its rows to read. Returns whether that is
   * a navigation.
   */
  private settlePendingRead(): boolean {
    const read = this.pendingRead;
    if (read === null) return false;
    const { messageId } = read.hit;
    // The reader moved while the read was out: what it learns still holds,
    // but the step it served is over and does not take the viewport back.
    const stepOwnsViewport =
      this.getReaderNavigationGeneration() === read.readerGeneration;
    const handed = firstClientStopForRecord(this.stops, this.rows, messageId);
    if (handed !== -1) {
      this.verdicts.set(messageId, "confirmed");
      this.finishRead();
      if (!stepOwnsViewport) return false;
      this.activeStopIndex = handed;
      this.activeMatchDismissed = false;
      return true;
    }
    const placed = this.placement.placeHit(read.hit.source);
    if (placed.kind !== "loaded") {
      // Its row has not landed yet.
      if (placed.targets.includes(read.target)) return false;
      // It landed without the match: read the record's next row.
      const next = placed.targets.find((row) => !read.attempted.has(row));
      if (next !== undefined) {
        this.pendingRead = {
          ...read,
          target: next,
          attempted: new Set([...read.attempted, next]),
        };
        this.readIndexHit({ messageId, target: next });
        return false;
      }
    }
    // Every row of it read: no match paints there. A read only moves past a
    // row once that row has landed, so a record whose remaining placeholders
    // are all rows already read (evicted again under the read) was seen whole
    // too - dropped, not read in a loop. Over a partial skeleton that proves
    // nothing (see `learnVerdicts`), but reading the same named rows again
    // cannot prove more - under memory pressure it would evict and re-read
    // them without end - so the hit is parked `unjudged` until the skeleton
    // changes, and the step moves on.
    this.verdicts.set(
      messageId,
      this.placement.complete ? "dropped" : "unjudged",
    );
    this.finishRead();
    this.applyScan({
      query: this.snapshot.query,
      matchCase: this.snapshot.matchCase,
    });
    if (!stepOwnsViewport) return false;
    return this.continueStep(
      read.hit.sortKey,
      read.direction,
      read.readerGeneration,
    );
  }

  private finishRead(): void {
    this.pendingRead = null;
    this.readIndexHit(null);
  }

  private cancelRead(): void {
    if (this.pendingRead !== null) this.finishRead();
  }

  clear(): void {
    this.endSearch(this.snapshot.requestId, this.snapshot.matchCase);
  }

  /**
   * Nothing is searched for: the bar closed, or its words were deleted. What
   * is left must cost nothing. `notifyRowsChanged` runs on every streaming
   * token and is gated only on the query, so the snapshot's is emptied; the
   * index is asked nothing more; and the chat's text, as large as what is
   * loaded of it, is let go.
   */
  private endSearch(requestId: number, matchCase: boolean): void {
    this.dropPendingWork();
    this.indexDemand.setSearch(null);
    this.indexAnswer = CHAT_FIND_INDEX_ABSENT;
    this.placement = FULLY_LOADED_TRANSCRIPT;
    this.rows = [];
    this.releaseRows();
    this.stops = EMPTY_STOPS;
    this.candidates = [];
    this.unreadable = 0;
    this.coverage = null;
    this.activeStopIndex = null;
    this.matchBefore = null;
    this.followOlderFrom = null;
    this.snapshot = createChatFindSnapshot({
      requestId,
      status: "idle",
      query: "",
      matchCase,
      current: 0,
      total: 0,
      coverageMessage: null,
      activeUnitId: null,
      exactHighlight: "none",
    });
    this.notify();
  }

  private dropPendingWork(): void {
    this.clearReveal();
    this.cancelScheduledPaint();
    this.clearHighlight();
    this.activeMatchDismissed = false;
    this.pendingIndexJump = null;
    this.awaitingOlderPage = null;
    this.cancelRead();
    this.verdicts.clear();
  }

  notifyRowsChanged(): void {
    // While the bar is closed (empty query) we never build the projection: this
    // is the closed-find fast path that keeps streaming token cost off the
    // transcript projection and markdown tokenizer.
    if (this.snapshot.query.length === 0) return;
    this.rows = this.getRows(this.snapshot.query);
    this.coverage = this.getCoverageMessage();
    this.placement = this.getPlacement();
    this.rowsQueuePauseReasonSupport = this.getQueuePauseReasonSupport();
    this.rescanPassively();
  }

  setIndexAnswer(answer: ChatFindIndexAnswer): void {
    this.indexAnswer = answer;
    if (this.snapshot.query.length === 0) return;
    // Against the rows, caveat and placement the loaded scan read: they
    // describe one transcript, and the next row change re-reads all three.
    const navigate = this.rescanStops() || this.followOlderHits();
    this.publishMatchState({
      requestId: this.snapshot.requestId,
      query: this.snapshot.query,
      matchCase: this.snapshot.matchCase,
      navigate,
    });
  }

  /**
   * A search with no loaded match goes to the newest older hit by itself,
   * once: the text the reader asked for is only further up. Not once they
   * have moved or stepped, and never away from a loaded match. Returns
   * whether that is a navigation.
   */
  private followOlderHits(): boolean {
    const from = this.followOlderFrom;
    if (from === null) return false;
    if (this.stops.length > 0) {
      this.followOlderFrom = null;
      return false;
    }
    const newest = this.candidates.at(-1);
    if (newest === undefined) return false;
    this.followOlderFrom = null;
    if (this.getReaderNavigationGeneration() !== from) return false;
    return this.enterEntry(
      { kind: "candidate", key: newest.sortKey, hit: newest },
      -1,
      from,
    );
  }

  notifyTranscriptLanding(
    rowMessageId: string,
    outcome: ChatFindLandingOutcome,
  ): void {
    const pending = this.pendingIndexJump;
    if (pending === null || this.snapshot.query.length === 0) return;
    const { attempted, recordId } = pending;
    const row = this.rows.find(
      (candidate) => candidate.messageId === rowMessageId,
    );
    // Some other navigation's landing.
    if (
      !attempted.has(rowMessageId) &&
      (row === undefined || !rowRendersRecord(row, recordId))
    ) {
      return;
    }
    this.pendingIndexJump = null;
    // A reader gesture, or a newer navigation, took the viewport first: the
    // find does not take it back.
    if (outcome === "cancelled") return;
    const handed = firstClientStopForRecord(this.stops, this.rows, recordId);
    if (handed === -1) {
      // The landed row does not show the match. While more of the message is
      // unhydrated the match is in one of those rows: walk on to the next.
      // With none left the host named text the loaded rows do not show, and the
      // row stays landed and ringed, with no exact position to reveal.
      const next = this.nextIndexTarget(recordId, attempted);
      if (next === null) return;
      this.pendingIndexJump = {
        recordId,
        attempted: new Set([...attempted, next]),
      };
      this.jumpToIndexHit(next);
      return;
    }
    this.activeStopIndex = handed;
    this.activeMatchDismissed = false;
    this.publishMatchState({
      requestId: this.snapshot.requestId,
      query: this.snapshot.query,
      matchCase: this.snapshot.matchCase,
      navigate: true,
    });
  }

  notifyIndexReadFailed(messageId: string): void {
    this.endReadWithoutRow(messageId, "unreadable");
  }

  notifyIndexReadHidden(messageId: string): void {
    this.endReadWithoutRow(messageId, "dropped");
  }

  private endReadWithoutRow(
    messageId: string,
    verdict: "unreadable" | "dropped",
  ): void {
    const read = this.pendingRead;
    if (read === null || read.hit.messageId !== messageId) return;
    this.verdicts.set(messageId, verdict);
    this.finishRead();
    this.applyScan({
      query: this.snapshot.query,
      matchCase: this.snapshot.matchCase,
    });
    // As in `settlePendingRead`: once the reader has moved, the step is over.
    const navigate =
      this.getReaderNavigationGeneration() === read.readerGeneration &&
      this.continueStep(
        read.hit.sortKey,
        read.direction,
        read.readerGeneration,
      );
    this.publishMatchState({
      requestId: this.snapshot.requestId,
      query: this.snapshot.query,
      matchCase: this.snapshot.matchCase,
      navigate,
    });
  }

  syncMountedHighlight(): void {
    if (
      this.activeMatchDismissed ||
      this.activeClientMatch() === undefined ||
      this.snapshot.query.length === 0
    ) {
      return;
    }
    this.requestHighlightPaint();
  }

  dismissActiveMatch(): void {
    if (this.snapshot.query.length === 0) return;
    this.cancelScheduledPaint();
    this.clearHighlight();
    this.activeMatchDismissed = true;
    if (
      this.snapshot.activeUnitId === null &&
      this.snapshot.exactHighlight === "none"
    ) {
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      activeUnitId: null,
      exactHighlight: "none",
    };
    this.notify();
  }

  dispose(): void {
    this.cancelRead();
    this.clearReveal();
    this.cancelScheduledPaint();
    this.observeMountedRoot(null);
    this.highlighter.dispose();
    this.listeners.clear();
  }

  private publishMatchState(args: {
    readonly requestId: number;
    readonly query: string;
    readonly matchCase: boolean;
    readonly navigate: boolean;
  }): void {
    const coverageMessage = this.publishedCoverage(args);
    const status = this.publishedStatus(args, coverageMessage);
    if (this.stops.length === 0) {
      this.activeStopIndex = null;
      this.clearReveal();
      this.snapshot = createChatFindSnapshot({
        requestId: args.requestId,
        status,
        query: args.query,
        matchCase: args.matchCase,
        current: 0,
        total: 0,
        // The load-bearing one: "no matches" over a partial transcript is the
        // reading a caveat has to qualify, not the one it can be dropped from.
        coverageMessage,
        activeUnitId: null,
        exactHighlight: "none",
      });
      this.clearHighlight();
      this.notify();
      return;
    }

    const activeStop =
      this.activeStopIndex === null
        ? undefined
        : this.stops.at(this.activeStopIndex);
    if (this.activeStopIndex === null || activeStop === undefined) {
      // Older matches and no loaded one: counted, nothing selected yet.
      this.activeStopIndex = null;
      this.clearReveal();
      this.snapshot = createChatFindSnapshot({
        requestId: args.requestId,
        status,
        query: args.query,
        matchCase: args.matchCase,
        current: 0,
        total: this.stops.length,
        coverageMessage,
        activeUnitId: null,
        exactHighlight: "none",
      });
      this.clearHighlight();
      this.notify();
      return;
    }
    const current = this.activeStopIndex + 1;
    if (this.activeMatchDismissed) {
      this.snapshot = createChatFindSnapshot({
        requestId: args.requestId,
        status,
        query: args.query,
        matchCase: args.matchCase,
        current,
        total: this.stops.length,
        coverageMessage,
        activeUnitId: null,
        exactHighlight: "none",
      });
      this.clearHighlight();
      this.notify();
      return;
    }
    if (activeStop.kind === "index") {
      // A whole older message: no unit to name until it hydrates, and the
      // highlight stays pending until the client scan can place it.
      this.cancelScheduledPaint();
      this.clearHighlight();
      if (args.navigate) this.clearReveal();
      this.snapshot = createChatFindSnapshot({
        requestId: args.requestId,
        status,
        query: args.query,
        matchCase: args.matchCase,
        current,
        total: this.stops.length,
        coverageMessage,
        activeUnitId: null,
        exactHighlight: "pending",
      });
      this.notify();
      if (args.navigate) {
        const [target] = activeStop.hit.targets;
        this.pendingIndexJump = {
          recordId: activeStop.hit.messageId,
          attempted: new Set([target]),
        };
        this.jumpToIndexHit(target);
      }
      return;
    }
    const activeMatch = activeStop.match;
    this.snapshot = createChatFindSnapshot({
      requestId: args.requestId,
      status,
      query: args.query,
      matchCase: args.matchCase,
      current,
      total: this.stops.length,
      coverageMessage,
      activeUnitId: activeMatch.unitId,
      exactHighlight: "pending",
    });
    this.notify();
    if (args.navigate) {
      this.requestReveal(activeMatch);
      return;
    }
    // An index jump still landing owns the reveal. The hydration that just
    // handed its message to the client scan must not reconcile the match
    // first: that records the unit as already revealed, and the landing's
    // reveal would then take it for an in-place hop and never scroll to it.
    if (this.pendingIndexJump === null) this.requestReconcile(activeMatch);
    this.requestHighlightPaint();
  }

  /**
   * What the client scan has now seen of the index's hits, however their rows
   * came to be hydrated - a read, a scroll, a jump: a hit whose record matches
   * is confirmed, and one whose record is held whole without a match is
   * dropped. Kept like a read's verdict, so an evicted record the reader has
   * already seen is not an unread candidate again.
   */
  private learnVerdicts(
    search: ChatFindSearch,
    matchedRecords: ReadonlySet<string>,
  ): void {
    const answer = this.indexAnswer;
    if (
      answer.kind !== "ready" ||
      answer.search.query !== search.query ||
      answer.search.matchCase !== search.matchCase
    ) {
      return;
    }
    for (const hit of answer.hits) {
      if (matchedRecords.has(hit.messageId)) {
        this.verdicts.set(hit.messageId, "confirmed");
        continue;
      }
      if (this.verdicts.has(hit.messageId)) continue;
      // A negative needs the whole record in view: over a partial skeleton an
      // unnamed slice of its turn can still hold the match.
      if (
        this.placement.complete &&
        this.placement.placeHit(hit).kind === "loaded"
      ) {
        this.verdicts.set(hit.messageId, "dropped");
      }
    }
  }

  /** Drops the verdicts the current rows no longer vouch for. */
  private forgetStaleVerdicts(): void {
    // A re-base can rewrite records: what a read concluded in one coordinate
    // space is not carried into the next. Nor across a change of what the
    // rows paint, which the session's queue-notice answer decides.
    if (
      this.placement.epoch !== this.verdictEpoch ||
      this.rowsQueuePauseReasonSupport !== this.verdictQueuePauseReasonSupport
    ) {
      this.verdicts.clear();
      this.verdictEpoch = this.placement.epoch;
      this.verdictQueuePauseReasonSupport = this.rowsQueuePauseReasonSupport;
    }
    // "Not yet" is about the skeleton it was reached over: once that names
    // more, the hit is a candidate again.
    if (this.placement.skeletonState !== this.unjudgedSkeletonState) {
      for (const [messageId, verdict] of this.verdicts) {
        if (verdict === "unjudged") this.verdicts.delete(messageId);
      }
      this.unjudgedSkeletonState = this.placement.skeletonState;
    }
  }

  private applyScan(search: ChatFindSearch): void {
    const scan = this.scanStops(search);
    this.stops = scan.stops;
    this.candidates = scan.candidates;
    this.unreadable = scan.unreadable;
    this.partlyCounted = scan.partlyCounted;
  }

  /**
   * The client scan over the held rows, merged with the older index hits a
   * read confirmed. The unread ones are candidates, outside the count.
   */
  private scanStops(search: ChatFindSearch): ChatFindScan {
    const matches = findMatches({
      rows: this.rows,
      query: search.query,
      matchCase: search.matchCase,
    });
    // A held message whose loaded rows already matched is the client scan's:
    // it is counted there, and the rest of it is a scroll away.
    const matchedRecords = new Set<string>();
    for (const match of matches) {
      const row = this.rows.at(match.rowIndex);
      if (row === undefined) continue;
      matchedRecords.add(row.messageId);
      for (const recordId of row.recordIds) matchedRecords.add(recordId);
    }
    this.forgetStaleVerdicts();
    // Before the complete-scan return: a transcript hydrated whole is the
    // moment the scan sees every record, and evicting it again must not turn
    // what it saw back into unread candidates.
    this.learnVerdicts(search, matchedRecords);
    // A complete scan leaves nothing older for the index to answer, and a
    // stale answer must not outlive the rows it was about.
    if (this.coverage === null) {
      return {
        stops: mergeStops(this.rows, matches, [], this.placement),
        candidates: [],
        unreadable: 0,
        partlyCounted: false,
      };
    }
    const older = olderChatFindIndexHits({
      answer: this.indexAnswer,
      search,
      placement: this.placement,
    });
    const confirmed: ChatFindOlderHit[] = [];
    const candidates: ChatFindOlderHit[] = [];
    let unreadable = 0;
    let partlyCounted = false;
    for (const hit of older) {
      if (hit.held && matchedRecords.has(hit.messageId)) {
        partlyCounted = true;
        continue;
      }
      const verdict = this.verdicts.get(hit.messageId);
      // Confirmed and since evicted: a counted message-level stop again.
      if (verdict === "confirmed") confirmed.push(hit);
      else if (verdict === "unreadable" || verdict === "unjudged") {
        unreadable += 1;
      } else if (verdict === undefined) candidates.push(hit);
    }
    return {
      stops: mergeStops(this.rows, matches, confirmed, this.placement),
      candidates,
      unreadable,
      partlyCounted: partlyCounted || confirmed.length > 0,
    };
  }

  /**
   * Rescan over the current rows and answer, keeping the active stop on the
   * same logical place, and publish without navigating - unless the rescan
   * completed a step into an older page (see {@link continueOlderWalk}).
   */
  private rescanPassively(): void {
    const navigate = this.rescanStops();
    this.publishMatchState({
      requestId: this.snapshot.requestId,
      query: this.snapshot.query,
      matchCase: this.snapshot.matchCase,
      navigate,
    });
  }

  private rescanStops(): boolean {
    const previous =
      this.activeStopIndex === null
        ? null
        : (this.stops.at(this.activeStopIndex) ?? null);
    this.applyScan({
      query: this.snapshot.query,
      matchCase: this.snapshot.matchCase,
    });
    if (!this.awaitsFirstStep) {
      this.activeStopIndex = nextActiveStopIndex(
        this.stops,
        this.rows,
        previous,
        this.activeStopIndex,
      );
    }
    if (this.pendingRead !== null) return this.settlePendingRead();
    return this.continueOlderWalk();
  }

  /**
   * Finishes a step back past the oldest loaded older hit once its page is
   * in: onto the hit just older than where the reader stood. Returns whether
   * that is a navigation.
   */
  private continueOlderWalk(): boolean {
    const awaiting = this.awaitingOlderPage;
    if (awaiting === null) return false;
    const answer = this.indexAnswer;
    if (answer.kind === "ready" && answer.loadingMore) return false;
    // The entry just older than where the reader stood: a stop, or a
    // candidate to read first - both under the step's generation, so neither
    // lands once the reader has moved.
    const entries = this.stepEntries();
    const older = entries.findLast(
      (entry) => entry.key < awaiting.olderThanKey,
    );
    if (older !== undefined) {
      this.awaitingOlderPage = null;
      return this.enterEntry(older, -1, awaiting.readerGeneration);
    }
    // Nothing older on this page. A step the reader has since left ends here.
    if (this.getReaderNavigationGeneration() !== awaiting.readerGeneration) {
      this.awaitingOlderPage = null;
      return false;
    }
    // The page held nothing older this scan can use: read on while the index
    // has more.
    if (this.olderPagesRemain()) {
      this.requestNextIndexPage();
      return false;
    }
    // The end of the walk: wrap to the newest match, like any find.
    this.awaitingOlderPage = null;
    const newest = entries.at(-1);
    if (newest === undefined) return false;
    return this.enterEntry(newest, -1, awaiting.readerGeneration);
  }

  /** The next target of an index stop's message not tried yet, if any. */
  private nextIndexTarget(
    recordId: string,
    attempted: ReadonlySet<string>,
  ): string | null {
    for (const stop of this.stops) {
      if (stop.kind !== "index" || stop.hit.messageId !== recordId) continue;
      return stop.hit.targets.find((target) => !attempted.has(target)) ?? null;
    }
    return null;
  }

  private olderPagesRemain(): boolean {
    const answer = this.indexAnswer;
    return (
      answer.kind === "ready" &&
      answer.search.query === this.snapshot.query &&
      answer.search.matchCase === this.snapshot.matchCase &&
      answer.more &&
      answer.pages < CHAT_FIND_INDEX_MAX_PAGES
    );
  }

  private requestNextIndexPage(): void {
    const answer = this.indexAnswer;
    if (answer.kind !== "ready") return;
    this.indexDemand.requestPages(answer.pages + 1);
  }

  /**
   * The bar draws the caveat itself only for a partial result; for a ready one
   * it reads "No matches" over text nobody has looked in yet. While the host
   * is still looking neither can be said. With nothing found the bar says it
   * is searching; beside a count it keeps the reading it gave the query
   * before, so typing does not switch it back and forth.
   */
  private publishedStatus(
    search: ChatFindSearch,
    coverageMessage: string | null,
  ): TileFindStateSnapshot["status"] {
    if (coverageMessage === null) return "ready";
    if (!this.awaitingIndex(search)) return "partial";
    if (this.stops.length === 0) return "searching";
    return this.snapshot.status === "partial" ? "partial" : "ready";
  }

  /** Whether the host has yet to answer `search`: asked, or about to be. */
  private awaitingIndex(search: ChatFindSearch): boolean {
    const answer = this.indexAnswer;
    return (
      answer.kind === "pending" ||
      (answer.kind === "ready" &&
        (answer.search.query !== search.query ||
          answer.search.matchCase !== search.matchCase))
    );
  }

  private publishedCoverage(search: ChatFindSearch): string | null {
    if (this.coverage === null) return null;
    if (this.pendingRead !== null) return CHAT_FIND_INDEX_CHECKING_MESSAGE;
    const unread = this.candidates.length + this.unreadable;
    const answer = this.indexAnswer;
    if (
      answer.kind !== "ready" ||
      answer.search.query !== search.query ||
      answer.search.matchCase !== search.matchCase
    ) {
      return this.coverage;
    }
    if (unread > 0) {
      return chatFindIndexCoverageMessage(unread, answer.more, answer.corpus);
    }
    // Over an index still arriving, a hit can be in a row not named yet.
    if (answer.more || this.partlyCounted || !this.placement.complete) {
      return this.coverage;
    }
    // The host looked to the chat's start and each message it named has been
    // read. How much of a bot conversation it looks in depends on its version,
    // which it does not say.
    return answer.corpus === "conversation"
      ? this.coverage
      : CHAT_FIND_INDEX_UNSEARCHED_MESSAGE;
  }

  private activeClientMatch(): ChatFindMatch | undefined {
    if (this.activeStopIndex === null) return undefined;
    const stop = this.stops.at(this.activeStopIndex);
    return stop?.kind === "client" ? stop.match : undefined;
  }

  private requestReveal(activeMatch: ChatFindMatch): void {
    this.paintScope = "unit";
    const matchKey = chatFindMatchKey(activeMatch);
    const generation = this.paintGeneration + 1;
    this.paintGeneration = generation;
    this.revealMatch({
      messageId: activeMatch.messageId,
      rowKey: activeMatch.rowKey,
      unitId: activeMatch.unitId,
      owningChain: activeMatch.owningChain,
      matchKey,
      paint: () => this.paintMatch(generation, matchKey, "unit", true),
      paintFallback: () =>
        this.paintMatch(generation, matchKey, "message", true),
    });
  }

  private requestReconcile(activeMatch: ChatFindMatch): void {
    this.reconcileMatch({
      messageId: activeMatch.messageId,
      rowKey: activeMatch.rowKey,
      unitId: activeMatch.unitId,
      owningChain: activeMatch.owningChain,
      matchKey: chatFindMatchKey(activeMatch),
    });
  }

  private requestHighlightPaint(): void {
    // A passive repaint replaces only the passive frame already queued. It
    // must not advance the generation: a navigation paint scheduled by the
    // reveal controller waits on the current generation, and it is the one
    // that scrolls the match into view. Bumping here dropped that paint
    // whenever a row re-measured between the reveal's two frames, which a
    // text hit hid behind the unit's own centering and a block hit did not.
    this.cancelPassivePaintFrame();
    const activeMatch = this.activeClientMatch();
    if (activeMatch === undefined) return;
    const matchKey = chatFindMatchKey(activeMatch);
    const generation = this.paintGeneration;
    this.paintFrameId = window.requestAnimationFrame(() => {
      this.paintFrameId = null;
      this.paintMatch(generation, matchKey, this.paintScope, false);
    });
  }

  private paintMatch(
    generation: number,
    matchKey: string,
    scope: "unit" | "message",
    scrollActiveIntoView: boolean,
  ): void {
    if (this.paintGeneration !== generation) return;
    const requestId = this.snapshot.requestId;
    const query = this.snapshot.query;
    const matchCase = this.snapshot.matchCase;
    if (query.length === 0) return;
    const currentMatch = this.activeClientMatch();
    if (
      currentMatch === undefined ||
      chatFindMatchKey(currentMatch) !== matchKey
    ) {
      return;
    }
    const unitRoot = this.getMountedUnitRoot(
      currentMatch.messageId,
      currentMatch.unitId,
    );
    // A fallback remains message-scoped until the unit anchor exists. Its
    // observer must repaint with the same scope/ordinal instead of clearing
    // a valid fallback merely because the unit is still unavailable.
    const messageScope = scope === "message" && unitRoot === null;
    const root = messageScope
      ? this.getMountedMessageRoot(currentMatch.messageId)
      : unitRoot;
    if (root === null) {
      this.observeMountedRoot(null);
      if (this.getMountedMessageRoot(currentMatch.messageId) !== null) {
        this.clearHighlight();
        if (this.snapshot.exactHighlight !== "pending") {
          this.snapshot = {
            ...this.snapshot,
            exactHighlight: "pending",
          };
          this.notify();
        }
      }
      return;
    }
    this.paintScope = messageScope ? "message" : "unit";
    this.observeMountedRoot(root);
    // The unit-scope root walks only the active unit, so the per-unit ordinal is
    // correct. The message-scope fallback root walks every unit in the message,
    // so it must use the message-wide ordinal - otherwise an earlier matching
    // unit steals the highlight.
    const activeOccurrence = messageScope
      ? currentMatch.occurrenceInMessage
      : currentMatch.occurrenceInUnit;
    const painted = this.highlighter.paint({
      root,
      query,
      matchCase,
      activeMatchIndex: activeOccurrence,
      scrollActiveIntoView,
    });
    if (this.snapshot.requestId !== requestId) return;
    if (!painted) {
      if (this.snapshot.exactHighlight !== "pending") {
        this.snapshot = {
          ...this.snapshot,
          exactHighlight: "pending",
        };
        this.notify();
      }
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      exactHighlight: "painted",
    };
    this.notify();
  }

  private observeMountedRoot(root: HTMLElement | null): void {
    if (this.observedRoot === root) return;
    this.mountedObserver.disconnect();
    this.observedRoot = root;
    if (root === null) return;
    this.mountedObserver.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [FIND_VISIBLE_ATTR],
    });
    // The list puts its rows back in reading order a while after a landing. A
    // moved row keeps its elements, but the move collapses the painted range.
    for (
      let ancestor = root.parentElement;
      ancestor !== null;
      ancestor = ancestor.parentElement
    ) {
      this.mountedObserver.observe(ancestor, { childList: true });
    }
  }

  /** Whether a change is inside the painted root, or took the root with it. */
  private disturbsPaintedRoot(record: MutationRecord): boolean {
    const root = this.observedRoot;
    if (root === null) return false;
    return (
      root.contains(record.target) ||
      Array.from(record.removedNodes).some((node) => node.contains(root))
    );
  }

  private clearHighlight(): void {
    this.paintScope = "unit";
    this.observeMountedRoot(null);
    this.highlighter.clear();
  }

  /** Invalidates every pending paint, navigation paints included. */
  private cancelScheduledPaint(): void {
    this.paintGeneration += 1;
    this.cancelPassivePaintFrame();
  }

  private cancelPassivePaintFrame(): void {
    if (this.paintFrameId === null) return;
    window.cancelAnimationFrame(this.paintFrameId);
    this.paintFrameId = null;
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }
}

function createChatFindSnapshot(args: {
  readonly requestId: number;
  readonly status: TileFindStateSnapshot["status"];
  readonly query: string;
  readonly matchCase: boolean;
  readonly current: number;
  readonly total: number;
  readonly coverageMessage: string | null;
  readonly activeUnitId: string | null;
  readonly exactHighlight: TileFindStateSnapshot["exactHighlight"];
}): TileFindStateSnapshot {
  return {
    requestId: args.requestId,
    status: args.status,
    capabilities: CHAT_FIND_CAPABILITIES,
    query: args.query,
    matchCase: args.matchCase,
    replaceText: "",
    current: args.current,
    total: args.total,
    coverageMessage: args.coverageMessage,
    errorMessage: null,
    activeUnitId: args.activeUnitId,
    exactHighlight: args.exactHighlight,
  };
}

function findMatches(input: {
  readonly rows: ReadonlyArray<ChatFindRow>;
  readonly query: string;
  readonly matchCase: boolean;
}): ReadonlyArray<ChatFindMatch> {
  const matches: ChatFindMatch[] = [];
  input.rows.forEach((row, rowIndex) => {
    let occurrenceInMessage = 0;
    row.units.forEach((unit, unitIndex) => {
      let occurrenceInUnit = 0;
      for (const match of findTextMatches(
        unit.text,
        input.query,
        input.matchCase,
      )) {
        const index = match.offset;
        const end = index + match.length;
        matches.push({
          messageId: row.messageId,
          rowKey: unit.rowKey ?? row.messageId,
          rowIndex,
          unitId: unit.unitId,
          unitIndex,
          start: index,
          end,
          occurrenceInUnit,
          occurrenceInMessage,
          // Context is sliced from the original-cased unit text so before/after
          // neighbours compare faithfully during reconciliation.
          contextBefore: unit.text.slice(
            Math.max(0, index - FIND_RECONCILE_CONTEXT_WINDOW),
            index,
          ),
          contextAfter: unit.text.slice(
            end,
            end + FIND_RECONCILE_CONTEXT_WINDOW,
          ),
          owningChain: unit.owningChain,
        });
        occurrenceInUnit += 1;
        occurrenceInMessage += 1;
      }
    });
  });
  return matches;
}

/**
 * Client matches and older index hits in one transcript-ordered list, by
 * skeleton ordinal: each row's own, each hit's from its placement.
 *
 * A row the skeleton has not placed yet (live, pending) keeps the position
 * of the row before it, so everything it holds stays after what precedes it.
 * Linear over rows and matches, both already in transcript order.
 */
function mergeStops(
  rows: ReadonlyArray<ChatFindRow>,
  matches: ReadonlyArray<ChatFindMatch>,
  older: ReadonlyArray<ChatFindOlderHit>,
  placement: ChatFindTranscriptPlacement,
): ReadonlyArray<ChatFindStop> {
  if (older.length === 0 && matches.length === 0) return EMPTY_STOPS;
  const stops: ChatFindStop[] = [];
  let olderIndex = 0;
  let matchIndex = 0;
  let rowKey = Number.NEGATIVE_INFINITY;
  rows.forEach((row, rowIndex) => {
    rowKey = Math.max(rowKey, placement.rowSortKey(row.messageId) ?? rowKey);
    for (
      let hit = older.at(olderIndex);
      hit !== undefined && hit.sortKey < rowKey;
      hit = older.at(olderIndex)
    ) {
      stops.push({ kind: "index", key: hit.sortKey, hit });
      olderIndex += 1;
    }
    for (
      let match = matches.at(matchIndex);
      match !== undefined && match.rowIndex === rowIndex;
      match = matches.at(matchIndex)
    ) {
      stops.push({ kind: "client", key: rowKey, match });
      matchIndex += 1;
    }
  });
  // Later than every loaded row: only when the tail itself is unhydrated.
  for (const hit of older.slice(olderIndex)) {
    stops.push({ kind: "index", key: hit.sortKey, hit });
  }
  return stops;
}

function rowRendersRecord(row: ChatFindRow, recordId: string): boolean {
  return row.messageId === recordId || row.recordIds.includes(recordId);
}

/** The first exact match in a record's rows, once the record is loaded. */
function firstClientStopForRecord(
  stops: ReadonlyArray<ChatFindStop>,
  rows: ReadonlyArray<ChatFindRow>,
  recordId: string,
): number {
  return stops.findIndex((stop) => {
    if (stop.kind !== "client") return false;
    const row = rows.at(stop.match.rowIndex);
    return row !== undefined && rowRendersRecord(row, recordId);
  });
}

/**
 * Re-anchor the active stop after a rescan: the same client occurrence (see
 * {@link sameMatchIndex}), or the same older message - and an older message
 * that has since HYDRATED is handed to the client scan, onto its first exact
 * match, because that is the same logical place.
 *
 * No selection stays no selection for older hits, but adopts a loaded match
 * the moment one exists: that is what a transcript that starts matching while
 * the bar is open always did.
 */
function nextActiveStopIndex(
  stops: ReadonlyArray<ChatFindStop>,
  rows: ReadonlyArray<ChatFindRow>,
  previous: ChatFindStop | null,
  fallbackIndex: number | null,
): number | null {
  if (stops.length === 0) return null;
  if (previous === null || fallbackIndex === null) {
    const firstClient = stops.findIndex((stop) => stop.kind === "client");
    return firstClient === -1 ? null : firstClient;
  }
  if (previous.kind === "index") {
    const sameHit = stops.findIndex(
      (stop) =>
        stop.kind === "index" && stop.hit.messageId === previous.hit.messageId,
    );
    if (sameHit !== -1) return sameHit;
    const handed = firstClientStopForRecord(
      stops,
      rows,
      previous.hit.messageId,
    );
    if (handed !== -1) return handed;
  } else {
    const clientStopIndexes: number[] = [];
    const clientMatches: ChatFindMatch[] = [];
    stops.forEach((stop, index) => {
      if (stop.kind !== "client") return;
      clientStopIndexes.push(index);
      clientMatches.push(stop.match);
    });
    const same = sameMatchIndex(clientMatches, previous.match);
    // Not `.at(same)`: -1 there is the LAST stop, not a miss.
    if (same !== -1) return clientStopIndexes[same];
  }
  return Math.min(fallbackIndex, stops.length - 1);
}

// Re-anchor the active match after a rescan. Streaming rebuilds the match set
// every keystroke/update, so the previously active occurrence must be tracked to
// the same logical spot without re-navigating. The catch: in a concatenated unit
// (subagent task+progress+result) a streamed insert that lands BEFORE the active
// occurrence shifts BOTH its per-unit ordinal (a query insert adds an earlier
// occurrence) AND its absolute offset, so neither alone is a stable identity.
// The occurrence's immediate neighbours are what stay put, so context wins before
// ordinal/offset fallbacks. Returns -1 when no match carries the identity.
function sameMatchIndex(
  matches: ReadonlyArray<ChatFindMatch>,
  previousActive: ChatFindMatch,
): number {
  // The identical DOM occurrence (unit text unchanged, or only edited
  // elsewhere): same unit and same span. Unambiguous, so take it first.
  const identicalIndex = matches.findIndex(
    (match) =>
      match.messageId === previousActive.messageId &&
      match.unitId === previousActive.unitId &&
      match.start === previousActive.start &&
      match.end === previousActive.end,
  );
  if (identicalIndex !== -1) return identicalIndex;
  // The occurrence whose surrounding text best survives a mid-unit insert.
  const contextual = bestContextMatchIndexInSameUnit(matches, previousActive);
  if (contextual !== -1) return contextual;
  // Context was uninformative (e.g. the query spans the whole unit). Fall back
  // to the prior ordinal identity, then to the nearest offset.
  const sameOrdinal = matches.findIndex(
    (match) =>
      match.messageId === previousActive.messageId &&
      match.unitId === previousActive.unitId &&
      match.occurrenceInUnit === previousActive.occurrenceInUnit,
  );
  if (sameOrdinal !== -1) return sameOrdinal;
  return nearestMatchIndexInSameUnit(matches, previousActive);
}

// Among the candidates in the previously active unit, pick the one whose
// before/after neighbours best overlap the previous active occurrence's
// neighbours. The score is the shared run lengths (suffix of `contextBefore`
// plus prefix of `contextAfter`); an insert that lands on only one side leaves
// the other side fully intact, so the true occurrence still outscores a
// freshly-inserted duplicate. Ties resolve toward the prior ordinal, then the
// nearest offset, for determinism. Returns -1 when nothing overlaps.
function bestContextMatchIndexInSameUnit(
  matches: ReadonlyArray<ChatFindMatch>,
  previousActive: ChatFindMatch,
): number {
  let bestIndex = -1;
  let bestScore = 0;
  let bestOrdinalDelta = 0;
  let bestStartDelta = 0;
  matches.forEach((match, index) => {
    if (match.messageId !== previousActive.messageId) return;
    if (match.unitId !== previousActive.unitId) return;
    const score =
      commonSuffixLength(match.contextBefore, previousActive.contextBefore) +
      commonPrefixLength(match.contextAfter, previousActive.contextAfter);
    if (score === 0) return;
    const ordinalDelta = Math.abs(
      match.occurrenceInUnit - previousActive.occurrenceInUnit,
    );
    const startDelta = Math.abs(match.start - previousActive.start);
    if (bestIndex === -1 || score > bestScore) {
      bestIndex = index;
      bestScore = score;
      bestOrdinalDelta = ordinalDelta;
      bestStartDelta = startDelta;
      return;
    }
    if (score < bestScore) return;
    if (
      ordinalDelta < bestOrdinalDelta ||
      (ordinalDelta === bestOrdinalDelta && startDelta < bestStartDelta)
    ) {
      bestIndex = index;
      bestOrdinalDelta = ordinalDelta;
      bestStartDelta = startDelta;
    }
  });
  return bestIndex;
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let length = 0;
  while (length < limit && left[length] === right[length]) length += 1;
  return length;
}

function commonSuffixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let length = 0;
  while (
    length < limit &&
    left[left.length - 1 - length] === right[right.length - 1 - length]
  ) {
    length += 1;
  }
  return length;
}

function chatFindMatchKey(match: ChatFindMatch): string {
  return `${match.messageId}:${match.unitId}:${match.occurrenceInUnit}`;
}

function nearestMatchIndexInSameUnit(
  matches: ReadonlyArray<ChatFindMatch>,
  previousActive: ChatFindMatch,
): number {
  return matches.reduce((bestIndex, match, index) => {
    if (match.messageId !== previousActive.messageId) return bestIndex;
    if (match.unitId !== previousActive.unitId) return bestIndex;
    if (bestIndex === -1) return index;
    const best = matches.at(bestIndex);
    if (best === undefined) return index;
    const bestDistance = Math.abs(best.start - previousActive.start);
    const candidateDistance = Math.abs(match.start - previousActive.start);
    return candidateDistance < bestDistance ? index : bestIndex;
  }, -1);
}
