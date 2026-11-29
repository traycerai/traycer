import { useMemo } from "react";
import type { HostNotificationsCloudFeedRowV18 } from "@traycer/protocol/host/notifications/contracts";
import { useNotificationsServingHostId } from "@/hooks/host/use-notifications-serving-host-entry";
import {
  isDroppedNotification,
  notificationSummaryContribution,
} from "@/lib/notifications/dropped-notification-kinds";
import {
  EVERY_SEVERITY_COUNTED,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";
import {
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
 * What the entries `keep` admits add to a count, one entry at a time, among
 * the kinds `severities` admits. Every row-derived count goes through here.
 */
export function entriesContribution(
  entries: Iterable<HostNotificationFeedEntry>,
  keep: (entry: HostNotificationFeedEntry) => boolean,
  severities: CountedNotificationSeverities,
): NotificationContribution {
  let unread = 0;
  let attention = 0;
  for (const entry of entries) {
    if (!keep(entry)) continue;
    const counted = notificationSummaryContribution(entry, severities);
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
 * What the merged set counts, among the kinds `counted` admits: the copy
 * under `delta`, plus `deltaEntries` (the delta's rows, filtered by the
 * caller as it lists them).
 *
 * With `copyBase` (the copy's own summary) the copy part is that summary
 * moved by each row the delta hides or patches, so unread rows the summary
 * holds and the rows leave out (kinds this client cannot render) still
 * count; `keep` then applies only to the rows the delta changes, and the
 * copy rows of a kind `counted` leaves out come off the summary. Without it
 * the copy part is counted from `copyRows` through `keep`.
 */
export function mergedCopyDeltaContribution(input: {
  readonly copyRows: CloudCopyRows;
  readonly copyBase: NotificationContribution | null;
  readonly delta: CopyDeltaJoin | null;
  readonly deltaEntries: Iterable<HostNotificationFeedEntry>;
  readonly keep: (entry: HostNotificationFeedEntry) => boolean;
  readonly counted: CountedNotificationSeverities;
}): NotificationContribution {
  const added = entriesContribution(
    input.deltaEntries,
    input.keep,
    input.counted,
  );
  if (input.copyBase === null) {
    const merged = copyRowsUnderDelta(input.copyRows, input.delta);
    const copy = entriesContribution(
      copyEntries(merged),
      input.keep,
      input.counted,
    );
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
  const before = entriesContribution(
    replaced,
    input.keep,
    EVERY_SEVERITY_COUNTED,
  );
  const after = entriesContribution(
    patched,
    input.keep,
    EVERY_SEVERITY_COUNTED,
  );
  const { counted } = input;
  const switchedOff = entriesContribution(
    copyEntries(copyRowsUnderDelta(input.copyRows, input.delta)),
    (entry) => input.keep(entry) && !counted[entry.severity],
    EVERY_SEVERITY_COUNTED,
  );
  return {
    unread: Math.max(
      0,
      input.copyBase.unread -
        before.unread +
        after.unread -
        switchedOff.unread +
        added.unread,
    ),
    attention: Math.max(
      0,
      input.copyBase.attention -
        before.attention +
        after.attention -
        switchedOff.attention +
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

/**
 * How a cloud-mode surface reads the notification host's rows beside the
 * copy:
 *
 * - `delta`: the host's rows are exactly a delta computed against the copy
 *   shown now - its version is both the one last reported and the copy's
 *   current one;
 * - `awaiting`: anything else that could be stale - a delta for another
 *   version (the copy moved on, or the lane came back and the report was
 *   withdrawn), or, after a report, a projection that still holds rows (the
 *   complete snapshot a stream opens with): none is listed or counted;
 * - `released`: nothing reported (an older host, no copy shown), or a
 *   reported stream whose host holds no rows - the empty partition a serving
 *   lane gets, exact either way: the host's projection exactly as released.
 *   A host row's id is its local wire id, never the copy's entry id, so
 *   nothing joins the two planes here.
 */
export type HostPlaneReading = "released" | "awaiting" | "delta";

export function hostPlaneReading(input: {
  /** The version the feed stream last reported (`copyReport`). */
  readonly copyReport: number | null;
  readonly copyDelta: HostNotificationsCopyDelta | null;
  /** The shown copy's version now (`CloudNotificationsState.copyVersion`). */
  readonly currentCopyVersion: number | null;
  readonly hostRowsEmpty: boolean;
}): HostPlaneReading {
  const { copyReport, copyDelta } = input;
  if (copyDelta !== null) {
    return copyReport !== null &&
      copyDelta.copyVersion === copyReport &&
      copyReport === input.currentCopyVersion
      ? "delta"
      : "awaiting";
  }
  if (copyReport === null || input.hostRowsEmpty) return "released";
  return "awaiting";
}

/**
 * The delta that acts on the copy: only an accepted one (`delta`). A frame
 * computed against another copy says nothing reliable about this one - its
 * `hiddenIds` may name a row the newer copy now holds as news.
 */
export function appliedCopyDeltaOf(
  host: {
    readonly copyReport: number | null;
    readonly copyDelta: HostNotificationsCopyDelta | null;
    readonly byId: Readonly<Record<string, HostNotificationFeedEntry>>;
  },
  currentCopyVersion: number | null,
): HostNotificationsCopyDelta | null {
  return hostPlaneReadingOf(host, currentCopyVersion) === "delta"
    ? host.copyDelta
    : null;
}

/** {@link hostPlaneReading} over the two stores' state. */
export function hostPlaneReadingOf(
  host: {
    readonly copyReport: number | null;
    readonly copyDelta: HostNotificationsCopyDelta | null;
    readonly byId: Readonly<Record<string, HostNotificationFeedEntry>>;
  },
  currentCopyVersion: number | null,
): HostPlaneReading {
  return hostPlaneReading({
    copyReport: host.copyReport,
    copyDelta: host.copyDelta,
    currentCopyVersion,
    hostRowsEmpty: Object.keys(host.byId).length === 0,
  });
}

/**
 * Whether the merged set takes the host plane's rows: every row of an
 * accepted delta (its `hiddenIds` already drop any copy instance), every row
 * as released, and none while awaiting.
 */
export function hostRowsInMergedSet(reading: HostPlaneReading): boolean {
  return reading !== "awaiting";
}

// ---------------------------------------------------------------------------
// The notification host's feed stream, bound to the functions above.

export interface NotificationHostPlane {
  readonly reading: HostPlaneReading;
  /** The copy as the list shows it: under the accepted delta, else the
   * copy itself. */
  readonly copyRows: CloudCopyRows;
  /** The delta acting on the copy (`appliedCopyDeltaOf`): `null` unless the
   * reading is `delta`. */
  readonly appliedDelta: HostNotificationsCopyDelta | null;
  readonly hostById: Readonly<Record<string, HostNotificationFeedEntry>>;
}

export function useNotificationHostPlane(): NotificationHostPlane {
  const cloudRows = useCloudNotificationsStore((state) => state.rows);
  const currentCopyVersion = useCloudNotificationsStore(
    (state) => state.copyVersion,
  );
  const hostById = useHostNotificationsStore((state) => state.byId);
  const copyDelta = useHostNotificationsStore((state) => state.copyDelta);
  const copyReport = useHostNotificationsStore((state) => state.copyReport);
  return useMemo(() => {
    const host = { copyReport, copyDelta, byId: hostById };
    const reading = hostPlaneReadingOf(host, currentCopyVersion);
    const appliedDelta = reading === "delta" ? copyDelta : null;
    return {
      reading,
      copyRows: copyRowsUnderDelta(cloudRows, appliedDelta),
      appliedDelta,
      hostById,
    };
  }, [cloudRows, hostById, copyDelta, copyReport, currentCopyVersion]);
}

const NO_ROWS: Readonly<Partial<Record<string, CloudIndicatorRow>>> = {};

/**
 * The rows the chat and task dots read in cloud mode: the copy as the list
 * shows it, plus, under a delta, every delta row, filed under the host that
 * served it. `hostAnswersForkOnly` holds while the host plane is not
 * `released`: the notification host's `indicatorState` answer then gives
 * `pendingFork` alone, and the rows here are the rest.
 *
 * `deltaRows` are the delta rows alone: facts the notification host attests
 * now, while the copy beside them is stale, so they can attest a surface
 * without the copy being taken as fresh.
 */
export function useCloudIndicatorRows(): {
  readonly rows: Readonly<Partial<Record<string, CloudIndicatorRow>>>;
  readonly deltaRows: Readonly<Partial<Record<string, CloudIndicatorRow>>>;
  readonly hostAnswersForkOnly: boolean;
} {
  const plane = useNotificationHostPlane();
  const servingHostId = useNotificationsServingHostId();
  return useMemo(() => {
    const hostAnswersForkOnly = plane.reading !== "released";
    if (plane.reading !== "delta" || servingHostId === null) {
      return { rows: plane.copyRows, deltaRows: NO_ROWS, hostAnswersForkOnly };
    }
    const deltaRows: Partial<Record<string, CloudIndicatorRow>> = {};
    for (const entry of Object.values(plane.hostById)) {
      if (isDroppedNotification(entry, null)) continue;
      // Host ids are local wire ids, a different space from the copy's
      // entry ids, so they are keyed apart.
      deltaRows[`host:${entry.id}`] = {
        entryId: entry.id,
        originHostId: servingHostId,
        entry,
      };
    }
    return {
      rows: { ...plane.copyRows, ...deltaRows },
      deltaRows,
      hostAnswersForkOnly,
    };
  }, [plane, servingHostId]);
}
