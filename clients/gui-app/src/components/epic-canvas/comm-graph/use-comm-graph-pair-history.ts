import { use, useCallback, useEffect, useMemo, useState } from "react";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  CommGraphPairSourceContext,
  type CommGraphPairSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphPairShownCount,
  followCommGraphPairHistory,
  hasCommGraphPairOlder,
  isCommGraphPairHistoryPaused,
  isCommGraphPairHistoryWhole,
  openCommGraphPairHistory,
  trimCommGraphPairHistory,
  withCommGraphPairArrivals,
  withCommGraphPairAsked,
  withCommGraphPairFailure,
  withCommGraphPairPage,
  type CommGraphPairHistory,
} from "@/lib/comm-graph/comm-graph-pair-history";
import {
  isMessageOfCommGraphPair,
  type CommGraphPair,
} from "@/lib/comm-graph/comm-graph-pair-reader";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";
import {
  commGraphEventsAsOfCursor,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphIsShown,
  type CommGraphShownFeed,
} from "@/lib/comm-graph/comm-graph-transport";
import {
  useCommGraphCursor,
  useCommGraphJumps,
} from "@/stores/epics/comm-graph-timeline-store";

const NO_ROWS: ReadonlyArray<StretchRow> = [];

/** Rows drawn when a panel opens, and added as the reader nears either end. */
export const COMM_GRAPH_DRAWN_ROWS_STEP = 100;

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
  readonly feeds: string | null;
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
  const read = source?.read ?? null;
  const watch = source?.watch ?? null;
  const change = useCallback(
    (next: (history: CommGraphPairHistory) => CommGraphPairHistory | null) => {
      setLast((previous) =>
        previous.history === null || previous.feeds !== feeds
          ? previous
          : withHistory(previous, next(previous.history)),
      );
    },
    [feeds],
  );

  // Before the page is asked for: what comes from then on can be missing in it.
  const isReadAlong = history !== null;
  useEffect(() => {
    if (!isReadAlong || pair === null || watch === null) return;
    return watch((rows) => {
      if (rows === null) {
        change(() => null);
        return;
      }
      const arrived = rows.filter((row) => isMessageOfCommGraphPair(pair, row));
      if (arrived.length === 0) return;
      change((current) => withCommGraphPairArrivals(current, arrived));
    });
  }, [change, isReadAlong, pair, watch]);

  const reading = history?.reading ?? null;
  useEffect(() => {
    if (!isDisplayed || pair === null || read === null || reading === null) {
      return;
    }
    const abort = new AbortController();
    const settle: typeof change = (next) => {
      if (!abort.signal.aborted) change(next);
    };
    void read(pair, reading.before, abort.signal).then(
      (page) =>
        settle((current) => withCommGraphPairPage(current, reading, page)),
      () => settle((current) => withCommGraphPairFailure(current, reading)),
    );
    return () => abort.abort();
  }, [change, isDisplayed, pair, read, reading]);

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

  const mayHaveOlder = mayHaveOlderRows(source, history);
  const canLoad = mayHaveOlder && read !== null && pair !== null;
  const { hasFailed, isLoading, isPaused } = readStateOf(history);
  const loadsByScroll = canLoad && !hasFailed && !isLoading && !isPaused;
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

function readStateOf(history: CommGraphPairHistory | null): {
  readonly hasFailed: boolean;
  readonly isLoading: boolean;
  readonly isPaused: boolean;
} {
  if (history === null) {
    return { hasFailed: false, isLoading: false, isPaused: false };
  }
  const { failure, isOlderAsked } = history;
  return {
    hasFailed: failure !== "none",
    isLoading: failure === "retrying" || (isOlderAsked && failure === "none"),
    isPaused: isCommGraphPairHistoryPaused(history),
  };
}

/** Whether messages of the pair can exist from before those that are drawn. */
function mayHaveOlderRows(
  source: CommGraphPairSource | null,
  history: CommGraphPairHistory | null,
): boolean {
  if (source === null) return false;
  if (history === null) return hasCommGraphPairOlder(source.own);
  return history.span.from !== null || history.failure !== "none";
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
  return history === null && own.length === 0 && canOpen && source.read !== null
    ? openCommGraphPairHistory(source)
    : history;
}

/**
 * The older rows, and the graph's after them. If rows between the two cannot be
 * read, the graph's are left. The same object as `last` where nothing in the
 * list changes.
 */
function nextShown(
  last: PairList,
  history: CommGraphPairHistory | null,
  { own, position }: PairListInput,
): Pick<PairList, "events" | "parts"> {
  const whole =
    history !== null && isCommGraphPairHistoryWhole(history) ? history : null;
  if (history !== null && whole === null && history.failure === "none") {
    return shownWhileGapIsRead(last, history, position);
  }
  const older = whole === null ? NO_ROWS : whole.span.rows;
  const count = whole === null ? 0 : commGraphPairShownCount(whole);
  const { parts } = last;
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
