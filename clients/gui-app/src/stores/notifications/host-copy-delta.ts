import { useMemo } from "react";
import type { HostNotificationsCloudFeedRowV18 } from "@traycer/protocol/host/notifications/contracts";
import { useNotificationsServingHostId } from "@/hooks/host/use-notifications-serving-host-entry";
import {
  isDroppedNotification,
  notificationSummaryContribution,
} from "@/lib/notifications/dropped-notification-kinds";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
  type CloudNotificationsState,
} from "@/stores/notifications/cloud-notifications-store";
import type { CloudIndicatorRow } from "@/stores/notifications/notification-indicator-state";
import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
  type HostNotificationsCopyDelta,
} from "@/stores/notifications/host-notifications-store";

/**
 * The cloud copy and a host's copy delta as one row set
 * (`feed.subscribe@1.9`; the plan's "Client merge").
 *
 * While the reader's lane does not serve and it reported its copy's feed
 * version V, the host sends only what may differ from that copy:
 *
 * - `hiddenIds`: copy entry ids the copy must drop (cleared since, an older
 *   sibling of a newer head, or the copy's instance of a row the delta adds);
 * - `patches`: newer markers for rows the copy holds, by copy entry id;
 * - `rows`: rows the copy cannot hold, with the host's own (local wire) ids.
 *
 * The merged set is the copy less `hiddenIds`, each patched row's markers
 * joined by MIN (the server's `mergeMarkers`, so a marker both sides set
 * shows the value the cloud stores), plus every delta row, added with host
 * identity and never joined to the copy. A patch for an id the copy does not
 * hold is ignored: a patch never adds a row. Entries carry no `clearedAt`, so
 * a clear always arrives as a hide.
 *
 * The functions here take whatever copy rows and delta they are given - the
 * whole feed, or one origin's rows for one entity scope - and read no store.
 * The hooks at the bottom bind them to the notification host's feed stream.
 */

export type CloudCopyRows = CloudNotificationsState["rows"];

/** Newer set-once markers for one row the copy holds. */
export interface CopyDeltaPatch {
  readonly readAt: number | null;
  readonly resolvedAt: number | null;
}

/** The parts of a copy delta that act on the copy's own rows. */
export interface CopyDeltaJoin {
  readonly hiddenIds: ReadonlySet<string>;
  /** Keyed by the copy's `entryId`. */
  readonly patches: ReadonlyMap<string, CopyDeltaPatch>;
}

/** What one or more rows add to a count. */
export interface NotificationContribution {
  readonly unread: number;
  readonly attention: number;
}

/**
 * What the entries `keep` admits add to a count, one entry at a time. Every
 * row-derived count goes through here, so a filter on the entry (its
 * `severity`, its kind) is one predicate.
 */
export function entriesContribution(
  entries: Iterable<HostNotificationFeedEntry>,
  keep: (entry: HostNotificationFeedEntry) => boolean,
): NotificationContribution {
  let unread = 0;
  let attention = 0;
  for (const entry of entries) {
    if (!keep(entry)) continue;
    const counted = notificationSummaryContribution(entry);
    unread += counted.unread;
    attention += counted.attention;
  }
  return { unread, attention };
}

function minMarker(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return Math.min(left, right);
}

/**
 * The copy's entry with a patch's markers joined by MIN. Returns `entry`
 * itself when the patch moves nothing. `resolvedAt` joins only on a kind
 * that carries it.
 */
export function joinMarkerPatch(
  entry: HostNotificationFeedEntry,
  patch: CopyDeltaPatch,
): HostNotificationFeedEntry {
  const readAt = minMarker(entry.readAt, patch.readAt);
  if (!("resolvedAt" in entry)) {
    return readAt === entry.readAt ? entry : { ...entry, readAt };
  }
  const current = entry.resolvedAt ?? null;
  const resolvedAt = minMarker(current, patch.resolvedAt);
  if (readAt === entry.readAt && resolvedAt === current) return entry;
  return { ...entry, readAt, resolvedAt };
}

/** One copy row under a delta: `null` when hidden, patched when a patch
 * names it, else the row itself. */
export function copyRowUnderDelta(
  row: HostNotificationsCloudFeedRowV18,
  delta: CopyDeltaJoin | null,
): HostNotificationsCloudFeedRowV18 | null {
  if (delta === null) return row;
  if (delta.hiddenIds.has(row.entryId)) return null;
  const patch = delta.patches.get(row.entryId);
  if (patch === undefined) return row;
  const entry = joinMarkerPatch(row.entry, patch);
  return entry === row.entry ? row : { ...row, entry };
}

/** The copy rows under a delta (`copyRowUnderDelta` for each); the rows
 * object itself without one. */
export function copyRowsUnderDelta(
  copyRows: CloudCopyRows,
  delta: CopyDeltaJoin | null,
): CloudCopyRows {
  if (delta === null) return copyRows;
  const rows: Partial<Record<string, HostNotificationsCloudFeedRowV18>> = {};
  for (const [key, row] of Object.entries(copyRows)) {
    if (row === undefined) continue;
    const kept = copyRowUnderDelta(row, delta);
    if (kept !== null) rows[key] = kept;
  }
  return rows;
}

/**
 * What the merged set counts: the copy under `delta`, plus `deltaEntries`
 * (the delta's rows, filtered by the caller as it lists them).
 *
 * With `copyBase` (the copy's own summary) the copy part is that summary
 * moved by each row the delta hides or patches, so unread rows the summary
 * holds and the rows leave out (kinds this client cannot render) still
 * count; `keep` then applies only to the rows the delta changes. Without it
 * the copy part is counted from `copyRows` through `keep`.
 */
export function mergedCopyDeltaContribution(input: {
  readonly copyRows: CloudCopyRows;
  readonly copyBase: NotificationContribution | null;
  readonly delta: CopyDeltaJoin | null;
  readonly deltaEntries: Iterable<HostNotificationFeedEntry>;
  readonly keep: (entry: HostNotificationFeedEntry) => boolean;
}): NotificationContribution {
  const added = entriesContribution(input.deltaEntries, input.keep);
  if (input.copyBase === null) {
    const merged = copyRowsUnderDelta(input.copyRows, input.delta);
    const copy = entriesContribution(copyEntries(merged), input.keep);
    return {
      unread: copy.unread + added.unread,
      attention: copy.attention + added.attention,
    };
  }
  const replaced: HostNotificationFeedEntry[] = [];
  const patched: HostNotificationFeedEntry[] = [];
  for (const row of Object.values(input.copyRows)) {
    if (row === undefined) continue;
    const kept = copyRowUnderDelta(row, input.delta);
    if (kept === row) continue;
    replaced.push(row.entry);
    if (kept !== null) patched.push(kept.entry);
  }
  const before = entriesContribution(replaced, input.keep);
  const after = entriesContribution(patched, input.keep);
  return {
    unread: Math.max(
      0,
      input.copyBase.unread - before.unread + after.unread + added.unread,
    ),
    attention: Math.max(
      0,
      input.copyBase.attention -
        before.attention +
        after.attention +
        added.attention,
    ),
  };
}

function* copyEntries(
  rows: CloudCopyRows,
): Iterable<HostNotificationFeedEntry> {
  for (const row of Object.values(rows)) {
    if (row !== undefined) yield row.entry;
  }
}

/** Whether the copy rows hold the occurrence `entryId`. */
export function copyHoldsEntry(rows: CloudCopyRows, entryId: string): boolean {
  return rows[cloudNotificationFeedId(entryId)] !== undefined;
}

/**
 * How a cloud-mode surface reads the notification host's rows beside the
 * copy:
 *
 * - `released`: no copy version reported (an older host, a lane that
 *   serves, no copy): the host's projection as released, less the rows whose
 *   id the copy holds;
 * - `awaiting`: a copy version was reported and no delta for it has arrived:
 *   the host's rows are the previous frame's (for example the complete
 *   snapshot a stream opens with), so none is listed or counted;
 * - `delta`: the host's rows are exactly the delta's for the reported
 *   version.
 */
export type HostPlaneReading = "released" | "awaiting" | "delta";

export function hostPlaneReading(
  copyReport: number | null,
  copyDelta: HostNotificationsCopyDelta | null,
): HostPlaneReading {
  if (copyDelta !== null && copyDelta.copyVersion === copyReport) {
    return "delta";
  }
  if (copyReport !== null) return "awaiting";
  // The lane came back (or the report was withdrawn) before the host's
  // snapshot replaced the delta: the delta's rows are still exact.
  return copyDelta === null ? "released" : "delta";
}

/**
 * Whether a host entry is one the merged set takes from the host plane:
 * every entry of a delta, the entries the copy does not hold as released,
 * and none while awaiting.
 */
export function hostEntryInMergedSet(
  reading: HostPlaneReading,
  copyRows: CloudCopyRows,
  entry: HostNotificationFeedEntry,
): boolean {
  switch (reading) {
    case "delta":
      return true;
    case "awaiting":
      return false;
    case "released":
      return !copyHoldsEntry(copyRows, entry.id);
  }
}

// ---------------------------------------------------------------------------
// The notification host's feed stream, bound to the functions above.

export interface NotificationHostPlane {
  readonly reading: HostPlaneReading;
  /** The copy as the list shows it: under the host's delta when one is
   * applied, whether or not it is for the reported version - a hide or a
   * MIN-joined marker stays true of a newer copy. */
  readonly copyRows: CloudCopyRows;
  readonly copyDelta: HostNotificationsCopyDelta | null;
  readonly hostById: Readonly<Record<string, HostNotificationFeedEntry>>;
}

export function useNotificationHostPlane(): NotificationHostPlane {
  const cloudRows = useCloudNotificationsStore((state) => state.rows);
  const hostById = useHostNotificationsStore((state) => state.byId);
  const copyDelta = useHostNotificationsStore((state) => state.copyDelta);
  const copyReport = useHostNotificationsStore((state) => state.copyReport);
  return useMemo(
    () => ({
      reading: hostPlaneReading(copyReport, copyDelta),
      copyRows: copyRowsUnderDelta(cloudRows, copyDelta),
      copyDelta,
      hostById,
    }),
    [cloudRows, hostById, copyDelta, copyReport],
  );
}

/**
 * The rows the chat and task dots read in cloud mode: the copy as the list
 * shows it, plus, under a delta, every delta row, filed under the host that
 * served it. `hostAnswersForkOnly` holds while the notification host's
 * stream reported a copy version or applies a delta: its `indicatorState`
 * answer then gives `pendingFork` alone, and the rows here are the rest.
 */
export function useCloudIndicatorRows(): {
  readonly rows: Readonly<Partial<Record<string, CloudIndicatorRow>>>;
  readonly hostAnswersForkOnly: boolean;
} {
  const plane = useNotificationHostPlane();
  const servingHostId = useNotificationsServingHostId();
  return useMemo(() => {
    const hostAnswersForkOnly = plane.reading !== "released";
    if (plane.reading !== "delta" || servingHostId === null) {
      return { rows: plane.copyRows, hostAnswersForkOnly };
    }
    const rows: Partial<Record<string, CloudIndicatorRow>> = {
      ...plane.copyRows,
    };
    for (const entry of Object.values(plane.hostById)) {
      if (isDroppedNotification(entry, null)) continue;
      // Host ids are local wire ids, a different space from the copy's
      // entry ids, so they are keyed apart.
      rows[`host:${entry.id}`] = {
        entryId: entry.id,
        originHostId: servingHostId,
        entry,
      };
    }
    return { rows, hostAnswersForkOnly };
  }, [plane, servingHostId]);
}
