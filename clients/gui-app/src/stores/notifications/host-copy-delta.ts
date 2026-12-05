import { useStore } from "zustand";
import { useVisibleIndicatorStore } from "@/components/notifications/indicator-visibility-context";
import { useMemo } from "react";
import type { HostNotificationsCloudFeedRowV18 } from "@traycer/protocol/host/notifications/contracts";
import { useNotificationsServingHostIdWhen } from "@/hooks/host/use-notifications-serving-host-entry";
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
  cloudNotificationsStore,
  type CloudNotificationsState,
} from "@/stores/notifications/cloud-notifications-store";
import type { CloudIndicatorRow } from "@/stores/notifications/notification-indicator-state";
import {
  useHostNotificationsStore,
  hostNotificationsStore,
  type HostNotificationFeedEntry,
  type HostNotificationsCopyDelta,
  type HostOriginSlice,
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
 * Every host this client opens `feed.subscribe@1.9` to sends the delta for
 * its own origin: the notification host on its feed stream, and, while this
 * client's cloud lane does not serve, every other reachable host on a stream
 * opened for that alone (`HostOriginSlice`). Each slice is read by the same
 * rule (`hostPlaneReading`) and the accepted ones join into one merged set.
 *
 * The functions here take whatever copy rows and deltas they are given and
 * read no store. The hooks at the bottom bind them to the slices.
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
  const { counted } = input;
  const replaced: HostNotificationFeedEntry[] = [];
  const patched: HostNotificationFeedEntry[] = [];
  const switchedOffRows: HostNotificationFeedEntry[] = [];
  for (const row of Object.values(input.copyRows)) {
    if (row === undefined) continue;
    const kept = copyRowUnderDelta(row, input.delta);
    if (kept !== null && !counted[kept.entry.severity]) {
      switchedOffRows.push(kept.entry);
    }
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
  const switchedOff = entriesContribution(
    switchedOffRows,
    input.keep,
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

/**
 * Every applied delta's hides and patches as one join. The slices are
 * disjoint by origin - every row of a key originates on the host that sends
 * it - so the union is exact; a patch two of them name joins by MIN anyway.
 * The one delta itself when there is just one.
 */
export function joinCopyDeltas(
  deltas: ReadonlyArray<CopyDeltaJoin | null>,
): CopyDeltaJoin | null {
  const applied = deltas.filter(
    (delta): delta is CopyDeltaJoin => delta !== null,
  );
  if (applied.length === 0) return null;
  if (applied.length === 1) return applied[0];
  const hiddenIds = new Set<string>();
  const patches = new Map<string, CopyDeltaPatch>();
  for (const delta of applied) {
    for (const id of delta.hiddenIds) hiddenIds.add(id);
    for (const [entryId, patch] of delta.patches) {
      const prior = patches.get(entryId);
      patches.set(
        entryId,
        prior === undefined
          ? patch
          : {
              readAt: minMarker(prior.readAt, patch.readAt),
              resolvedAt: minMarker(prior.resolvedAt, patch.resolvedAt),
            },
      );
    }
  }
  return { hiddenIds, patches };
}

/**
 * How the merged set reads another origin's slice. The slice holds only a
 * delta's rows, never that host's whole-origin projection, so a report with
 * no accepted delta yet is `awaiting`, not the released empty partition.
 */
export function otherOriginReading(
  slice: Pick<HostOriginSlice, "copyReport" | "copyDelta">,
  currentCopyVersion: number | null,
): HostPlaneReading {
  return hostPlaneReading({
    copyReport: slice.copyReport,
    copyDelta: slice.copyDelta,
    currentCopyVersion,
    hostRowsEmpty: false,
  });
}

// ---------------------------------------------------------------------------
// The per-origin slices, bound to the functions above.

/** Another origin's slice as the merged set reads it. */
export interface OtherOriginPlane {
  readonly hostId: string;
  readonly reading: HostPlaneReading;
  /** The delta's rows, by that host's local wire ids. Listed and counted
   * only under an accepted delta (`reading === "delta"`). */
  readonly byId: Readonly<Record<string, HostNotificationFeedEntry>>;
}

export interface NotificationHostPlane {
  /** The notification host's reading. */
  readonly reading: HostPlaneReading;
  /** The copy as the list shows it: under every accepted delta, else the
   * copy itself. */
  readonly copyRows: CloudCopyRows;
  /** Every accepted delta's hides and patches (`joinCopyDeltas`): `null`
   * when none is accepted. */
  readonly appliedJoin: CopyDeltaJoin | null;
  /** The notification host's rows. */
  readonly hostById: Readonly<Record<string, HostNotificationFeedEntry>>;
  /** Every other origin with a slice, in host-id order. */
  readonly otherOrigins: ReadonlyArray<OtherOriginPlane>;
}

/** The planes from the two stores' state: one reading and one merge for the
 * notification host's slice and every other origin's. */
export function notificationHostPlaneOf(input: {
  readonly cloudRows: CloudCopyRows;
  readonly currentCopyVersion: number | null;
  readonly host: {
    readonly copyReport: number | null;
    readonly copyDelta: HostNotificationsCopyDelta | null;
    readonly byId: Readonly<Record<string, HostNotificationFeedEntry>>;
  };
  readonly otherOrigins: Readonly<Record<string, HostOriginSlice>>;
}): NotificationHostPlane {
  const reading = hostPlaneReadingOf(input.host, input.currentCopyVersion);
  const otherOrigins = Object.keys(input.otherOrigins)
    .sort()
    .map((hostId): OtherOriginPlane => {
      const slice = input.otherOrigins[hostId];
      return {
        hostId,
        reading: otherOriginReading(slice, input.currentCopyVersion),
        byId: slice.byId,
      };
    });
  const appliedJoin = joinCopyDeltas([
    reading === "delta" ? input.host.copyDelta : null,
    ...otherOrigins.map((plane) =>
      plane.reading === "delta"
        ? input.otherOrigins[plane.hostId].copyDelta
        : null,
    ),
  ]);
  return {
    reading,
    copyRows: copyRowsUnderDelta(input.cloudRows, appliedJoin),
    appliedJoin,
    hostById: input.host.byId,
    otherOrigins,
  };
}

export function useNotificationHostPlane(): NotificationHostPlane {
  return useNotificationHostPlaneWhen(true);
}

function useNotificationHostPlaneWhen(visible: boolean): NotificationHostPlane {
  const cloudStore = useVisibleIndicatorStore(cloudNotificationsStore, visible);
  const hostStore = useVisibleIndicatorStore(hostNotificationsStore, visible);
  const cloudRows = useStore(cloudStore, (state) => state.rows);
  const currentCopyVersion = useStore(cloudStore, (state) => state.copyVersion);
  const hostById = useStore(hostStore, (state) => state.byId);
  const copyDelta = useStore(hostStore, (state) => state.copyDelta);
  const copyReport = useStore(hostStore, (state) => state.copyReport);
  const otherOrigins = useStore(hostStore, (state) => state.otherOrigins);
  return useMemo(
    () =>
      notificationHostPlaneOf({
        cloudRows,
        currentCopyVersion,
        host: { copyReport, copyDelta, byId: hostById },
        otherOrigins,
      }),
    [
      cloudRows,
      hostById,
      copyDelta,
      copyReport,
      currentCopyVersion,
      otherOrigins,
    ],
  );
}

/**
 * Every accepted delta's join alone, for a reader of one copy row: the
 * same join `useNotificationHostPlane` applies, without subscribing to the
 * whole copy.
 */
export function useAppliedCopyDeltaJoin(): CopyDeltaJoin | null {
  const currentCopyVersion = useCloudNotificationsStore(
    (state) => state.copyVersion,
  );
  const copyDelta = useHostNotificationsStore((state) => state.copyDelta);
  const copyReport = useHostNotificationsStore((state) => state.copyReport);
  const hostRowsEmpty = useHostNotificationsStore(
    (state) => Object.keys(state.byId).length === 0,
  );
  const otherOrigins = useHostNotificationsStore((state) => state.otherOrigins);
  return useMemo(() => {
    const hostReading = hostPlaneReading({
      copyReport,
      copyDelta,
      currentCopyVersion,
      hostRowsEmpty,
    });
    return joinCopyDeltas([
      hostReading === "delta" ? copyDelta : null,
      ...Object.values(otherOrigins).map((slice) =>
        otherOriginReading(slice, currentCopyVersion) === "delta"
          ? slice.copyDelta
          : null,
      ),
    ]);
  }, [copyDelta, copyReport, currentCopyVersion, hostRowsEmpty, otherOrigins]);
}

const NO_ROWS: Readonly<Partial<Record<string, CloudIndicatorRow>>> = {};
const NO_HOST_IDS: ReadonlySet<string> = new Set();

/** The merged-set key of another origin's delta row: apart from every copy
 * row and from the notification host's rows. */
function otherOriginIndicatorKey(hostId: string, localId: string): string {
  return `origin:${encodeURIComponent(hostId)}:${encodeURIComponent(localId)}`;
}

/**
 * The rows the chat and task dots read in cloud mode: the copy as the list
 * shows it, plus every accepted delta's rows, each filed under the host that
 * served it.
 *
 * `forkOnlyHostIds` names every host whose plane is not `released` - the
 * notification host while its reading is `awaiting` or `delta`, and every
 * other origin with a slice that reported - and every host that has served
 * this client a delta since the lane stopped serving, whose slice or binding
 * has since gone (`deltaOriginIds`): the copy, not an older
 * whole-origin answer of that host, then stands for its origin, on the dots
 * as on the bell and the list. That host's own `indicatorState` answer then
 * gives `pendingFork` alone, and the rows here are the rest.
 *
 * `deltaRows` are the delta rows alone: facts each host attests now, while
 * the copy beside them is stale, so they can attest a surface without the
 * copy being taken as fresh.
 */
export function useCloudIndicatorRows(): CloudIndicatorRows {
  return useCloudIndicatorRowsWhenVisible(true);
}

interface CloudIndicatorRows {
  readonly rows: Readonly<Partial<Record<string, CloudIndicatorRow>>>;
  readonly deltaRows: Readonly<Partial<Record<string, CloudIndicatorRow>>>;
  readonly forkOnlyHostIds: ReadonlySet<string>;
}

export function useCloudIndicatorRowsWhenVisible(
  visible: boolean,
): CloudIndicatorRows {
  const plane = useNotificationHostPlaneWhen(visible);
  const servingHostId = useNotificationsServingHostIdWhen(visible);
  const hostStore = useVisibleIndicatorStore(hostNotificationsStore, visible);
  const deltaOriginIds = useStore(hostStore, (state) => state.deltaOriginIds);
  return useMemo(() => {
    const forkOnlyHostIds = new Set<string>(Object.keys(deltaOriginIds));
    const deltaRows: Partial<Record<string, CloudIndicatorRow>> = {};
    if (servingHostId !== null && plane.reading !== "released") {
      forkOnlyHostIds.add(servingHostId);
    }
    if (plane.reading === "delta" && servingHostId !== null) {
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
    }
    for (const origin of plane.otherOrigins) {
      if (origin.reading === "released") continue;
      forkOnlyHostIds.add(origin.hostId);
      if (origin.reading !== "delta") continue;
      for (const entry of Object.values(origin.byId)) {
        if (isDroppedNotification(entry, null)) continue;
        deltaRows[otherOriginIndicatorKey(origin.hostId, entry.id)] = {
          entryId: entry.id,
          originHostId: origin.hostId,
          entry,
        };
      }
    }
    if (Object.keys(deltaRows).length === 0) {
      return {
        rows: plane.copyRows,
        deltaRows: NO_ROWS,
        forkOnlyHostIds:
          forkOnlyHostIds.size === 0 ? NO_HOST_IDS : forkOnlyHostIds,
      };
    }
    return {
      rows: { ...plane.copyRows, ...deltaRows },
      deltaRows,
      forkOnlyHostIds,
    };
  }, [plane, servingHostId, deltaOriginIds]);
}
