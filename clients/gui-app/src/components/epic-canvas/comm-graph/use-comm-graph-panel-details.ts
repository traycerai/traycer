import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
import {
  CommGraphDetailsContext,
  type CommGraphDetailsReader,
  type CommGraphDetailsSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

const MAX_DETAILS = 3_000;
const MAX_READS_PER_RELAY = 2;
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
  readonly relayHostId: string;
  readonly read: CommGraphDetailsReader;
  readonly ids: ReadonlyArray<string>;
}

interface MissingDetails {
  readonly scope: object;
  readonly read: CommGraphDetailsReader;
  readonly ids: ReadonlySet<string>;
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
  const { entries, setDetails } = useScopedDetails(scope, rows);
  const [failed, setFailed] = useState<MissingDetails | null>(null);
  // A released slot can have work waiting even when no cache entry changes.
  const [finished, noteFinished] = useReducer((count: number) => count + 1, 0);
  const runs = useRef(new Map<AbortController, DetailBatch>());
  const missing = useMemo(
    () => new Set(missingDetails(rows, entries)),
    [entries, rows],
  );
  const failures = failedIds(failed, source);
  const retry = useCallback(() => setFailed(null), []);

  if (failed !== null) {
    const retained =
      failures === null ? [] : [...failures].filter((id) => missing.has(id));
    if (retained.length !== failed.ids.size) {
      setFailed(
        retained.length === 0 ? null : { ...failed, ids: new Set(retained) },
      );
    }
  }

  const finishBatch = useEffectEvent(
    (batch: DetailBatch, found: PanelEntries | null) => {
      noteFinished();
      if (scope !== batch.scope) return;
      const { scope: batchScope, read, ids } = batch;

      if (found !== null) {
        setDetails((previous) => {
          const kept = new Map(
            previous?.scope === batchScope ? previous.entries : NO_ENTRIES,
          );
          for (const id of ids) kept.set(id, found.get(id) ?? null);
          return { scope: batchScope, entries: kept };
        });
        return;
      }

      if (source?.read !== read) return;
      const needed = ids.filter((id) => missing.has(id));
      if (needed.length === 0) return;
      setFailed((previous) => ({
        scope: batchScope,
        read,
        ids: new Set(
          previous?.scope === batchScope && previous.read === read
            ? [...previous.ids, ...needed]
            : needed,
        ),
      }));
    },
  );

  useEffect(() => {
    const active = runs.current;
    return () => {
      for (const abort of active.keys()) abort.abort();
      active.clear();
    };
  }, []);

  useEffect(() => {
    const active = runs.current;
    const pending = new Set<string>();
    const read = source?.read;
    const relayHostId = source?.relayHostId ?? null;
    let readsForRelay = 0;
    for (const [abort, batch] of active) {
      if (
        !visible ||
        batch.scope !== scope ||
        !batch.ids.some((id) => missing.has(id))
      ) {
        abort.abort();
        active.delete(abort);
      } else {
        if (batch.relayHostId === relayHostId) readsForRelay += 1;
        for (const id of batch.ids) pending.add(id);
      }
    }
    if (
      !visible ||
      scope === null ||
      relayHostId === null ||
      !read ||
      readsForRelay >= MAX_READS_PER_RELAY
    )
      return;
    const ids = [...missing].filter(
      (id) => !pending.has(id) && !failures?.has(id),
    );
    if (ids.length === 0) return;

    const abort = new AbortController();
    const batch = { scope, relayHostId, read, ids };
    active.set(abort, batch);
    void read(ids, abort.signal).then(
      (found) => {
        if (active.delete(abort)) finishBatch(batch, found);
      },
      () => {
        if (active.delete(abort)) finishBatch(batch, null);
      },
    );
  }, [failures, finished, missing, scope, source, visible]);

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
    retry: visible && failures !== null ? retry : null,
  };
}

function failedIds(
  failed: MissingDetails | null,
  source: CommGraphDetailsSource | null,
): ReadonlySet<string> | null {
  return failed !== null &&
    failed.scope === source?.scope &&
    failed.read === source.read
    ? failed.ids
    : null;
}

function missingDetails(
  rows: ReadonlyArray<CommGraphEvent>,
  entries: PanelEntries,
): ReadonlyArray<string> {
  return rows.flatMap(({ eventId, detailsMissing }) =>
    !detailsMissing || eventId === undefined || entries.has(eventId)
      ? []
      : [eventId],
  );
}

function useScopedDetails(
  scope: object | null,
  rows: ReadonlyArray<CommGraphEvent>,
) {
  const [details, setDetails] = useState<PanelDetails | null>(null);
  if (details !== null && details.scope !== scope) setDetails(null);
  if (
    details !== null &&
    details.scope === scope &&
    details.entries.size > MAX_DETAILS
  ) {
    const shown = new Set(rows.map(({ eventId }) => eventId));
    const entries = new Map(details.entries);
    for (const id of entries.keys()) {
      if (entries.size <= MAX_DETAILS) break;
      if (!shown.has(id)) entries.delete(id);
    }
    if (entries.size < details.entries.size) setDetails({ scope, entries });
  }
  return {
    entries: details?.scope === scope ? details.entries : NO_ENTRIES,
    setDetails,
  };
}
