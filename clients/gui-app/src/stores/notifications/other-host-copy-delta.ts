import { useMemo } from "react";
import type { HostNotificationsCopyDeltaV19 } from "@traycer/protocol/host/notifications/contracts";
import type {
  HostCopyDeltaPart,
  HostCopyDeltaReading,
} from "@/hooks/notifications/use-host-notification-indicators-query";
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

type IndicatorRows = Partial<Record<string, CloudIndicatorRow>>;

/**
 * One host's rows in the merged set, from one `indicatorState@1.3` answer:
 * the copy's rows from `hostId`'s origin under `delta`, plus the delta's own
 * rows (`otherHostDeltaRows`) - the merge `host-copy-delta.ts` gives the
 * notification host's feed. Only that origin's copy rows are read: the delta
 * speaks for that host's origin alone, for the entities the read asked about.
 */
function otherHostMergedRows(
  copyRows: CloudCopyRows,
  hostId: string,
  delta: HostNotificationsCopyDeltaV19,
): IndicatorRows {
  const origin: Partial<Record<string, CloudCopyRows[string]>> = {};
  for (const [key, row] of Object.entries(copyRows)) {
    if (row !== undefined && row.originHostId === hostId) origin[key] = row;
  }
  return {
    ...copyRowsUnderDelta(origin, copyDeltaOfWire(delta)),
    ...otherHostDeltaRows(hostId, delta),
  };
}

/**
 * The rows of one delta alone, filed under `hostId`: what that host's answer
 * holds now, as against the copy rows beside them. A delta row keeps its
 * local wire id and is keyed apart from every copy row, so it is never joined
 * to the copy by id; a copy instance of the same notification is already
 * among the ids the delta hides.
 */
function otherHostDeltaRows(
  hostId: string,
  delta: HostNotificationsCopyDeltaV19,
): IndicatorRows {
  const rows: IndicatorRows = {};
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
 * `hostId`'s records for every entity the parts asked about, each read whole
 * from the first part that asked about it, from the rows `rowsOf` gives that
 * part. Two parts are two reads of the host, which can fall either side of a
 * change, so an entity's record never mixes them: a row one read still held
 * stays out of an entity another read answers for.
 */
function otherHostRecords(
  parts: ReadonlyArray<HostCopyDeltaPart>,
  hostId: string,
  rowsOf: (delta: HostNotificationsCopyDeltaV19) => IndicatorRows,
): NotificationIndicatorRecords {
  const epics: NotificationIndicatorRecords["epics"] = {};
  const chats: NotificationIndicatorRecords["chats"] = {};
  const answeredEpics = new Set<string>();
  const answeredChats = new Set<string>();
  for (const part of parts) {
    const epicIds = part.epicIds.filter((id) => !answeredEpics.has(id));
    const chatIds = part.chatIds.filter((id) => !answeredChats.has(id));
    if (epicIds.length === 0 && chatIds.length === 0) continue;
    const bucket =
      selectCloudNotificationIndicatorProjection(
        rowsOf(part.delta),
        epicIds,
        chatIds,
      ).byOriginHostId[hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE;
    takeRecords(epics, bucket.epics, epicIds, answeredEpics);
    takeRecords(chats, bucket.chats, chatIds, answeredChats);
  }
  return { epics, chats };
}

function takeRecords(
  into: NotificationIndicatorRecords["epics"],
  from: NotificationIndicatorRecords["epics"],
  ids: ReadonlyArray<string>,
  answered: Set<string>,
): void {
  for (const id of ids) {
    answered.add(id);
    if (Object.hasOwn(from, id)) into[id] = from[id];
  }
}

/** What a mixed-mode surface reads of one host's answer against the copy. */
export interface OtherHostCopyDelta {
  /** The read reported the copy's version, so the answer gives
   * `pendingFork` alone, whether or not its delta has arrived. */
  readonly answersForkOnly: boolean;
  /** That host's records from its merged rows, while its delta for the
   * reported version is applied; `null` otherwise. */
  readonly records: NotificationIndicatorRecords | null;
  /** What its fresh answer attests: its delta rows alone, filed under it.
   * A copy row the delta leaves alone is the copy's word, not the host's. */
  readonly attested: SurfaceNotificationIndicators | null;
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
  const parts = mixed && copy.kind === "delta" ? copy.parts : null;
  const records = useMemo(
    () =>
      parts === null || hostId === null
        ? null
        : otherHostRecords(parts, hostId, (delta) =>
            otherHostMergedRows(copyRows, hostId, delta),
          ),
    [parts, hostId, copyRows],
  );
  const attested = useMemo(() => {
    if (parts === null || hostId === null) return null;
    const attestedRecords = otherHostRecords(parts, hostId, (delta) =>
      otherHostDeltaRows(hostId, delta),
    );
    return {
      ...attestedRecords,
      byOriginHostId: { [hostId]: attestedRecords },
    };
  }, [parts, hostId]);
  return useMemo(
    () => ({
      answersForkOnly: mixed && copy.kind !== "released",
      records,
      attested,
    }),
    [mixed, copy.kind, records, attested],
  );
}

/**
 * `inherited` with `hostId`'s bucket, for the requested ids, replaced by
 * `records`: whatever the copy alone lit there goes, and the aggregate for
 * those ids is summed again over every origin's bucket, so a row the delta
 * hides lights nothing anywhere. Ids not requested keep what they inherited.
 */
export function withOtherHostRecords(input: {
  readonly inherited: SurfaceNotificationIndicators;
  readonly records: NotificationIndicatorRecords;
  readonly hostId: string;
  readonly requested: RequestedIndicatorIds;
}): SurfaceNotificationIndicators {
  const { inherited, hostId, requested } = input;
  const byOriginHostId: Record<string, NotificationIndicatorRecords> = {
    ...inherited.byOriginHostId,
    [hostId]: withRequestedFrom(
      inherited.byOriginHostId?.[hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE,
      input.records,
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
  return { ...withRequestedFrom(inherited, summed, requested), byOriginHostId };
}

/** {@link withOtherHostRecords}, then `pendingFork` from the host's answer:
 * its only flag that no row carries. */
export function mergeOtherHostDeltaIntoIndicators(input: {
  readonly inherited: SurfaceNotificationIndicators;
  readonly records: NotificationIndicatorRecords;
  readonly hostAnswer: NotificationIndicatorRecords;
  readonly hostId: string;
  readonly requested: RequestedIndicatorIds;
}): SurfaceNotificationIndicators {
  return mergeHostPendingForkIntoCloudIndicators(
    withOtherHostRecords(input),
    input.hostAnswer,
    input.hostId,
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
