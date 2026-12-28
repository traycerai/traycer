import { use, useCallback, useEffect, useMemo, useState } from "react";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  CommGraphPairSourceContext,
  type CommGraphPairSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphPairRows } from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphPairHistoryEnd,
  commGraphPairHistoryRows,
  followCommGraphPairHistory,
  openCommGraphPairHistory,
  trimCommGraphPairHistory,
  withCommGraphPairPage,
  type CommGraphPairHistory,
  type IsOfCommGraphPair,
} from "@/lib/comm-graph/comm-graph-pair-history";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";

/** The older messages of a panel's list, which it reads by pages. */
export interface CommGraphOlderPages {
  /** `null` where none can be asked for. */
  readonly next: {
    readonly state: CommGraphPairHistory["state"];
    readonly load: () => void;
  } | null;
  /** Told as the reader leaves the newest end of the list, and is back at it. */
  readonly onReaderMoved: (isAtNewest: boolean) => void;
}

interface HistoryRead {
  /** The `scope` of the feed it was read from. */
  readonly scope: object;
  readonly history: CommGraphPairHistory;
}

const NO_ROWS: ReadonlyArray<StretchRow> = [];

/**
 * The open pair's rows, with those from before the graph's part that the reader
 * has gone back to. Reading them moves neither the graph nor its position.
 *
 * It is for one pair for as long as it is mounted: a panel is keyed by its pair.
 */
export function useCommGraphPairHistory(pair: CommGraphPairRows): {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly olderPages: CommGraphOlderPages;
} {
  const source = use(CommGraphPairSourceContext);
  const paneVisible = usePaneVisible();
  const isShown = useTabBodySelected() && paneVisible;
  const [isAtNewest, setIsAtNewest] = useState(true);
  const [last, setLast] = useState<HistoryRead | null>(null);
  const { isOfPair, one, other } = usePairEnds(pair);

  const current = nextRead(last, source, isOfPair, isAtNewest);
  if (current !== last) setLast(current);
  const history = current?.history ?? null;
  const team = source?.team ?? NO_ROWS;
  const read = source?.read ?? null;

  const asked = history?.state === "loading" ? history.from : null;
  useEffect(() => {
    if (!isShown || read === null || asked === null) return;
    if (one === null || other === null) return;
    const abort = new AbortController();
    const settle = (
      answered: (history: CommGraphPairHistory) => CommGraphPairHistory,
    ): void => {
      if (abort.signal.aborted) return;
      setLast((previous) =>
        previous?.history.state === "loading" && previous.history.from === asked
          ? { ...previous, history: answered(previous.history) }
          : previous,
      );
    };
    void read({ a: [one], b: [other] }, asked, abort.signal).then(
      (page) => {
        settle((waiting) => withCommGraphPairPage(waiting, page, isOfPair));
      },
      () => {
        settle((waiting) => ({ ...waiting, state: "failed" }));
      },
    );
    return () => abort.abort();
  }, [asked, isOfPair, isShown, one, other, read]);

  const load = useCallback(() => {
    if (source === null) return;
    setLast((previous) => {
      if (previous === null) {
        const history = openCommGraphPairHistory(source.own);
        return history === null ? null : { scope: source.scope, history };
      }
      return {
        ...previous,
        history: { ...previous.history, state: "loading" },
      };
    });
  }, [source]);
  const onReaderMoved = useCallback(
    (toNewest: boolean) => {
      if (toNewest === isAtNewest) return;
      setIsAtNewest(toNewest);
      if (!toNewest) return;
      setLast((previous) =>
        previous === null
          ? null
          : {
              ...previous,
              history: trimCommGraphPairHistory(
                previous.history,
                team,
                isOfPair,
              ),
            },
      );
    },
    [isAtNewest, isOfPair, team],
  );

  const older = useMemo(
    () =>
      history === null
        ? NO_ROWS
        : commGraphPairHistoryRows(history, team, isOfPair),
    [history, isOfPair, team],
  );
  const events = useMemo(
    () => (older.length === 0 ? pair.events : [...older, ...pair.events]),
    [older, pair.events],
  );
  const hasOlder =
    source !== null &&
    read !== null &&
    (history === null
      ? commGraphPairHistoryEnd(source.own) !== null
      : history.from !== null);
  const state = history?.state ?? "ready";
  const olderPages = useMemo(
    (): CommGraphOlderPages => ({
      next: hasOlder ? { state, load } : null,
      onReaderMoved,
    }),
    [hasOlder, load, onReaderMoved, state],
  );
  return { events, olderPages };
}

function nextRead(
  last: HistoryRead | null,
  source: CommGraphPairSource | null,
  isOfPair: IsOfCommGraphPair,
  isAtNewest: boolean,
): HistoryRead | null {
  if (last === null || source === null || last.scope !== source.scope) {
    return null;
  }
  const history = followCommGraphPairHistory({
    history: last.history,
    feeds: source,
    isOfPair,
    isAtNewest,
  });
  if (history === null) return null;
  return history === last.history ? last : { ...last, history };
}

/**
 * The pair's two agents as its messages name them. A pair's own ids can be the
 * graph's, which say more than an agent's: with one end in another task, the
 * task as well.
 */
function usePairEnds(pair: CommGraphPairRows): {
  readonly isOfPair: IsOfCommGraphPair;
  readonly one: string | null;
  readonly other: string | null;
} {
  const example = pair.events.at(0);
  const sender = example?.senderAgentId ?? null;
  const receiver = example?.receiverAgentId ?? null;
  const [one, other] =
    sender !== null && receiver !== null && sender > receiver
      ? [receiver, sender]
      : [sender, receiver];
  const peerEpicId = example?.peerEpicId ?? null;
  const isOfPair = useCallback(
    (event: CommGraphEvent) =>
      event.peerEpicId === peerEpicId &&
      ((event.senderAgentId === one && event.receiverAgentId === other) ||
        (event.senderAgentId === other && event.receiverAgentId === one)),
    [one, other, peerEpicId],
  );
  return { isOfPair, one, other };
}
