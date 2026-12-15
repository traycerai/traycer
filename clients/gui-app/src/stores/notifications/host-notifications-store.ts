import { replaceEqualDeep } from "@tanstack/react-query";
import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import { create } from "zustand";
import {
  isMethodIncompatibleClose,
  type IStreamSession,
  type StreamCloseReason,
  type StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR,
  hostNotificationsFeedSubscribeV15,
  hostNotificationsSubscribeClientFrameSchema,
  hostNotificationsSubscribeClientFrameSchemaV15,
  hostNotificationsSubscribeClientFrameSchemaV19,
  hostNotificationsSubscribeServerFrameSchemaV111,
  type HostNotificationCloudEntryV210,
  type HostNotificationsCloudLanePresenceV19,
  type HostNotificationsAttentionCursor,
  type HostNotificationsChronologicalCursor,
  type HostNotificationsSubscribeClientFrameV15,
  type HostNotificationsSubscribeClientFrameV19,
  type HostNotificationsSubscribeOpenRequestV19,
  type HostNotificationsSubscribeServerFrameV111,
  type HostNotificationsSummaryV110,
} from "@traycer/protocol/host/notifications/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  readHostNotificationPresenceFrame,
  subscribeHostNotificationPresence,
  type HostNotificationPresenceFrame,
} from "@/lib/notifications/notification-presence";
import {
  isReopenableHostStreamClose,
  type HostReconnectEngine,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { compareFeedIdAscending } from "@/lib/notifications/notification-lifecycle";
import { notificationSummaryContribution } from "@/lib/notifications/dropped-notification-kinds";
import { EVERY_SEVERITY_COUNTED } from "@/lib/notifications/notification-count-gate";

/** A negotiated method version, as the stream client reports it. */
interface SchemaVersionLike {
  readonly major: number;
  readonly minor: number;
}

export const HOST_NOTIFICATIONS_INITIAL_ATTENTION_LIMIT = 50;
export const HOST_NOTIFICATIONS_INITIAL_RECENT_LIMIT = 50;

/**
 * The host expires presence records after a short TTL (15s at the time of
 * writing) so a dead window can't suppress deliveries forever. A change-driven
 * presence send alone therefore goes stale whenever the user simply stays on
 * one tab — exactly the case suppression exists for — so while the stream is
 * open and the window is focused on an entity, the stream re-sends the current
 * presence on this cadence, comfortably inside that TTL.
 */
export const HOST_NOTIFICATIONS_PRESENCE_HEARTBEAT_MS = 5_000;

/**
 * The feed parses against the NEWEST frame union (`@1.10`), not a released
 * one. Stream versions negotiate to `min(client, host)` per method, so a GUI
 * built from this protocol tree lands on `@1.10` against a host built from it
 * too - and parsing those frames with an older schema would reject any row of
 * a kind that union added (hook removals at `@1.7`, environments at `@1.6`,
 * secrets at `@1.4`), which this store treats as connection corruption and
 * answers with a reconnect into a snapshot carrying the same row, and would
 * strip the summary's per-kind counts (`@1.10`). Against an older host the
 * negotiated version drops back, and every older minor's frames are strict
 * subsets of this union and still parse.
 */
export type HostNotificationFeedEntry = HostNotificationCloudEntryV210;

export type HostNotificationsFeedFrame = Extract<
  HostNotificationsSubscribeServerFrameV111,
  | { readonly kind: "snapshot" }
  | { readonly kind: "partitionSnapshot" }
  | { readonly kind: "upserted" }
  | { readonly kind: "readStateChanged" }
  | { readonly kind: "removed" }
  | { readonly kind: "cleared" }
  | { readonly kind: "copyDelta" }
>;

/** The `copyDelta` frame at the head, whose rows know every kind. */
type HostNotificationsCopyDeltaFrame = Extract<
  HostNotificationsFeedFrame,
  { readonly kind: "copyDelta" }
>;

/**
 * What a `copyDelta` frame leaves beside the rows (`feed.subscribe@1.9`):
 * while the reader's cloud lane does not serve and it reported its copy's
 * feed version, the host sends only what may differ from that copy. `byId`
 * then holds exactly the delta's `rows` - rows the copy cannot hold, by their
 * local wire ids - and the copy ids it hides or patches stay here. The merged
 * set is in `host-copy-delta.ts`.
 */
export interface HostNotificationsCopyDelta {
  /** Copy entry ids the copy must not show. */
  readonly hiddenIds: ReadonlySet<string>;
  /** Newer markers for rows the copy holds, by copy entry id. */
  readonly patches: ReadonlyMap<
    string,
    { readonly readAt: number | null; readonly resolvedAt: number | null }
  >;
  /** The copy's feed version the delta was computed against. */
  readonly copyVersion: number;
}

/** A wire copy delta's hides and patches as the store holds them. */
function copyDeltaOfWire(
  wire: Pick<
    HostNotificationsCopyDeltaFrame,
    "hiddenIds" | "patches" | "copyVersion"
  >,
): HostNotificationsCopyDelta {
  return {
    hiddenIds: new Set(wire.hiddenIds),
    patches: new Map(
      wire.patches.map((patch) => [
        patch.entryId,
        { readAt: patch.readAt, resolvedAt: patch.resolvedAt },
      ]),
    ),
    copyVersion: wire.copyVersion,
  };
}

/**
 * What this client last told one host's feed stream about its cloud lane
 * (`cloudLanePresence`, `feed.subscribe@1.9`).
 */
export interface HostCopyReport {
  /**
   * The copy version a delta from that host must carry before its rows
   * count: the version reported while the report did not say the lane
   * serves. `null` when nothing was reported, the lane serves, or the host
   * is older.
   */
  readonly copyReport: number | null;
  /**
   * The report said `serving: false` with a copy version. The host then
   * serves that stream the copy delta and leaves it out of its per-user lane
   * answer (`CloudLanePresence.servesUser`), so the `home: "local"` arms of
   * this client's own unary calls to it no longer follow this client's lane:
   * a bulk write that must reach the whole origin while the lane is down
   * leaves `home` out instead. A `serving: null` report (the host's own
   * relay is the lane) stays in that answer and keeps `home: "local"`.
   */
  readonly deltaReader: boolean;
}

const NO_COPY_REPORT: HostCopyReport = {
  copyReport: null,
  deltaReader: false,
};

/**
 * One origin's copy delta as this client holds it (`feed.subscribe@1.9`): a
 * host other than the notification host, opened while this client's cloud
 * lane does not serve, for its own origin's rows alone.
 *
 * The notification host's slice is the store's top-level `byId`,
 * `copyDelta`, `copyReport` and `deltaReader`, which its snapshots and pagers
 * write as well; every reader of the merged set takes both through the one
 * reading and merge in `host-copy-delta.ts`. Another origin's `byId` only
 * ever holds a delta's `rows`: its stream applies no other frame.
 */
export interface HostOriginSlice {
  readonly byId: Readonly<Record<string, HostNotificationFeedEntry>>;
  readonly copyDelta: HostNotificationsCopyDelta | null;
  /** See {@link HostCopyReport.copyReport}. */
  readonly copyReport: number | null;
  /** Taken from the store-wide `originEpoch` by every delta, so it never
   * repeats, not even across a drop and a reopen: a local write taken
   * against an older delta's rows does not land on this one. */
  readonly epoch: number;
}

const EMPTY_ORIGIN_SLICE: HostOriginSlice = {
  copyReport: null,
  byId: {},
  copyDelta: null,
  epoch: 0,
};

/** Request lifecycle for one paginated projection. Whether more can be
 * loaded is carried by the track's cursor (`null` = exhausted), not here. */
export type HostNotificationsPageStatus = "idle" | "loading" | "error";

interface PageMergeExpectation<Cursor> {
  readonly snapshotEpoch: number;
  /** Captured `liveLifecycleRevision` at request start. A page response can
   * merge rows / advance its cursor only while this still matches - any live
   * frame landing after the request began (e.g. an exact removal) must
   * discard the whole response rather than risk resurrecting a pruned row. */
  readonly liveLifecycleRevision: number;
  readonly cursor: Cursor | null;
}

interface HostNotificationsState {
  readonly byId: Readonly<Record<string, HostNotificationFeedEntry>>;
  /** `null` means the exact host contribution is unknown: never derive a
   * composite count from `byId`, which is only ever a partial window. */
  readonly summary: HostNotificationsSummaryV110 | null;
  readonly attentionCursor: HostNotificationsAttentionCursor | null;
  readonly recentCursor: HostNotificationsChronologicalCursor | null;
  readonly unreadRecentCursor: HostNotificationsChronologicalCursor | null;
  /** Unlike the other two tracks, a `null` `unreadRecentCursor` is ambiguous
   * between "never loaded" and "exhausted". This disambiguates it: `true`
   * once any `unreadRecent` page has successfully merged, so `null` + `true`
   * means genuinely exhausted. Resets alongside the cursor on every snapshot
   * (host reconnect/switch/identity change). */
  readonly unreadRecentHasLoadedOnce: boolean;
  readonly attentionStatus: HostNotificationsPageStatus;
  readonly recentStatus: HostNotificationsPageStatus;
  readonly unreadRecentStatus: HostNotificationsPageStatus;
  readonly connectionStatus: StreamConnectionStatus;
  /** The primary feed stopped on INCOMPATIBLE. Its replacement may share the host ID. */
  readonly refusedFeedClientId: string | null;
  readonly snapshotEpoch: number;
  /** Monotonic counter bumped on every live server-pushed lifecycle frame
   * (upsert/read-state/removal). Page requests capture it; a response whose
   * captured value no longer matches is discarded outright. */
  readonly liveLifecycleRevision: number;
  /** `null` while the host serves a snapshot projection (as released): the
   * empty partition while the lane serves, the complete origin otherwise. */
  readonly copyDelta: HostNotificationsCopyDelta | null;
  /**
   * The copy version this stream last reported to a host that serves copy
   * deltas, while saying its lane does not serve (or that the host should
   * decide): the version a delta must carry before its rows count. `null`
   * when nothing was reported, the lane serves, or the host is older.
   */
  readonly copyReport: number | null;
  /** See {@link HostCopyReport.deltaReader}. */
  readonly deltaReader: boolean;
  /** Every other origin's copy delta, by host id (`HostOriginSlice`). */
  readonly otherOrigins: Readonly<Record<string, HostOriginSlice>>;
  /** The last slice epoch handed out. Only ever increases. */
  readonly originEpoch: number;
  /**
   * Every host that has served this client a copy delta since the lane
   * stopped serving (its stream reported a copy version), the notification
   * host included, by the id its stream was opened to. A slice drops when its
   * stream closes, and the notification host may lose its binding or be
   * replaced; the host stays here, so the dots of a surface still bound to it
   * keep reading the copy rather than an older whole-origin answer of that
   * host (`useCloudIndicatorRows`), until `forgetDeltaOrigins`.
   */
  readonly deltaOriginIds: Readonly<Record<string, true>>;

  applySnapshot: (snapshot: {
    readonly attention: {
      readonly entries: ReadonlyArray<HostNotificationFeedEntry>;
      readonly nextCursor: HostNotificationsAttentionCursor | null;
    };
    readonly recent: {
      readonly entries: ReadonlyArray<HostNotificationFeedEntry>;
      readonly nextCursor: HostNotificationsChronologicalCursor | null;
    };
    readonly summary: HostNotificationsSummaryV110;
  }) => void;
  /** Replaces the rows with the delta's, whole: it is sent unpaged and again
   * on every change. */
  applyCopyDelta: (
    frame: Pick<
      HostNotificationsCopyDeltaFrame,
      "rows" | "patches" | "hiddenIds" | "copyVersion"
    >,
  ) => void;
  applyUpsertFrame: (
    entry: HostNotificationFeedEntry,
    removedIds: ReadonlyArray<string>,
    summary: HostNotificationsSummaryV110,
  ) => void;
  applyReadStateFrame: (
    ids: ReadonlyArray<string>,
    change: {
      readonly readAt: number | null;
      readonly resolvedAt: number | null;
      readonly removedIds: ReadonlyArray<string>;
      readonly summary: HostNotificationsSummaryV110;
    },
  ) => void;
  applyRemovalFrame: (
    removedIds: ReadonlyArray<string>,
    summary: HostNotificationsSummaryV110,
  ) => void;
  markReadLocally: (
    ids: ReadonlyArray<string>,
    readAt: number,
    expectedSnapshotEpoch: number,
  ) => void;
  markAllReadLocally: (
    beforeUpdatedAt: number,
    readAt: number,
    expectedSnapshotEpoch: number,
  ) => void;
  clearAllLocally: (
    beforeUpdatedAt: number,
    expectedSnapshotEpoch: number,
  ) => void;
  markSummaryUnknown: () => void;
  setPageStatus: (
    track: "attention" | "recent" | "unreadRecent",
    status: HostNotificationsPageStatus,
  ) => void;
  mergeAttentionPage: (
    entries: ReadonlyArray<HostNotificationFeedEntry>,
    nextCursor: HostNotificationsAttentionCursor | null,
    expected: PageMergeExpectation<HostNotificationsAttentionCursor>,
  ) => void;
  mergeRecentPage: (
    entries: ReadonlyArray<HostNotificationFeedEntry>,
    nextCursor: HostNotificationsChronologicalCursor | null,
    expected: PageMergeExpectation<HostNotificationsChronologicalCursor>,
  ) => void;
  mergeUnreadRecentPage: (
    entries: ReadonlyArray<HostNotificationFeedEntry>,
    nextCursor: HostNotificationsChronologicalCursor | null,
    expected: PageMergeExpectation<HostNotificationsChronologicalCursor>,
  ) => void;
  setConnectionStatus: (status: StreamConnectionStatus) => void;
  /** Replaces `hostId`'s slice rows with the delta's, whole, as
   * `applyCopyDelta` does for the notification host. */
  applyOriginCopyDelta: (
    hostId: string,
    frame: Pick<
      HostNotificationsCopyDeltaFrame,
      "rows" | "patches" | "hiddenIds" | "copyVersion"
    >,
  ) => void;
  setOriginReport: (hostId: string, copyReport: number | null) => void;
  /** `hostId`'s stream reported a copy version (`deltaOriginIds`). */
  noteDeltaOrigin: (hostId: string) => void;
  /** Read markers this client wrote on `hostId`, on its slice's rows, while
   * the slice is still at `expectedEpoch`. */
  markOriginReadLocally: (
    hostId: string,
    ids: ReadonlyArray<string> | { readonly beforeUpdatedAt: number },
    readAt: number,
    expectedEpoch: number,
  ) => void;
  /** Its stream closed: the origin falls back to the copy. */
  dropOrigin: (hostId: string) => void;
  /**
   * The notification host's stream closed or went: a delta it held no
   * longer stands, so its rows go with it and the origin reads the copy. A
   * replica that never took a report or a delta (an older host's snapshot)
   * stays as it is.
   */
  dropHostCopyDelta: () => void;
  /** The lane serves again, the copy went, or the account changed: no origin
   * still stands in for the copy. */
  forgetDeltaOrigins: () => void;
  reset: () => void;
}

/** Matches the host's `updatedAt DESC, id ASC` tie-break exactly, so the
 * renderer's projection order never disagrees with SQLite's. */
export function compareHostNotificationEntries(
  a: HostNotificationFeedEntry,
  b: HostNotificationFeedEntry,
): number {
  const updatedAtDelta = b.updatedAt - a.updatedAt;
  if (updatedAtDelta !== 0) return updatedAtDelta;
  return compareFeedIdAscending(a.id, b.id);
}

function acceptEntry(
  previous: HostNotificationFeedEntry | undefined,
  incoming: HostNotificationFeedEntry,
): HostNotificationFeedEntry {
  const kept = replaceEqualDeep(previous, incoming);
  knownFeedPayload(kept);
  return kept;
}

function mergeById(
  previous: Readonly<Record<string, HostNotificationFeedEntry>>,
  entries: ReadonlyArray<HostNotificationFeedEntry>,
  mode: "replace" | "append",
): Readonly<Record<string, HostNotificationFeedEntry>> {
  const current = mode === "append" ? previous : {};
  if (entries.length === 0) return current;
  const next: Record<string, HostNotificationFeedEntry> = { ...current };
  for (const entry of entries) {
    const old = Object.hasOwn(previous, entry.id)
      ? previous[entry.id]
      : undefined;
    if (
      mode === "append" &&
      old !== undefined &&
      old.updatedAt > entry.updatedAt
    )
      continue;
    // Only pagination preserves newer local markers. Snapshots replace
    // everything, but can still share unchanged rows and payloads.
    const incoming =
      mode === "append" && old?.updatedAt === entry.updatedAt
        ? preserveReadState(old, entry)
        : entry;
    next[entry.id] = acceptEntry(old, incoming);
  }
  return next;
}

function preserveReadState(
  current: HostNotificationFeedEntry,
  incoming: HostNotificationFeedEntry,
): HostNotificationFeedEntry {
  const readAt = current.readAt;
  if (
    "resolvedAt" in current &&
    current.resolvedAt !== undefined &&
    "resolvedAt" in incoming
  ) {
    return { ...incoming, readAt, resolvedAt: current.resolvedAt };
  }
  return { ...incoming, readAt };
}

function withoutIds(
  byId: Readonly<Record<string, HostNotificationFeedEntry>>,
  ids: ReadonlyArray<string>,
): Readonly<Record<string, HostNotificationFeedEntry>> {
  if (ids.length === 0) return byId;
  const next = { ...byId };
  for (const id of ids) {
    delete next[id];
  }
  return next;
}

function applyReadStateById(
  current: Readonly<Record<string, HostNotificationFeedEntry>>,
  ids: ReadonlyArray<string>,
  readAt: number | null,
  resolvedAt: number | null | undefined,
): Readonly<Record<string, HostNotificationFeedEntry>> {
  let changed = false;
  const next: Record<string, HostNotificationFeedEntry> = { ...current };
  for (const id of ids) {
    if (!Object.hasOwn(current, id)) continue;
    const entry = current[id];
    const resolvedAtChanged =
      "resolvedAt" in entry &&
      resolvedAt !== undefined &&
      entry.resolvedAt !== resolvedAt;
    if (entry.readAt === readAt && !resolvedAtChanged) continue;
    next[id] =
      "resolvedAt" in entry && resolvedAt !== undefined
        ? { ...entry, readAt, resolvedAt }
        : { ...entry, readAt };
    changed = true;
  }
  return changed ? next : current;
}

function chronologicalCursorsEqual(
  a: HostNotificationsChronologicalCursor | null,
  b: HostNotificationsChronologicalCursor | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.updatedAt === b.updatedAt && a.id === b.id;
}

function attentionCursorsEqual(
  a: HostNotificationsAttentionCursor | null,
  b: HostNotificationsAttentionCursor | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.tier === b.tier && a.updatedAt === b.updatedAt && a.id === b.id;
}

function initialState(): Pick<
  HostNotificationsState,
  | "byId"
  | "summary"
  | "attentionCursor"
  | "recentCursor"
  | "unreadRecentCursor"
  | "unreadRecentHasLoadedOnce"
  | "attentionStatus"
  | "recentStatus"
  | "unreadRecentStatus"
  | "connectionStatus"
  | "refusedFeedClientId"
  | "snapshotEpoch"
  | "liveLifecycleRevision"
  | "copyDelta"
  | "copyReport"
  | "deltaReader"
> {
  return {
    byId: {},
    summary: null,
    attentionCursor: null,
    recentCursor: null,
    unreadRecentCursor: null,
    unreadRecentHasLoadedOnce: false,
    attentionStatus: "idle",
    recentStatus: "idle",
    unreadRecentStatus: "idle",
    connectionStatus: "connecting",
    refusedFeedClientId: null,
    snapshotEpoch: 0,
    liveLifecycleRevision: 0,
    copyDelta: null,
    copyReport: null,
    deltaReader: false,
  };
}

/** The summary of exactly `entries`: what a delta's rows count. */
function summaryOfEntries(
  entries: ReadonlyArray<HostNotificationFeedEntry>,
): HostNotificationsSummaryV110 {
  let unreadCount = 0;
  let attentionCount = 0;
  for (const entry of entries) {
    const counted = notificationSummaryContribution(
      entry,
      EVERY_SEVERITY_COUNTED,
    );
    unreadCount += counted.unread;
    attentionCount += counted.attention;
  }
  return { unreadCount, attentionCount };
}

/** `slices` with `hostId`'s slice replaced by `update(current)`. */
function withOriginSlice(
  slices: Readonly<Record<string, HostOriginSlice>>,
  hostId: string,
  update: (current: HostOriginSlice) => HostOriginSlice,
): Readonly<Record<string, HostOriginSlice>> {
  const current = Object.hasOwn(slices, hostId)
    ? slices[hostId]
    : EMPTY_ORIGIN_SLICE;
  const next = update(current);
  return next === current ? slices : { ...slices, [hostId]: next };
}

export const useHostNotificationsStore = create<HostNotificationsState>()(
  (set) => ({
    ...initialState(),
    // Not in `initialState`: `reset` clears the notification host's feed,
    // and every other origin's slice belongs to its own stream, which drops
    // it when it closes.
    otherOrigins: {},
    originEpoch: 0,
    deltaOriginIds: {},

    applySnapshot: (snapshot) => {
      set((state) => ({
        byId: mergeById(
          state.byId,
          [...snapshot.attention.entries, ...snapshot.recent.entries],
          "replace",
        ),
        summary: snapshot.summary,
        attentionCursor: snapshot.attention.nextCursor,
        recentCursor: snapshot.recent.nextCursor,
        unreadRecentCursor: null,
        unreadRecentHasLoadedOnce: false,
        attentionStatus: "idle",
        recentStatus: "idle",
        unreadRecentStatus: "idle",
        snapshotEpoch: state.snapshotEpoch + 1,
        copyDelta: null,
      }));
    },

    // A new snapshot epoch and a new lifecycle revision, as a snapshot: the
    // rows are replaced whole, so no page response or optimistic write taken
    // against the previous rows may land on these. Nothing pages: the delta
    // is complete, so every cursor is exhausted.
    applyCopyDelta: (frame) => {
      set((state) => ({
        byId: mergeById(state.byId, frame.rows, "replace"),
        summary: summaryOfEntries(frame.rows),
        attentionCursor: null,
        recentCursor: null,
        unreadRecentCursor: null,
        unreadRecentHasLoadedOnce: true,
        attentionStatus: "idle",
        recentStatus: "idle",
        unreadRecentStatus: "idle",
        snapshotEpoch: state.snapshotEpoch + 1,
        liveLifecycleRevision: state.liveLifecycleRevision + 1,
        copyDelta: copyDeltaOfWire(frame),
      }));
    },

    applyUpsertFrame: (entry, removedIds, summary) => {
      set((state) => {
        const withoutRemoved = withoutIds(state.byId, removedIds);
        const byId = removedIds.includes(entry.id)
          ? withoutRemoved
          : {
              ...withoutRemoved,
              [entry.id]: acceptEntry(withoutRemoved[entry.id], entry),
            };
        return {
          byId,
          summary,
          liveLifecycleRevision: state.liveLifecycleRevision + 1,
        };
      });
    },

    applyReadStateFrame: (ids, change) => {
      set((state) => {
        const patched = applyReadStateById(
          state.byId,
          ids,
          change.readAt,
          change.resolvedAt,
        );
        const byId = withoutIds(patched, change.removedIds);
        return {
          byId,
          summary: change.summary,
          liveLifecycleRevision: state.liveLifecycleRevision + 1,
        };
      });
    },

    applyRemovalFrame: (removedIds, summary) => {
      set((state) => ({
        byId: withoutIds(state.byId, removedIds),
        summary,
        liveLifecycleRevision: state.liveLifecycleRevision + 1,
      }));
    },

    markReadLocally: (ids, readAt, expectedSnapshotEpoch) => {
      set((state) => {
        if (state.snapshotEpoch !== expectedSnapshotEpoch) return state;
        const byId = applyReadStateById(state.byId, ids, readAt, undefined);
        return byId === state.byId ? state : { byId };
      });
    },

    markAllReadLocally: (beforeUpdatedAt, readAt, expectedSnapshotEpoch) => {
      set((state) => {
        if (state.snapshotEpoch !== expectedSnapshotEpoch) return state;
        const ids = Object.values(state.byId)
          .filter(
            (entry) =>
              entry.readAt === null && entry.updatedAt <= beforeUpdatedAt,
          )
          .map((entry) => entry.id);
        const byId = applyReadStateById(state.byId, ids, readAt, undefined);
        return byId === state.byId ? state : { byId };
      });
    },

    clearAllLocally: (beforeUpdatedAt, expectedSnapshotEpoch) => {
      set((state) => {
        if (state.snapshotEpoch !== expectedSnapshotEpoch) return state;
        const ids = Object.values(state.byId)
          .filter((entry) => entry.updatedAt <= beforeUpdatedAt)
          .map((entry) => entry.id);
        const byId = withoutIds(state.byId, ids);
        return byId === state.byId ? state : { byId, summary: null };
      });
    },

    markSummaryUnknown: () => {
      set({ summary: null });
    },

    setPageStatus: (track, status) => {
      if (track === "attention") {
        set({ attentionStatus: status });
        return;
      }
      if (track === "recent") {
        set({ recentStatus: status });
        return;
      }
      set({ unreadRecentStatus: status });
    },

    mergeAttentionPage: (entries, nextCursor, expected) => {
      set((state) => {
        // Every expected token must match before ANY row merges or the
        // cursor advances - a stale epoch/cursor is rejected outright rather
        // than partially enriching `byId`, or a crossed reset/snapshot could
        // still smuggle a prior identity's rows into the live replica.
        const stale =
          state.liveLifecycleRevision !== expected.liveLifecycleRevision ||
          state.snapshotEpoch !== expected.snapshotEpoch ||
          !attentionCursorsEqual(state.attentionCursor, expected.cursor);
        if (stale) return { attentionStatus: "idle" };
        return {
          byId: mergeById(state.byId, entries, "append"),
          attentionCursor: nextCursor,
          attentionStatus: "idle",
        };
      });
    },

    mergeRecentPage: (entries, nextCursor, expected) => {
      set((state) => {
        const stale =
          state.liveLifecycleRevision !== expected.liveLifecycleRevision ||
          state.snapshotEpoch !== expected.snapshotEpoch ||
          !chronologicalCursorsEqual(state.recentCursor, expected.cursor);
        if (stale) return { recentStatus: "idle" };
        return {
          byId: mergeById(state.byId, entries, "append"),
          recentCursor: nextCursor,
          recentStatus: "idle",
        };
      });
    },

    mergeUnreadRecentPage: (entries, nextCursor, expected) => {
      set((state) => {
        const stale =
          state.liveLifecycleRevision !== expected.liveLifecycleRevision ||
          state.snapshotEpoch !== expected.snapshotEpoch ||
          !chronologicalCursorsEqual(state.unreadRecentCursor, expected.cursor);
        if (stale) return { unreadRecentStatus: "idle" };
        return {
          byId: mergeById(state.byId, entries, "append"),
          unreadRecentCursor: nextCursor,
          unreadRecentHasLoadedOnce: true,
          unreadRecentStatus: "idle",
        };
      });
    },

    setConnectionStatus: (status) => {
      set(() =>
        status === "open"
          ? { connectionStatus: status }
          : { connectionStatus: status, summary: null },
      );
    },

    applyOriginCopyDelta: (hostId, frame) => {
      set((state) => ({
        originEpoch: state.originEpoch + 1,
        otherOrigins: withOriginSlice(state.otherOrigins, hostId, (slice) => ({
          ...slice,
          byId: mergeById(slice.byId, frame.rows, "replace"),
          copyDelta: copyDeltaOfWire(frame),
          epoch: state.originEpoch + 1,
        })),
      }));
    },

    setOriginReport: (hostId, copyReport) => {
      set((state) => ({
        otherOrigins: withOriginSlice(state.otherOrigins, hostId, (slice) =>
          slice.copyReport === copyReport ? slice : { ...slice, copyReport },
        ),
      }));
    },

    noteDeltaOrigin: (hostId) => {
      set((state) =>
        Object.hasOwn(state.deltaOriginIds, hostId)
          ? state
          : { deltaOriginIds: { ...state.deltaOriginIds, [hostId]: true } },
      );
    },

    markOriginReadLocally: (hostId, target, readAt, expectedEpoch) => {
      set((state) => {
        if (!Object.hasOwn(state.otherOrigins, hostId)) return state;
        const slice = state.otherOrigins[hostId];
        if (slice.epoch !== expectedEpoch) return state;
        const ids =
          "beforeUpdatedAt" in target
            ? Object.values(slice.byId)
                .filter(
                  (entry) =>
                    entry.readAt === null &&
                    entry.updatedAt <= target.beforeUpdatedAt,
                )
                .map((entry) => entry.id)
            : target;
        const byId = applyReadStateById(slice.byId, ids, readAt, undefined);
        if (byId === slice.byId) return state;
        return {
          otherOrigins: { ...state.otherOrigins, [hostId]: { ...slice, byId } },
        };
      });
    },

    dropOrigin: (hostId) => {
      set((state) => {
        if (!Object.hasOwn(state.otherOrigins, hostId)) return state;
        const otherOrigins = { ...state.otherOrigins };
        delete otherOrigins[hostId];
        return { otherOrigins };
      });
    },

    // As a snapshot does, both tokens advance: no page response or local
    // write taken against the delta's rows lands on the empty replica.
    dropHostCopyDelta: () => {
      set((state) =>
        state.copyDelta === null && state.copyReport === null
          ? state
          : {
              byId: {},
              summary: null,
              attentionCursor: null,
              recentCursor: null,
              unreadRecentCursor: null,
              unreadRecentHasLoadedOnce: false,
              attentionStatus: "idle",
              recentStatus: "idle",
              unreadRecentStatus: "idle",
              copyDelta: null,
              copyReport: null,
              deltaReader: false,
              snapshotEpoch: state.snapshotEpoch + 1,
              liveLifecycleRevision: state.liveLifecycleRevision + 1,
            },
      );
    },

    forgetDeltaOrigins: () => {
      set((state) =>
        Object.keys(state.deltaOriginIds).length === 0
          ? state
          : { deltaOriginIds: {} },
      );
    },

    // `snapshotEpoch`/`liveLifecycleRevision` are ADVANCED here, never
    // restored to zero AND never merely preserved: an in-flight request
    // captures one of these tokens before this fires, and preserving them
    // unchanged would leave the exact captured pair still matching for the
    // whole cleared pre-snapshot interval - until a replacement snapshot
    // finally bumps the epoch - letting that stale, prior-identity response
    // merge into the now-empty replica. Bumping both immediately, right here,
    // closes that window entirely: no captured token can match again from the
    // instant reset runs. Both counters only ever increase for the store's
    // entire lifetime, across every reset, so a captured token can never
    // match again once superseded.
    reset: () =>
      set((state) => ({
        ...initialState(),
        snapshotEpoch: state.snapshotEpoch + 1,
        liveLifecycleRevision: state.liveLifecycleRevision + 1,
      })),
  }),
);

/**
 * The cloud notification lane as the host's local feed needs to hear of it:
 * whether it is delivering this client's cloud rows right now, and the feed
 * version of the copy this client shows.
 */
export interface HostNotificationsCloudLane {
  /** Whether a lane served by a peer other than this host (the server pool)
   * delivers; `null` when this host serves the lane itself and observes its
   * own relay. */
  readonly serving: () => boolean | null;
  /** The shown copy's feed version (`CloudNotificationsState.copyVersion`). */
  readonly copyVersion: () => number | null;
  readonly subscribe: (listener: () => void) => () => void;
}

export function openHostNotificationsStream(
  /**
   * THE reconnect policy for this stream's host (redesign P4.1),
   * acquired from the connection registry by the one
   * place that opens these streams. This store no longer constructs its own
   * scheduler: the constants, the terminal-close classification and the
   * backoff shape live once, in the engine, and each stream still gets its
   * own independent lane so a sibling stream's refusal cannot pace it.
   */
  reconnectEngine: HostReconnectEngine,
  wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>,
  onAuthError: (() => void) | null,
  options: {
    readonly windowId: string;
    readonly now: () => number;
    readonly displayChannelEmission: (
      entries: ReadonlyArray<HostNotificationFeedEntry>,
    ) => void;
    readonly onFeedFrame: (frame: HostNotificationsFeedFrame) => void;
    readonly onPresenceChanged: (frame: HostNotificationPresenceFrame) => void;
    readonly onStreamOpened: () => void;
    /** `null` reports nothing about the cloud lane. */
    readonly cloudLane: HostNotificationsCloudLane | null;
    /**
     * The host this stream is opened to, and what it is to this client.
     * `notificationHost`: its feed, every frame into the store's top-level
     * slice. `otherOrigin`: its copy delta alone, while this client's cloud
     * lane does not serve. Such a stream reports only `serving: false` with
     * the copy version and only at `@1.9`, sends no presence, and applies
     * only `copyDelta` frames, into that host's `otherOrigins` slice, which
     * it drops when it closes.
     */
    readonly role:
      | { readonly kind: "notificationHost"; readonly hostId: string }
      | {
          readonly kind: "otherOrigin";
          readonly hostId: string;
          /**
           * The host closed the stream with `STREAM_METHOD_NOT_FOUND`: it
           * does not serve it, as a team computer does not serve personal
           * notification streams. The stream is not reopened, because a
           * reopen asks the same host the same question. The caller decides
           * when to ask again.
           */
          readonly onNotServed: () => void;
        };
  },
): () => void {
  const origin =
    options.role.kind === "otherOrigin" ? options.role.hostId : null;
  const onNotServed =
    options.role.kind === "otherOrigin" ? options.role.onNotServed : null;
  let disposed = false;
  let currentSession: IStreamSession | null = null;
  let streamOpen = false;
  let lastSentPresenceKey: string | null = null;
  let lastNotifiedPresenceKey: string | null = null;
  let lastSentCloudLaneKey: string | null = null;
  let currentSessionClosed = false;
  // Another origin's report as its current session was opened with it,
  // whether the report is withdrawn, and whether its host closed the stream
  // as one it does not serve (`followOriginReport`, `subscribeFeed`).
  let openedOriginReport: HostNotificationsCloudLanePresenceV19 | null = null;
  let originWithdrawn = false;
  let originNotServed = false;

  // A terminal close ("closed" + fatalError) DISPOSES the transport session:
  // `requestReconnect` and wake-time `forceReconnect` are both no-ops on it,
  // so without this reopen a single bad window (e.g. the host briefly unable
  // to validate bearers) leaves notifications dead until app restart while
  // the rest of the app self-heals through per-interaction re-subscribes.
  // Another origin's stream is one its host may not serve: that answer is
  // the caller's (`onNotServed`), never this lane's to retry. A reopen
  // replaces a closed session only: a withdrawn origin has none to replace,
  // and one opened since the close stands.
  const reopenScheduler = reconnectEngine.openReopenLane(
    () => {
      if (originWithdrawn) return;
      if (currentSession !== null && !currentSessionClosed) return;
      currentSession?.close();
      currentSession = null;
      openSession();
    },
    origin === null
      ? isReopenableHostStreamClose
      : (reason) => isReopenableHostStreamClose(reason) && !isNotServed(reason),
  );

  // The heartbeat refreshes the host's TTL'd presence record even when
  // nothing changed locally; it never re-notifies the local consumer. The
  // host acts only on a fresh FOCUSED record naming an entity - a lapsed
  // record, an unfocused one and one with no entity match no notification -
  // and only a stream that is open can carry the frame, so it runs only while
  // all of those hold. `emitPresence`, which the stream opening, every
  // presence change and every tick reach, arms and disarms it, and every edge
  // that leaves the stream not open disarms it.
  let stopPresenceHeartbeat: (() => void) | null = null;
  const armPresenceHeartbeat = (): void => {
    if (origin !== null || disposed || stopPresenceHeartbeat !== null) return;
    const handle = globalThis.setInterval(() => {
      emitPresence({ forceSend: true, forceNotify: false });
    }, HOST_NOTIFICATIONS_PRESENCE_HEARTBEAT_MS);
    stopPresenceHeartbeat = () => {
      globalThis.clearInterval(handle);
    };
  };
  const disarmPresenceHeartbeat = (): void => {
    stopPresenceHeartbeat?.();
    stopPresenceHeartbeat = null;
  };

  // Presence has two consumers with deliberately independent gates:
  //  - `onPresenceChanged` (local): drives entity read-consumption over the
  //    unary RPC channel, so focusing a tab clears its indicators even while
  //    this stream is down. Deduplicated by content only.
  //  - the stream send (host): refreshes the host's TTL'd presence record
  //    for delivery suppression, and is only possible while subscribed.
  //    `forceSend` bypasses the content dedupe for the heartbeat/open cases.
  const emitPresence = (input: {
    readonly forceSend: boolean;
    readonly forceNotify: boolean;
  }): void => {
    const frame = readHostNotificationPresenceFrame({
      windowId: options.windowId,
      now: options.now,
    });
    const parsed = hostNotificationsSubscribeClientFrameSchema.safeParse(frame);
    if (!parsed.success) return;
    if (parsed.data.kind !== "presence") return;
    const presence = parsed.data;
    const session = currentSession;
    if (
      session !== null &&
      streamOpen &&
      presence.focused &&
      presence.entity !== null
    ) {
      armPresenceHeartbeat();
    } else {
      disarmPresenceHeartbeat();
    }
    const presenceKey = JSON.stringify({
      focused: presence.focused,
      entity: presence.entity,
    });
    if (input.forceNotify || presenceKey !== lastNotifiedPresenceKey) {
      lastNotifiedPresenceKey = presenceKey;
      options.onPresenceChanged(presence);
    }
    if (session === null || !streamOpen) return;
    if (!input.forceSend && presenceKey === lastSentPresenceKey) return;
    lastSentPresenceKey = presenceKey;
    session.sendClientFrame(presence, null);
  };
  // Another origin's stream carries no presence: its host's deliveries and
  // this window's consumption stay with the notification host's stream, as
  // released.
  const unsubscribePresence =
    origin === null
      ? subscribeHostNotificationPresence(() => {
          emitPresence({ forceSend: false, forceNotify: false });
        })
      : null;
  // One heartbeat period after this stream is created, the local consumer is
  // handed the presence it opened with, when nothing changed and the stream
  // has not opened by then.
  const presenceHandOff =
    origin === null
      ? globalThis.setTimeout(() => {
          emitPresence({ forceSend: false, forceNotify: false });
        }, HOST_NOTIFICATIONS_PRESENCE_HEARTBEAT_MS)
      : null;

  // What a delta must carry before its rows count, and whether the host now
  // leaves this stream out of its per-user lane answer (`HostCopyReport`).
  const setReport = (report: HostCopyReport): void => {
    const store = useHostNotificationsStore.getState();
    // By the host's own id, whichever role: a surface bound to it outlives
    // this stream, and the notification host's binding with it.
    if (report.copyReport !== null) store.noteDeltaOrigin(options.role.hostId);
    if (origin !== null) {
      store.setOriginReport(origin, report.copyReport);
      return;
    }
    if (
      store.copyReport === report.copyReport &&
      store.deltaReader === report.deltaReader
    ) {
      return;
    }
    useHostNotificationsStore.setState(report);
  };
  // The frame to report on a stream negotiated at `negotiated`, recording
  // what it reports; `null` sends nothing.
  const cloudLanePresenceFrame = (
    lane: HostNotificationsCloudLane,
    negotiated: SchemaVersionLike | null,
  ):
    | HostNotificationsSubscribeClientFrameV15
    | HostNotificationsSubscribeClientFrameV19
    | null => {
    const floor = hostNotificationsFeedSubscribeV15.schemaVersion;
    const copyDeltaMinor =
      negotiated !== null &&
      negotiated.major === floor.major &&
      negotiated.minor >= HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR;
    // Another origin's stream is opened only to carry its copy delta. A host
    // below `@1.9` would read `serving: false` as this person's lane being
    // down for every device it serves, and has no delta to send.
    if (
      negotiated === null ||
      negotiated.major !== floor.major ||
      negotiated.minor < floor.minor ||
      (origin !== null && !copyDeltaMinor)
    ) {
      setReport(NO_COPY_REPORT);
      return null;
    }
    if (copyDeltaMinor) return copyDeltaPresenceFrame(lane);
    setReport(NO_COPY_REPORT);
    const serving = lane.serving();
    // Below `@1.9` a lane this host observes itself has nothing to report.
    if (serving === null) return null;
    const parsed = hostNotificationsSubscribeClientFrameSchemaV15.safeParse({
      kind: "cloudLanePresence",
      hasBinaryPayload: false,
      serving,
    });
    return parsed.success ? parsed.data : null;
  };
  // The `@1.9` report: `serving` with the shown copy's version.
  const copyDeltaPresenceFrame = (
    lane: HostNotificationsCloudLane,
  ): HostNotificationsSubscribeClientFrameV19 | null => {
    const presence = lanePresenceV19(lane);
    if (presence === null) return null;
    const parsed = hostNotificationsSubscribeClientFrameSchemaV19.safeParse({
      kind: "cloudLanePresence",
      hasBinaryPayload: false,
      ...presence,
    });
    if (!parsed.success) {
      setReport(NO_COPY_REPORT);
      return null;
    }
    setReport({
      copyReport: presence.serving === true ? null : presence.copyVersion,
      deltaReader: presence.serving === false && presence.copyVersion !== null,
    });
    return parsed.data;
  };
  // What this stream reports at `@1.9`, read and nothing more: the frame
  // above and the open request below both carry it.
  const lanePresenceV19 = (
    lane: HostNotificationsCloudLane,
  ): HostNotificationsCloudLanePresenceV19 | null => {
    const copyVersion = lane.copyVersion();
    // `serving: false` without a version would count against every device
    // that host serves (`CloudLanePresence.servesUser`) and buy no delta;
    // the stream closes once no copy is shown.
    if (origin !== null && copyVersion === null) return null;
    return { serving: origin !== null ? false : lane.serving(), copyVersion };
  };
  // The report as it stands, so the host places the stream in its lane
  // answer by it at attach (`cloudLanePresence`, `@1.9`; an older host's
  // contract strips it). The notification host's subscribe reads it before
  // every declaration, a reconnect's included. Another origin's pinned
  // subscribe takes it once per session (`openedOriginReport`).
  const openRequest = (): HostNotificationsSubscribeOpenRequestV19 => ({
    initialAttentionLimit: HOST_NOTIFICATIONS_INITIAL_ATTENTION_LIMIT,
    initialRecentLimit: HOST_NOTIFICATIONS_INITIAL_RECENT_LIMIT,
    cloudLanePresence:
      options.cloudLane === null ? null : lanePresenceV19(options.cloudLane),
  });
  // Tells the host whether the cloud lane it does not run is delivering, so
  // its local view serves the empty partition exactly while that lane
  // carries the cloud rows - and otherwise, at `@1.9`, only what may differ
  // from the copy at `copyVersion` (`copyDelta`), or the complete projection
  // without one. A lane the host runs itself reports `serving: null` (decide
  // by your relay) with the copy version, at `@1.9` only. Sent on open and
  // whenever either changes; a host below `@1.9` hears `serving` alone, and
  // one below `@1.5` cannot parse the frame and keeps deciding on its own
  // relay.
  const emitCloudLanePresence = (force: boolean): void => {
    const lane = options.cloudLane;
    const session = currentSession;
    if (lane === null || session === null || !streamOpen) return;
    const frame = cloudLanePresenceFrame(
      lane,
      wsStreamClient.getMethodSchemaVersion(
        "host.notifications.feed.subscribe",
      ),
    );
    if (frame === null) return;
    const key = JSON.stringify(frame);
    if (!force && key === lastSentCloudLaneKey) return;
    lastSentCloudLaneKey = key;
    session.sendClientFrame(frame, null);
  };
  const endCurrentSession = (): void => {
    const session = currentSession;
    currentSession = null;
    streamOpen = false;
    session?.close();
  };
  // Another origin's pinned subscribe carries the report its session was
  // opened with into every attach, a reconnect's included, so the session
  // follows the report itself rather than waiting for its caller to
  // unmount it:
  // - a withdrawn report (no copy shown, or the lane serving again) ends
  //   the session and its slice at once, and a due reopen with it;
  // - a report that returns while this stream stands, or the first report
  //   of a stream that started without one, opens a session;
  // - a changed report re-opens a session that is attaching or attached.
  // A closed session is left to its reopen, which reads the report as it
  // stands, and a host that does not serve the stream is not asked again.
  // `true` when the report is handled here and no frame follows.
  const followOriginReport = (): boolean => {
    const lane = options.cloudLane;
    if (origin === null || lane === null) return false;
    const report = lanePresenceV19(lane);
    if (report === null) {
      if (!originWithdrawn) {
        originWithdrawn = true;
        endCurrentSession();
        useHostNotificationsStore.getState().dropOrigin(origin);
      }
      return true;
    }
    if (originWithdrawn) {
      originWithdrawn = false;
      openSession();
      return true;
    }
    if (
      currentSession === null ||
      currentSessionClosed ||
      (openedOriginReport !== null &&
        report.serving === openedOriginReport.serving &&
        report.copyVersion === openedOriginReport.copyVersion)
    ) {
      return false;
    }
    endCurrentSession();
    openSession();
    return true;
  };
  const unsubscribeCloudLane =
    options.cloudLane?.subscribe(() => {
      if (followOriginReport()) return;
      emitCloudLanePresence(false);
    }) ?? null;

  // A stream frame that fails the contract-specific schema is a
  // connection-integrity failure: the exact summary can no longer be
  // trusted, so the store degrades to unknown and the session redials for a
  // fresh atomic snapshot. Already-rendered rows are left untouched.
  const reconnect = (): void => {
    if (disposed) return;
    if (origin === null) {
      useHostNotificationsStore.getState().markSummaryUnknown();
    }
    currentSession?.requestReconnect();
  };

  // Another origin's stream is pinned to `@1.9`: a host below it refuses the
  // subscribe before it is sent (`INCOMPATIBLE`, never reopened), so it never
  // holds a stream that reports nothing. Pinning also dials a transport no
  // other surface has started, whose version is unknown until it does.
  function subscribeFeed(): IStreamSession | null {
    if (origin === null) {
      return wsStreamClient.subscribeWithParamsProvider(
        "host.notifications.feed.subscribe",
        openRequest,
      );
    }
    if (wsStreamClient.subscribeAtVersion === undefined) return null;
    // Every subscribe of another origin's stream, the first and each reopen:
    // none to a host that does not serve it, and none without a report,
    // which its host would attach as a silent view. A report that arrives
    // then opens one (`followOriginReport`).
    if (originNotServed) return null;
    const request = openRequest();
    if (request.cloudLanePresence === null) {
      originWithdrawn = true;
      return null;
    }
    openedOriginReport = request.cloudLanePresence;
    return wsStreamClient.subscribeAtVersion(
      "host.notifications.feed.subscribe",
      { major: 1, minor: HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR },
      request,
    );
  }

  function openSession(): void {
    if (disposed) return;
    const session = subscribeFeed();
    if (session === null) return;
    currentSession = session;
    currentSessionClosed = false;
    // A new session can start connecting before its status listener is attached.
    if (
      origin === null &&
      useHostNotificationsStore.getState().refusedFeedClientId !== null
    ) {
      useHostNotificationsStore.setState({ refusedFeedClientId: null });
    }
    session.onServerFrame((envelope, binaryPayload) => {
      // A superseded session (replaced by a reopen) must not touch the
      // replica or the status projection its successor now owns.
      if (currentSession !== session) return;
      // Notification frames are contractually text-only; an unexpected
      // binary payload is the same connection-integrity failure as a
      // malformed text envelope, not a silently ignorable frame.
      if (binaryPayload !== null) {
        reconnect();
        return;
      }
      // The `@1.11` union, deliberately: zod STRIPS unknown keys and rejects
      // unknown discriminants, so parsing through `@1.9` would drop the
      // summary's `bySeverity`, through `@1.8` would reject the
      // `copyDelta` frame, through `@1.4` the environments rows this client
      // negotiates for, through `@1.3` the secrets rows, and through `@1.2`
      // the `partitionSnapshot` frame too. The superset parses every minor
      // the client can be served.
      const parsed =
        hostNotificationsSubscribeServerFrameSchemaV111.safeParse(envelope);
      if (!parsed.success) {
        reconnect();
        return;
      }
      const frame = parsed.data;
      if (origin !== null) {
        applyOriginFrame(origin, frame);
        return;
      }
      switch (frame.kind) {
        case "snapshot":
        case "partitionSnapshot":
          useHostNotificationsStore.getState().applySnapshot(frame);
          // A schema-valid snapshot — not the raw transport `open` — is the
          // proof the stream is actually usable; the host resolver's async
          // init can still terminate the session after `open`, and resetting
          // there would pin the reopen backoff at its floor through an
          // init-failure loop.
          reopenScheduler.resetBackoff();
          options.onFeedFrame(frame);
          return;
        case "copyDelta":
          useHostNotificationsStore.getState().applyCopyDelta(frame);
          reopenScheduler.resetBackoff();
          options.onFeedFrame(frame);
          return;
        case "upserted":
          useHostNotificationsStore
            .getState()
            .applyUpsertFrame(frame.entry, frame.removedIds, frame.summary);
          options.onFeedFrame(frame);
          return;
        case "readStateChanged":
          useHostNotificationsStore.getState().applyReadStateFrame(frame.ids, {
            readAt: frame.readAt,
            resolvedAt: frame.resolvedAt,
            removedIds: frame.removedIds,
            summary: frame.summary,
          });
          options.onFeedFrame(frame);
          return;
        case "removed":
        case "cleared":
          useHostNotificationsStore
            .getState()
            .applyRemovalFrame(frame.removedIds, frame.summary);
          options.onFeedFrame(frame);
          return;
        case "channelEmission":
          if (frame.channelId === "renderer") {
            const currentById = useHostNotificationsStore.getState().byId;
            options.displayChannelEmission(
              frame.rows.map((entry) => {
                const current = currentById[entry.id];
                return Object.hasOwn(currentById, entry.id) &&
                  current.updatedAt >= entry.updatedAt
                  ? current
                  : entry;
              }),
            );
          }
          return;
        case "pong":
          return;
      }
    });
    session.onStatusChange((status, reason, _retryCause, continuity) => {
      if (currentSession !== session) return;
      currentSessionClosed = status === "closed";
      if (origin !== null) {
        onOriginStatus(origin, status, reason);
        return;
      }
      if (continuity === "held") {
        useHostNotificationsStore.setState({ connectionStatus: status });
      } else {
        useHostNotificationsStore.getState().setConnectionStatus(status);
      }
      if (status === "open") {
        streamOpen = true;
        if (continuity !== "continued") {
          lastSentPresenceKey = null;
          options.onStreamOpened();
        }
        // `forceNotify`: `onStreamOpened` just reset the consumer's active
        // entity, so the focused entity must be re-consumed even though its
        // content key is unchanged.
        emitPresence({
          forceSend: true,
          forceNotify: continuity !== "continued",
        });
        emitCloudLanePresence(true);
      } else {
        streamOpen = false;
        disarmPresenceHeartbeat();
      }
      if (status === "closed") {
        if (isMethodIncompatibleClose(reason)) {
          useHostNotificationsStore.setState({
            refusedFeedClientId: wsStreamClient.instanceId,
          });
        }
        // As another origin's slice does: a closed stream's delta no longer
        // stands, until a reopened stream sends one.
        useHostNotificationsStore.getState().dropHostCopyDelta();
        reopenScheduler.scheduleAfterClose(reason);
      }
      handleHostNotificationsCloseReason(reason, onAuthError);
    });
  }

  /**
   * Another origin's frames: its copy delta alone. Every other frame is that
   * host's own whole-origin feed (the snapshot a stream opens with, toasts),
   * which this client keeps reading from the copy, as released.
   */
  function applyOriginFrame(
    hostId: string,
    frame: HostNotificationsSubscribeServerFrameV111,
  ): void {
    if (frame.kind === "snapshot" || frame.kind === "partitionSnapshot") {
      reopenScheduler.resetBackoff();
      return;
    }
    if (frame.kind !== "copyDelta") return;
    useHostNotificationsStore.getState().applyOriginCopyDelta(hostId, frame);
    reopenScheduler.resetBackoff();
  }

  function onOriginStatus(
    hostId: string,
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ): void {
    streamOpen = status === "open";
    if (status === "open") {
      emitCloudLanePresence(true);
      return;
    }
    if (status !== "closed") return;
    // A closed stream holds no standing delta: the origin falls back to the
    // copy until a reopened stream sends one.
    useHostNotificationsStore.getState().dropOrigin(hostId);
    reopenScheduler.scheduleAfterClose(reason);
    handleHostNotificationsCloseReason(reason, onAuthError);
    if (isNotServed(reason)) {
      originNotServed = true;
      onNotServed?.();
    }
  }

  openSession();

  return () => {
    disposed = true;
    if (presenceHandOff !== null) globalThis.clearTimeout(presenceHandOff);
    disarmPresenceHeartbeat();
    reopenScheduler.dispose();
    unsubscribePresence?.();
    unsubscribeCloudLane?.();
    currentSession?.close();
    currentSession = null;
    if (origin !== null) {
      useHostNotificationsStore.getState().dropOrigin(origin);
    } else {
      if (
        useHostNotificationsStore.getState().refusedFeedClientId ===
        wsStreamClient.instanceId
      ) {
        useHostNotificationsStore.setState({ refusedFeedClientId: null });
      }
      useHostNotificationsStore.getState().dropHostCopyDelta();
    }
  };
}

/**
 * The fatal code a host closes a stream with when it does not serve the
 * method. Either its dispatcher does not know the method, or the method is
 * fenced off the host's credential plane.
 */
const STREAM_METHOD_NOT_FOUND_FATAL_CODE = "STREAM_METHOD_NOT_FOUND";

function isNotServed(reason: StreamCloseReason | null): boolean {
  return (
    reason !== null &&
    reason.kind === "fatalError" &&
    reason.details.code === STREAM_METHOD_NOT_FOUND_FATAL_CODE
  );
}

function handleHostNotificationsCloseReason(
  reason: StreamCloseReason | null,
  onAuthError: (() => void) | null,
): void {
  if (
    reason !== null &&
    reason.kind === "fatalError" &&
    reason.details.code === "UNAUTHORIZED" &&
    onAuthError !== null
  ) {
    onAuthError();
  }
}

export function selectHostNotificationIds(
  state: HostNotificationsState,
): ReadonlyArray<string> {
  const entries = Object.values(state.byId);
  entries.sort(compareHostNotificationEntries);
  return entries.map((entry) => entry.id);
}

export function selectHostNotificationRecentCursor(
  state: HostNotificationsState,
): HostNotificationsChronologicalCursor | null {
  return state.recentCursor;
}

export function selectHostNotificationAttentionCursor(
  state: HostNotificationsState,
): HostNotificationsAttentionCursor | null {
  return state.attentionCursor;
}

export function selectHostNotificationUnreadRecentCursor(
  state: HostNotificationsState,
): HostNotificationsChronologicalCursor | null {
  return state.unreadRecentCursor;
}

export function selectHostNotificationUnreadRecentHasLoadedOnce(
  state: HostNotificationsState,
): boolean {
  return state.unreadRecentHasLoadedOnce;
}

/** `null` means the exact host contribution is unknown - see the store's
 * `summary` field doc. Never derive this from `byId`. */
export function selectHostNotificationSummary(
  state: HostNotificationsState,
): HostNotificationsSummaryV110 | null {
  return state.summary;
}

// Bypasses the production `reset()` action deliberately: production reset
// preserves `snapshotEpoch`/`liveLifecycleRevision` so they stay monotonic
// (see `reset()`'s own comment), but test isolation between cases wants a
// true zero-state so fixtures can assert on small absolute token values.
export function __resetHostNotificationsStoreForTests(): void {
  useHostNotificationsStore.setState({
    ...initialState(),
    otherOrigins: {},
    originEpoch: 0,
    deltaOriginIds: {},
  });
}
