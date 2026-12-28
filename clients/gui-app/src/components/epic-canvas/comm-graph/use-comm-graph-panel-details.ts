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
  type CommGraphDetailsSource,
  type CommGraphTeamDetailsSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

const MAX_DETAILS = 3_000;
const MAX_READS_PER_RELAY = 2;
type Feed = string | null;
type DetailSource = CommGraphDetailsSource | CommGraphTeamDetailsSource;
type DetailReader = NonNullable<DetailSource["read"]>;
type PanelEntries = ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>;

interface DetailKey {
  readonly eventId: string;
  readonly feed: Feed;
  readonly key: string;
}

interface DetailBatch {
  readonly scope: object;
  readonly relayHostId: string;
  readonly read: DetailReader;
  readonly keys: ReadonlyArray<DetailKey>;
}

interface DetailEntry {
  readonly feed: Feed;
  readonly scope: object;
  readonly detail: HostCommunicationGraphEventDetailsV10 | null;
}

interface DetailFailure {
  readonly scope: object;
  readonly read: DetailReader;
}

interface DetailsForPanel {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly retry: (() => void) | null;
}

function detailKey(row: CommGraphEvent): DetailKey | null {
  if (!row.detailsMissing || row.eventId === undefined) return null;
  const { eventId } = row;
  const feed = row.environmentId ?? null;
  return { feed, eventId, key: JSON.stringify([feed, eventId]) };
}

function sourceOf(
  source: CommGraphDetailsSource | null,
  feed: Feed,
): DetailSource | null {
  return feed === null ? source : (source?.teams ?? null);
}

/** The text and origin of the rows drawn in the open panel. */
export function useCommGraphPanelDetails(
  rows: ReadonlyArray<CommGraphEvent>,
  visible: boolean,
): DetailsForPanel {
  const source = use(CommGraphDetailsContext);
  const [entries, setEntries] = useState<ReadonlyMap<string, DetailEntry>>(
    () => new Map(),
  );
  const [failed, setFailed] = useState<ReadonlyMap<string, DetailFailure>>(
    () => new Map(),
  );
  const [finished, noteFinished] = useReducer((count: number) => count + 1, 0);
  const runs = useRef(new Map<AbortController, DetailBatch>());
  const wanted = useMemo(
    () => rows.flatMap((row) => detailKey(row) ?? []),
    [rows],
  );
  const missing = useMemo(() => {
    const result = new Map<string, DetailKey>();
    for (const row of wanted) {
      if (
        entries.get(row.key)?.scope !== sourceOf(source, row.feed)?.scope ||
        !entries.has(row.key)
      ) {
        result.set(row.key, row);
      }
    }
    return result;
  }, [entries, source, wanted]);
  const failures = useMemo(() => {
    const result = new Map<string, DetailFailure>();
    for (const [key, failure] of failed) {
      const row = missing.get(key);
      if (row === undefined) continue;
      const current = sourceOf(source, row.feed);
      if (current?.scope === failure.scope && current.read === failure.read)
        result.set(key, failure);
    }
    return result;
  }, [failed, missing, source]);
  if (failures.size !== failed.size) setFailed(failures);

  const kept = keptEntries(entries, source, wanted);
  if (kept !== entries) setEntries(kept);
  const retry = useCallback(() => setFailed(new Map()), []);

  const finishBatch = useEffectEvent(
    (batch: DetailBatch, found: PanelEntries | null) => {
      noteFinished();
      const { scope, read, keys } = batch;
      const current = sourceOf(source, keys[0].feed);
      if (current?.scope !== scope) return;
      if (found !== null) {
        setEntries((previous) => {
          const next = new Map(previous);
          for (const { key, eventId, feed } of keys)
            next.set(key, { scope, feed, detail: found.get(eventId) ?? null });
          return next;
        });
      } else if (current.read === read) {
        setFailed((previous) => {
          const next = new Map(previous);
          for (const { key } of keys) {
            if (missing.has(key)) next.set(key, { scope, read });
          }
          return next;
        });
      }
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
    const readsByRelay = new Map<string, number>();
    for (const [abort, batch] of active) {
      if (
        !visible ||
        batch.scope !== sourceOf(source, batch.keys[0].feed)?.scope ||
        !batch.keys.some(({ key }) => missing.has(key))
      ) {
        abort.abort();
        active.delete(abort);
      } else {
        readsByRelay.set(
          batch.relayHostId,
          (readsByRelay.get(batch.relayHostId) ?? 0) + 1,
        );
        for (const { key } of batch.keys) pending.add(key);
      }
    }
    if (!visible) return;
    for (const [feed, keys] of waitingByFeed(missing, pending, failures)) {
      const current = sourceOf(source, feed);
      if (
        current === null ||
        current.relayHostId === null ||
        current.read === null
      )
        continue;
      const { scope, relayHostId, read } = current;
      const count = readsByRelay.get(relayHostId) ?? 0;
      if (count >= MAX_READS_PER_RELAY) continue;
      const abort = new AbortController();
      const batch = { scope, relayHostId, read, keys };
      readsByRelay.set(relayHostId, count + 1);
      active.set(abort, batch);
      void readBatch(source, feed, keys, abort.signal).then(
        (found) => {
          if (active.delete(abort)) finishBatch(batch, found);
        },
        () => {
          if (active.delete(abort)) finishBatch(batch, null);
        },
      );
    }
  }, [failures, finished, missing, source, visible]);

  const events = useMemo(() => {
    if (kept.size === 0) return rows;
    return rows.map((row) => {
      const key = detailKey(row);
      const detail = key === null ? null : kept.get(key.key)?.detail;
      return detail ? { ...row, ...detail, detailsMissing: false } : row;
    });
  }, [kept, rows]);
  return {
    events,
    retry: visible && failures.size > 0 ? retry : null,
  };
}

function waitingByFeed(
  missing: ReadonlyMap<string, DetailKey>,
  pending: ReadonlySet<string>,
  failed: ReadonlyMap<string, DetailFailure>,
): ReadonlyMap<Feed, DetailKey[]> {
  const waiting = new Map<Feed, DetailKey[]>();
  for (const [key, row] of missing) {
    if (pending.has(key) || failed.has(key)) continue;
    const group = waiting.get(row.feed) ?? [];
    group.push(row);
    waiting.set(row.feed, group);
  }
  return waiting;
}

async function readBatch(
  source: CommGraphDetailsSource | null,
  feed: Feed,
  keys: ReadonlyArray<DetailKey>,
  signal: AbortSignal,
): Promise<PanelEntries> {
  const ids = keys.map(({ eventId }) => eventId);
  const found =
    feed === null
      ? source?.read?.(ids, signal)
      : source?.teams?.read?.(feed, ids, signal);
  if (found === undefined) throw new Error("No reader for message text");
  return found;
}

function keptEntries(
  entries: ReadonlyMap<string, DetailEntry>,
  source: CommGraphDetailsSource | null,
  wanted: ReadonlyArray<DetailKey>,
): ReadonlyMap<string, DetailEntry> {
  const visible =
    entries.size > MAX_DETAILS ? new Set(wanted.map(({ key }) => key)) : null;
  let next: Map<string, DetailEntry> | null = null;
  for (const [key, entry] of entries) {
    if (
      entry.scope !== sourceOf(source, entry.feed)?.scope ||
      (visible !== null &&
        (next ?? entries).size > MAX_DETAILS &&
        !visible.has(key))
    ) {
      next ??= new Map(entries);
      next.delete(key);
    }
  }
  return next ?? entries;
}
