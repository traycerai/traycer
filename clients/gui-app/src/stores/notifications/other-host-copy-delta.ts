import { useMemo } from "react";
import type { HostNotificationsCopyDeltaV19 } from "@traycer/protocol/host/notifications/contracts";
import type { HostCopyDeltaReading } from "@/hooks/notifications/use-host-notification-indicators-query";
import { isDroppedNotification } from "@/lib/notifications/dropped-notification-kinds";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  copyRowsUnderDelta,
  type CloudCopyRows,
} from "@/stores/notifications/host-copy-delta";
import { copyDeltaOfWire } from "@/stores/notifications/host-notifications-store";
import {
  EMPTY_INDICATOR_STATE_RESPONSE,
  mergeHostPendingForkIntoCloudIndicators,
  mergeIndicatorStateResponses,
  selectCloudNotificationIndicatorProjection,
  type CloudIndicatorRow,
  type NotificationIndicatorRecords,
  type RequestedIndicatorIds,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";

/**
 * One host's rows in the merged set, from its `indicatorState@1.3` answer:
 * the copy's rows from `hostId`'s origin under `delta`, plus every row of
 * `delta`, filed under `hostId` - the merge `host-copy-delta.ts` gives the
 * notification host's feed.
 *
 * Only that origin's copy rows are read: the delta speaks for that host's
 * origin alone, for the entities the read asked about. A delta row keeps its
 * local wire id and is keyed apart from every copy row, so it is never joined
 * to the copy by id; a copy instance of the same notification is already
 * among the ids the delta hides.
 */
export function otherHostMergedRows(
  copyRows: CloudCopyRows,
  hostId: string,
  delta: HostNotificationsCopyDeltaV19,
): Partial<Record<string, CloudIndicatorRow>> {
  const origin: Partial<Record<string, CloudCopyRows[string]>> = {};
  for (const [key, row] of Object.entries(copyRows)) {
    if (row !== undefined && row.originHostId === hostId) origin[key] = row;
  }
  const rows: Partial<Record<string, CloudIndicatorRow>> = {
    ...copyRowsUnderDelta(origin, copyDeltaOfWire(delta)),
  };
  for (const entry of delta.rows) {
    if (isDroppedNotification(entry, null)) continue;
    rows[otherHostRowKey(hostId, entry.id)] = {
      entryId: entry.id,
      originHostId: hostId,
      entry,
    };
  }
  return rows;
}

function otherHostRowKey(hostId: string, localId: string): string {
  return `other-host:${encodeURIComponent(hostId)}:${encodeURIComponent(localId)}`;
}

/**
 * `rows` with `hostId`'s origin replaced by its merged rows
 * (`otherHostMergedRows`), for a surface that projects its indicators from
 * rows itself.
 */
export function rowsWithOtherHostRows(
  rows: Readonly<Partial<Record<string, CloudIndicatorRow>>>,
  hostId: string,
  mergedRows: Readonly<Partial<Record<string, CloudIndicatorRow>>>,
): Partial<Record<string, CloudIndicatorRow>> {
  const replaced: Partial<Record<string, CloudIndicatorRow>> = {};
  for (const [key, row] of Object.entries(rows)) {
    if (row !== undefined && row.originHostId !== hostId) replaced[key] = row;
  }
  return { ...replaced, ...mergedRows };
}

/** What a mixed-mode surface reads of one host's answer against the copy. */
export interface OtherHostCopyDelta {
  /** The read reported the copy's version, so the answer gives
   * `pendingFork` alone, whether or not its delta has arrived. */
  readonly answersForkOnly: boolean;
  /** That host's merged rows while its delta for the reported version is
   * applied; `null` otherwise. */
  readonly mergedRows: Readonly<
    Partial<Record<string, CloudIndicatorRow>>
  > | null;
}

/**
 * One host's answer (`useHostNotificationIndicators`' `copy`) against this
 * client's copy, for a mixed-mode surface. The hook reports the copy's
 * version only to a host other than the notification host, so a reading
 * other than `released` is always that host's.
 */
export function useOtherHostCopyDelta(input: {
  readonly mixed: boolean;
  readonly hostId: string | null;
  readonly copy: HostCopyDeltaReading;
}): OtherHostCopyDelta {
  const copyRows = useCloudNotificationsStore((state) => state.rows);
  const { mixed, hostId, copy } = input;
  const delta = mixed && copy.kind === "delta" ? copy.delta : null;
  const mergedRows = useMemo(
    () =>
      delta === null || hostId === null
        ? null
        : otherHostMergedRows(copyRows, hostId, delta),
    [delta, hostId, copyRows],
  );
  return useMemo(
    () => ({ answersForkOnly: mixed && copy.kind !== "released", mergedRows }),
    [mixed, copy.kind, mergedRows],
  );
}

/**
 * Folds one host's copy delta into indicators a layer inherited.
 *
 * For the ids the answer was asked about, `hostId`'s bucket becomes the
 * projection of that host's merged rows, replacing whatever the copy alone
 * lit there; the aggregate for those ids is summed again over every origin's
 * bucket, so a row the delta hides lights nothing anywhere. `pendingFork`
 * then comes from the host's answer, its only flag that no row carries. Ids
 * the answer was not asked about keep what they inherited.
 */
export function mergeOtherHostDeltaIntoIndicators(input: {
  readonly inherited: SurfaceNotificationIndicators;
  readonly mergedRows: Readonly<Partial<Record<string, CloudIndicatorRow>>>;
  readonly hostAnswer: NotificationIndicatorRecords;
  readonly hostId: string;
  readonly requested: RequestedIndicatorIds;
}): SurfaceNotificationIndicators {
  const { inherited, hostId, requested } = input;
  const exact =
    selectCloudNotificationIndicatorProjection(
      input.mergedRows,
      requested.epicIds,
      requested.chatIds,
    ).byOriginHostId[hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE;
  const byOriginHostId: Record<string, NotificationIndicatorRecords> = {
    ...inherited.byOriginHostId,
    [hostId]: withRequestedFrom(
      inherited.byOriginHostId?.[hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE,
      exact,
      requested,
    ),
  };
  const summed = Object.values(
    byOriginHostId,
  ).reduce<NotificationIndicatorRecords>(
    (sum, bucket) =>
      mergeIndicatorStateResponses(sum, requestedRecords(bucket, requested)),
    EMPTY_INDICATOR_STATE_RESPONSE,
  );
  return mergeHostPendingForkIntoCloudIndicators(
    {
      ...withRequestedFrom(inherited, summed, requested),
      byOriginHostId,
    },
    input.hostAnswer,
    hostId,
  );
}

/** `base` with the requested ids' records taken from `source`, an id
 * `source` holds no record for left with none. */
function withRequestedFrom(
  base: NotificationIndicatorRecords,
  source: NotificationIndicatorRecords,
  requested: RequestedIndicatorIds,
): NotificationIndicatorRecords {
  return {
    epics: recordsWithIdsFrom(base.epics, source.epics, requested.epicIds),
    chats: recordsWithIdsFrom(base.chats, source.chats, requested.chatIds),
  };
}

function recordsWithIdsFrom(
  base: NotificationIndicatorRecords["epics"],
  source: NotificationIndicatorRecords["epics"],
  ids: ReadonlyArray<string>,
): NotificationIndicatorRecords["epics"] {
  const records = { ...base };
  for (const id of ids) {
    if (Object.hasOwn(source, id)) {
      records[id] = source[id];
    } else {
      delete records[id];
    }
  }
  return records;
}

function requestedRecords(
  bucket: NotificationIndicatorRecords,
  requested: RequestedIndicatorIds,
): NotificationIndicatorRecords {
  return withRequestedFrom(EMPTY_INDICATOR_STATE_RESPONSE, bucket, requested);
}
