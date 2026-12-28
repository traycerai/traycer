import { use, useCallback, useEffect, useMemo, useState } from "react";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
import {
  CommGraphDetailsContext,
  type CommGraphDetailsReader,
  type CommGraphDetailsSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

const MAX_DETAILS = 3_000;
type PanelEntries = ReadonlyMap<
  string,
  HostCommunicationGraphEventDetailsV10 | null
>;
const NO_ENTRIES: PanelEntries = new Map();

interface PanelDetails {
  readonly scope: object;
  readonly entries: PanelEntries;
}

interface DetailBatch {
  readonly scope: object;
  readonly read: CommGraphDetailsReader;
  readonly ids: ReadonlyArray<string>;
}

interface FailedBatch {
  readonly scope: object;
  readonly read: CommGraphDetailsReader;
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
  const source = use(CommGraphDetailsContext);
  const scope = source?.scope ?? null;
  const { entries, setDetails } = useScopedDetails(scope);
  const [batch, setBatch] = useState<DetailBatch | null>(null);
  const [failed, setFailed] = useState<FailedBatch | null>(null);
  const retry = useCallback(() => setFailed(null), []);
  const active = batch?.scope === scope && visible ? batch : null;
  const read = source?.read ?? null;
  const hasFailed = failed?.scope === scope && failed.read === read;
  const missing = useMemo(
    () =>
      rows.flatMap(({ eventId, detailsMissing }) =>
        !detailsMissing || eventId === undefined || entries.has(eventId)
          ? []
          : [eventId],
      ),
    [entries, rows],
  );

  if (failed !== null && failed.scope !== scope) setFailed(null);

  const wanted = nextBatch({
    active,
    source,
    visible,
    hasFailed,
    ids: missing,
  });
  if (wanted !== batch) setBatch(wanted);

  useEffect(() => {
    if (active === null) return;
    const abort = new AbortController();
    const { ids, read, scope } = active;
    void read(ids, abort.signal).then(
      (found) => {
        if (abort.signal.aborted) return;
        setDetails((previous) => {
          const kept = new Map(
            previous?.scope === scope ? previous.entries : NO_ENTRIES,
          );
          for (const id of ids) kept.set(id, found.get(id) ?? null);
          for (const id of kept.keys()) {
            if (kept.size <= MAX_DETAILS) break;
            kept.delete(id);
          }
          return { scope, entries: kept };
        });
        setBatch((previous) => (previous === active ? null : previous));
      },
      () => {
        if (abort.signal.aborted) return;
        setFailed({ scope, read });
        setBatch((previous) => (previous === active ? null : previous));
      },
    );
    return () => abort.abort();
  }, [active, setDetails]);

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
    retry: visible && hasFailed ? retry : null,
  };
}

/** Keep the batch under way as the visible rows or relay change. */
function nextBatch(input: {
  readonly active: DetailBatch | null;
  readonly source: CommGraphDetailsSource | null;
  readonly visible: boolean;
  readonly hasFailed: boolean;
  readonly ids: ReadonlyArray<string>;
}): DetailBatch | null {
  const { active, source, visible, hasFailed, ids } = input;
  if (
    active !== null ||
    !visible ||
    source === null ||
    source.read === null ||
    hasFailed ||
    ids.length === 0
  )
    return active;
  return { scope: source.scope, read: source.read, ids };
}

function useScopedDetails(scope: object | null) {
  const [details, setDetails] = useState<PanelDetails | null>(null);
  if (details !== null && details.scope !== scope) setDetails(null);
  return {
    entries: details?.scope === scope ? details.entries : NO_ENTRIES,
    setDetails,
  };
}
