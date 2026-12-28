import { use, useCallback, useEffect, useMemo, useState } from "react";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  CommGraphPairSourceContext,
  type CommGraphPairSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphPairReadState,
  commGraphPairShownCount,
  followCommGraphPairHistory,
  hasCommGraphPairOlder,
  isCommGraphPairHistoryWhole,
  openCommGraphPairHistory,
  trimCommGraphPairHistory,
  withCommGraphPairArrivals,
  withCommGraphPairAsked,
  withCommGraphPairPages,
  type CommGraphPairHistory,
} from "@/lib/comm-graph/comm-graph-pair-history";
import {
  isMessageOfCommGraphPair,
  type CommGraphPair,
} from "@/lib/comm-graph/comm-graph-pair-reader";
import type { CommGraphRowWatcher } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";
import {
  commGraphEventsAsOfCursor,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphIsShown,
  type CommGraphShownFeed,
} from "@/lib/comm-graph/comm-graph-transport";
import { COMM_GRAPH_DRAWN_ROWS_STEP } from "@/lib/comm-graph/comm-graph-drawn-rows";
import {
  useCommGraphCursor,
  useCommGraphJumps,
} from "@/stores/epics/comm-graph-timeline-store";

const NO_ROWS: ReadonlyArray<StretchRow> = [];
const NOT_READ = { hasFailed: false, isLoading: false, isPaused: false };

/** Where the reader of a panel's list is. */
export interface CommGraphReaderSpot {
  readonly isAtNewest: boolean;
  /** Within a view's height of the oldest row there is. */
  readonly isNearOldest: boolean;
}

/** The older messages of a panel's list, which it reads by pages. */
export interface CommGraphOlderPages {
  /** `null` where none can be asked for. */
  readonly next: {
    readonly isLoading: boolean;
    readonly hasFailed: boolean;
    readonly load: () => void;
  } | null;
  readonly onReaderMoved: (spot: CommGraphReaderSpot) => void;
}

interface PairListInput {
  readonly source: CommGraphPairSource | null;
  /** The graph's rows of the pair. */
  readonly own: ReadonlyArray<CommGraphEvent>;
  readonly position: CommGraphTimeCursor | null;
  readonly jumps: number;
  readonly canOpen: boolean;
}

/** What the panel shows, and what that was made from. */
interface PairList {
  readonly feeds: CommGraphPairSource["feeds"] | null;
  readonly history: CommGraphPairHistory | null;
  /** The two parts of `events`; `null` while those are an earlier list's. */
  readonly parts: {
    /** The first `count` of these are drawn. */
    readonly older: ReadonlyArray<StretchRow>;
    readonly count: number;
    readonly own: ReadonlyArray<CommGraphEvent>;
  } | null;
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** The person's own moves of the play position that `own` followed. */
  readonly jumps: number;
  /** The reader went away from the newest row, and came back to it. */
  readonly isBack: boolean;
}

/**
 * The open pair's rows, with those from before the graph's part that the reader
 * has gone back to. Reading them moves neither the graph nor its position.
 *
 * It is for one pair for as long as it is mounted: a panel is keyed by its pair.
 */
export function useCommGraphPairHistory(input: {
  readonly epicId: string;
  readonly held: CommGraphShownFeed;
  /** `null` until a row of the pair has said who its two agents are. */
  readonly pair: CommGraphPair | null;
  /** The graph's rows of the pair. */
  readonly own: ReadonlyArray<CommGraphEvent>;
}): {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly mayHaveOlder: boolean;
  readonly olderPages: CommGraphOlderPages;
} {
  const { epicId, held, own, pair } = input;
  const source = use(CommGraphPairSourceContext);
  const paneVisible = usePaneVisible();
  const isDisplayed = useTabBodySelected() && paneVisible;
  const jumps = useCommGraphJumps(epicId);
  const isShown = commGraphIsShown(held, useCommGraphCursor(epicId));
  const [isAtNewest, setIsAtNewest] = useState(true);
  const [last, setLast] = useState<PairList>({
    feeds: null,
    history: null,
    parts: null,
    events: own,
    jumps,
    isBack: false,
  });
  const list = nextPairList(last, {
    source,
    own,
    position: held.position,
    jumps: isShown ? jumps : last.jumps,
    canOpen: pair !== null,
  });
  if (list !== last) setLast(list);

  const { feeds, history } = list;
  const change = useCallback<ChangeHistory>(
    (next) => {
      setLast((previous) =>
        previous.history === null || previous.feeds !== feeds
          ? previous
          : withHistory(previous, next(previous.history)),
      );
    },
    [feeds],
  );

  usePairReads({ change, history, isDisplayed, pair, source });

  const load = useCallback(() => {
    if (source === null) return;
    setLast((previous) => ({
      ...withHistory(
        previous,
        previous.history === null
          ? openCommGraphPairHistory(source)
          : withCommGraphPairAsked(previous.history),
      ),
      isBack: false,
    }));
  }, [source]);

  const { hasFailed, isLoading, isPaused } =
    history === null ? NOT_READ : commGraphPairReadState(history);
  const isUnsettled = hasFailed || isLoading || isPaused;
  const mayHaveOlder = isUnsettled || hasOlderRows(source, history);
  const canLoad = mayHaveOlder && pair !== null && canRead(source);
  const loadsByScroll = canLoad && !isUnsettled;
  const onReaderMoved = useCallback(
    (spot: CommGraphReaderSpot) => {
      if (spot.isAtNewest !== isAtNewest) {
        setIsAtNewest(spot.isAtNewest);
        setLast((previous) => ({ ...previous, isBack: spot.isAtNewest }));
      }
      if (loadsByScroll && spot.isNearOldest && !spot.isAtNewest) load();
    },
    [isAtNewest, load, loadsByScroll],
  );
  const olderPages = useMemo(
    (): CommGraphOlderPages => ({
      next: canLoad ? { isLoading, hasFailed, load } : null,
      onReaderMoved,
    }),
    [canLoad, hasFailed, isLoading, load, onReaderMoved],
  );
  return { events: list.events, mayHaveOlder, olderPages };
}

type ChangeHistory = (
  next: (history: CommGraphPairHistory) => CommGraphPairHistory | null,
) => void;

/** Reads the pages `history` asks for, and follows the feeds where it has read. */
function usePairReads(input: {
  readonly change: ChangeHistory;
  readonly history: CommGraphPairHistory | null;
  readonly isDisplayed: boolean;
  readonly pair: CommGraphPair | null;
  readonly source: CommGraphPairSource | null;
}): void {
  const { change, history, isDisplayed, pair, source } = input;
  const read = source?.read ?? null;
  const watch = source?.watch ?? null;
  const watchPair = useCallback(
    (watcher: CommGraphRowWatcher) => {
      if (pair === null || watch === null) return undefined;
      return watch((rows) => {
        const own = rows?.filter((row) => isMessageOfCommGraphPair(pair, row));
        if (own === undefined) watcher(null);
        else if (own.length > 0) watcher(own);
      });
    },
    [pair, watch],
  );

  const isReadAlong = history !== null;
  useEffect(() => {
    if (!isReadAlong) return;
    return watchPair((rows) =>
      change((current) =>
        rows === null ? null : withCommGraphPairArrivals(current, rows),
      ),
    );
  }, [change, isReadAlong, watchPair]);

  const reading = history?.reading ?? null;
  useEffect(() => {
    if (!isDisplayed || pair === null || read === null || reading === null) {
      return;
    }
    const abort = new AbortController();
    const settle: ChangeHistory = (next) => {
      if (!abort.signal.aborted) change(next);
    };
    // Before a page is asked for: it can lack what comes from then on.
    const arrivals: StretchRow[] = [];
    const stopWatching = watchPair((rows) => arrivals.push(...(rows ?? [])));
    const { before, feeds } = reading;
    void Promise.all(
      feeds.map((feed) =>
        read(pair, { feed, before }, abort.signal).then(
          (page) => [feed, page] as const,
          () => [feed, null] as const,
        ),
      ),
    ).then((pages) =>
      settle((current) =>
        withCommGraphPairPages(current, reading, new Map(pages), arrivals),
      ),
    );
    return () => {
      stopWatching?.();
      abort.abort();
    };
  }, [change, isDisplayed, pair, read, reading, watchPair]);
}

const canRead = (source: CommGraphPairSource | null): boolean =>
  source !== null && source.read !== null;

/** Whether messages of the pair can exist from before those that are read. */
function hasOlderRows(
  source: CommGraphPairSource | null,
  history: CommGraphPairHistory | null,
): boolean {
  return history === null
    ? source !== null && hasCommGraphPairOlder(source.own)
    : history.span.from !== null;
}

function withHistory(
  list: PairList,
  history: CommGraphPairHistory | null,
): PairList {
  return history === list.history ? list : { ...list, history };
}

/** The list for what the graph and the panel's own reads hold by now. */
function nextPairList(last: PairList, input: PairListInput): PairList {
  const { jumps, source } = input;
  const feeds = source?.feeds ?? null;
  const history = nextHistory(last, input);
  const shown = nextShown(last, history, input);
  return shown === last &&
    history === last.history &&
    feeds === last.feeds &&
    jumps === last.jumps
    ? last
    : {
        feeds,
        history,
        parts: shown.parts,
        events: shown.events,
        jumps,
        isBack: last.isBack,
      };
}

function nextHistory(
  last: PairList,
  { canOpen, jumps, own, source }: PairListInput,
): CommGraphPairHistory | null {
  if (source === null) return null;
  let history = last.feeds === source.feeds ? last.history : null;
  if (history !== null) history = followCommGraphPairHistory(history, source);
  // The person went where the reads have not come to, and the list opens there.
  if (
    history !== null &&
    jumps !== last.jumps &&
    !isCommGraphPairHistoryWhole(history)
  ) {
    history = null;
  }
  if (history !== null && last.isBack) {
    history = trimCommGraphPairHistory(
      history,
      COMM_GRAPH_DRAWN_ROWS_STEP - own.length,
    );
  }
  return history === null && own.length === 0 && canOpen && canRead(source)
    ? openCommGraphPairHistory(source)
    : history;
}

/**
 * The older rows, and the graph's after them. If what is missing between the two
 * is not being read, the graph's are left, until the two meet again. The same
 * object as `last` where nothing in the list changes.
 */
function nextShown(
  last: PairList,
  history: CommGraphPairHistory | null,
  { own, position }: PairListInput,
): Pick<PairList, "events" | "parts"> {
  const whole =
    history !== null && isCommGraphPairHistoryWhole(history) ? history : null;
  const { parts } = last;
  const isGapRead =
    history !== null && whole === null && history.reading !== null;
  if (isGapRead && parts?.count !== 0) {
    return shownWhileGapIsRead(last, history, position);
  }
  const older = whole === null ? NO_ROWS : whole.span.rows;
  const count = whole === null ? 0 : commGraphPairShownCount(whole);
  if (
    parts !== null &&
    parts.own === own &&
    parts.count === count &&
    (count === 0 || parts.older === older)
  ) {
    return last;
  }
  return {
    events: count === 0 ? own : [...older.slice(0, count), ...own],
    parts: { older, count, own },
  };
}

/**
 * The last list without a gap stays, up to the position drawn and without what
 * was deleted since.
 */
function shownWhileGapIsRead(
  last: PairList,
  history: CommGraphPairHistory,
  position: CommGraphTimeCursor | null,
): Pick<PairList, "events" | "parts"> {
  const kept = last.events.some(history.isDeleted)
    ? last.events.filter((row) => !history.isDeleted(row))
    : last.events;
  const events = commGraphEventsAsOfCursor(kept, position);
  return events === last.events && last.parts === null
    ? last
    : { events, parts: null };
}
