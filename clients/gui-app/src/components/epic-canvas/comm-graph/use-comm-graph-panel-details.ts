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
  const [batch, setBatch] = useState<DetailBatch | null>(null);
  const [failed, setFailed] = useState<MissingDetails | null>(null);
  const active = batch?.scope === scope && visible ? batch : null;
  const failures = failedIds(failed, source);
  const missing = useMemo(() => missingDetails(rows, entries), [entries, rows]);

  const retry = useCallback(() => {
    if (failed === null) return;
    const ids = new Set(failed.ids);
    for (const id of missing) ids.delete(id);
    setFailed(ids.size === 0 ? null : { ...failed, ids });
  }, [failed, missing]);

  const wanted = nextBatch({
    active,
    source,
    visible,
    ids:
      failures === null ? missing : missing.filter((id) => !failures.has(id)),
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
          return { scope, entries: kept };
        });
        setBatch((previous) => (previous === active ? null : previous));
      },
      () => {
        if (abort.signal.aborted) return;
        setFailed((previous) => ({
          scope,
          read,
          ids: new Set(
            previous?.scope === scope && previous.read === read
              ? [...previous.ids, ...ids]
              : ids,
          ),
        }));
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
    retry:
      visible && failures !== null && missing.some((id) => failures.has(id))
        ? retry
        : null,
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

/** Keep the batch under way as the visible rows or relay change. */
function nextBatch(input: {
  readonly active: DetailBatch | null;
  readonly source: CommGraphDetailsSource | null;
  readonly visible: boolean;
  readonly ids: ReadonlyArray<string>;
}): DetailBatch | null {
  const { active, source, visible, ids } = input;
  if (
    active !== null ||
    !visible ||
    source === null ||
    source.read === null ||
    ids.length === 0
  )
    return active;
  return { scope: source.scope, read: source.read, ids };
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
