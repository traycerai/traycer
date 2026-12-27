import { use, useCallback, useEffect, useMemo, useState } from "react";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
import {
  CommGraphDetailsContext,
  type CommGraphDetailsReader,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

const MAX_DETAILS = 3_000;
type PanelEntries = ReadonlyMap<
  string,
  HostCommunicationGraphEventDetailsV10 | null
>;
const NO_ENTRIES: PanelEntries = new Map();

interface PanelDetails {
  readonly read: CommGraphDetailsReader;
  readonly entries: PanelEntries;
}

interface FailedDetails {
  readonly read: CommGraphDetailsReader;
  readonly demand: string;
}

interface DetailsForPanel {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly retry: (() => void) | null;
}

/** The text and origin of the rows drawn in the open panel. */
export function useCommGraphPanelDetails(
  rows: ReadonlyArray<CommGraphEvent>,
  visible: boolean,
): DetailsForPanel {
  const read = use(CommGraphDetailsContext);
  const [details, setDetails] = useState<PanelDetails | null>(null);
  const [failure, setFailure] = useState<FailedDetails | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setFailure(null);
    setAttempt((previous) => previous + 1);
  }, []);
  const entries = details?.read === read ? details.entries : NO_ENTRIES;
  const demand = useMemo(
    () =>
      rows
        .flatMap(({ eventId, detailsMissing }) =>
          !detailsMissing || eventId === undefined || entries.has(eventId)
            ? []
            : [eventId],
        )
        .join(","),
    [entries, rows],
  );

  useEffect(() => {
    if (read === null || !visible || demand.length === 0) return;
    const abort = new AbortController();
    const ids = demand.split(",");
    void read(ids, abort.signal).then(
      (found) => {
        if (abort.signal.aborted) return;
        setDetails((previous) => {
          const entries = new Map(
            previous?.read === read ? previous.entries : NO_ENTRIES,
          );
          for (const id of ids) entries.set(id, found.get(id) ?? null);
          for (const id of entries.keys()) {
            if (entries.size <= MAX_DETAILS) break;
            entries.delete(id);
          }
          return { read, entries };
        });
      },
      () => {
        if (!abort.signal.aborted) setFailure({ read, demand });
      },
    );
    return () => abort.abort();
  }, [attempt, demand, read, visible]);

  const events = useMemo(() => {
    if (entries.size === 0) return rows;
    return rows.map((row) => {
      if (!row.detailsMissing || row.eventId === undefined) return row;
      const detail = entries.get(row.eventId);
      return detail ? { ...row, ...detail, detailsMissing: false } : row;
    });
  }, [entries, rows]);
  return {
    events,
    retry:
      visible && failure?.read === read && failure.demand === demand
        ? retry
        : null,
  };
}
