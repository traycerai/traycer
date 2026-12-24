import { replaceEqualDeep } from "@tanstack/react-query";
import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import { notificationEntityFromHostEntry } from "@/lib/notifications/notification-entity";
import { create } from "zustand";
import {
  isMethodIncompatibleClose,
  type IStreamSession,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { TimerHandle } from "@traycer-clients/shared/host-transport/timer-handle";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV114,
  type HostNotificationsCloudFeedRowV114,
  type HostNotificationsCloudFeedSummary,
  type HostNotificationsEntityRef,
} from "@traycer/protocol/host/notifications/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  isBotNotification,
  isDroppedNotification,
  notificationSummaryContribution,
  visibleSummaryCounts,
} from "@/lib/notifications/dropped-notification-kinds";
import { EVERY_SEVERITY_COUNTED } from "@/lib/notifications/notification-count-gate";
import { countsTowardEntityUnread } from "@/lib/notifications/unread-count";
import {
  isReopenableHostStreamClose,
  type HostReconnectEngine,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";

/**
 * `pending`: due to go out. `sending`: awaiting the server's answer to
 * attempt `attempt`. `failed`: the server did not apply it while delivery
 * still stood where it was sent, so it waits for delivery to open anew.
 */
export type CloudOccurrenceReadDelivery = "pending" | "sending" | "failed";

export interface CloudOccurrenceRead {
  readonly readAt: number;
  /** `null` when the click was made before any account was known. */
  readonly accountId: string | null;
  readonly delivery: CloudOccurrenceReadDelivery;
  /** The attempt in flight or last made; `null` before the first. */
  readonly attempt: number | null;
  /** `occurrenceDelivery.generation` when that attempt went out. */
  readonly sentInGeneration: number | null;
}

/**
 * Where occurrence read marks can go: `key` names the lane and gate the
 * sender serves, `null` while none. `generation` counts every change of it.
 * Kept in the store, not by the sender, so an answer to an attempt made by a
 * sender that has since unmounted still sees what its successor saw.
 */
export interface CloudOccurrenceDelivery {
  readonly key: string | null;
  readonly generation: number;
}

export type CloudNotificationsConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "unavailable";

/**
 * Hard TTL bound on optimistic/confirmed mutation overlays so a dropped wake
 * or stalled feed can never mask server state indefinitely. Exceeds the
 * host's 30 s correctness poll with headroom.
 */
export const CLOUD_MUTATION_OVERLAY_TTL_MS = 60_000;

export interface CloudPendingEntryRead {
  readonly token: string;
  readonly readAt: number;
  readonly expiresAt: number;
}

export interface CloudConfirmedEntryRead {
  readonly readAt: number;
  readonly floor: number;
  readonly expiresAt: number;
}

export interface CloudEntryReadOverlay {
  readonly readAt: number;
  /** Feed version returned by `applied`, or `null` while only pending reads exist. */
  readonly floor: number | null;
  readonly expiresAt: number;
  readonly confirmed: CloudConfirmedEntryRead | null;
  readonly pending: ReadonlyArray<CloudPendingEntryRead>;
}

export interface CloudNotificationsRawSnapshot {
  readonly rows: Readonly<
    Partial<Record<string, HostNotificationsCloudFeedRowV114>>
  >;
  readonly rowList: ReadonlyArray<HostNotificationsCloudFeedRowV114>;
  readonly summary: HostNotificationsCloudFeedSummary;
  readonly version: number;
}

export interface CloudEntryClearOverlay {
  /** Confirmed feed version returned by `applied`. */
  readonly floor: number;
  readonly expiresAt: number;
}

export interface CloudBulkReadOverlay {
  readonly readAt: number;
  readonly coveredEntryIds: ReadonlySet<string>;
  readonly coveredOffWindowUnread: number;
  readonly coveredOffWindowAttention: number;
  /** Feed version returned by `applied`, or `null` while in flight. */
  readonly floor: number | null;
  readonly expiresAt: number;
}

export interface CloudBulkClearScope {
  readonly coveredEntryIds: ReadonlySet<string>;
  readonly coveredOffWindowTotal: number;
  readonly coveredOffWindowUnread: number;
  readonly coveredOffWindowAttention: number;
}

export interface CloudBulkClearOverlay extends CloudBulkClearScope {
  /** Confirmed feed version returned by `applied`. */
  readonly floor: number;
  readonly expiresAt: number;
}

/**
 * Account-scoped, version-gated client overlay bridging stateless cloud-feed
 * mutations and asynchronous stream snapshots. Preserved across same-account
 * peer switches / reconnects (`retainRowsForNewSession`), cleared on account
 * switch or `reset`, and pruned once a snapshot reaches each entry's floor
 * version or the TTL elapses.
 */
export interface CloudMutationOverlay {
  readonly accountId: string | null;
  readonly entryReads: Readonly<Partial<Record<string, CloudEntryReadOverlay>>>;
  readonly entryClears: Readonly<
    Partial<Record<string, CloudEntryClearOverlay>>
  >;
  readonly bulkReads: ReadonlyArray<CloudBulkReadOverlay>;
  readonly bulkClears: ReadonlyArray<CloudBulkClearOverlay>;
}

export interface CloudNotificationsState {
  /**
   * Keyed by `entryId` ALONE. An entry is an immutable occurrence, so a key
   * identifies one occurrence for its whole life - a reopen arrives as a
   * different key, never as an edit of this one. `originHostId` is display
   * metadata riding on the row and is deliberately not part of the key: the
   * same feed is served whichever host relays it.
   *
   * Sparse on purpose: a snapshot can drop an id while a delayed native
   * activation still asks for it.
   */
  readonly rows: Readonly<
    Partial<Record<string, HostNotificationsCloudFeedRowV114>>
  >;
  readonly summary: HostNotificationsCloudFeedSummary | null;
  /** Last accepted unprojected server snapshot (kept rows + kept summary), kept
   * separate from `rows`/`summary` so overlay TTL expiry, confirmation
   * reprojection, arrival detection, and cold-start replica writes use server
   * truth rather than projected display state. */
  readonly rawSnapshot: CloudNotificationsRawSnapshot | null;
  /** The cloud's per-user change sequence, as of the last snapshot. This is
   * what a bulk mutation names as the feed the user was looking at. */
  readonly version: number | null;
  /**
   * The feed version of the copy these rows are, whatever painted them: a
   * live snapshot's `version`, or the `sourceGeneration` a replica seed was
   * stored with. `null` while no copy is shown or its version is unknown.
   * Rows kept for a new relay session keep it: they are still that copy.
   * The host's local feed hears it (`cloudLanePresence.copyVersion`) so that,
   * while this lane does not serve, it sends only what may differ from this
   * copy (`copyDelta`). Unlike `version` it is never what a bulk mutation names.
   */
  readonly copyVersion: number | null;
  /** A cloud feed is authoritative only after this session has received a
   * complete snapshot. Until then an in-progress retry must not masquerade as
   * a usable feed. */
  readonly hasSnapshot: boolean;
  /**
   * Where the painted `rows` and `summary` came from. `live` rows were a
   * relay snapshot, this session's or one before a reconnect kept them;
   * `replica` rows were seeded from the replica tier. A replica seed never
   * overwrites live rows, which are at least as new, and revoking the seed
   * drops only rows it painted.
   */
  readonly paintedFrom: "none" | "replica" | "live";
  /** Increments whenever ownership changes, so a late command from an old
   * host/session cannot change the replacement session's presentation. */
  readonly sessionEpoch: number;
  /** Increments only on full `reset()` (account switch / teardown), never on
   * same-account peer switches (`retainRowsForNewSession`), so late mutation
   * settlements from before a reset cannot paint into a replacement session. */
  readonly overlayEpoch: number;
  /**
   * Counts each time the lane starts serving (`selectCloudLaneServing` turns
   * true) by any path, a reconnect that keeps `sessionEpoch` included. Never
   * reused, so an answer to a write sent while the lane served one generation
   * cannot be mistaken for the next.
   */
  readonly servingGeneration: number;
  /** The account that owns this session's rows, including a replica seed.
   * Auth may switch before the provider tears the old session down. */
  readonly accountId: string | null;
  /**
   * Entries whose view-consumption mark-read the server ACCEPTED this session.
   *
   * Keyed on the outcome, not the attempt: a marker the server took is durable
   * (set-once, min-merged), so re-sending it could only ever be a no-op - while
   * a snapshot that keeps replaying the row as unread would otherwise re-arm
   * the fan-out on every frame. Suppressing on success is what makes a lagging
   * or replaying feed cost nothing; failures deliberately stay retryable.
   */
  readonly entityReadSucceeded: ReadonlySet<string>;
  /**
   * Per-entry retry state for view-consumption marks that have NOT yet been
   * accepted. An entry present here is either in flight
   * (`nextEligibleAt === Infinity`) or waiting out its backoff, and in both
   * cases is invisible to fresh discovery - which is what keeps at most one
   * attempt per entry alive at a time.
   */
  readonly entityReadRetries: Readonly<
    Partial<Record<string, CloudEntityReadRetry>>
  >;
  readonly connectionState: CloudNotificationsConnectionState;
  /** Only an INCOMPATIBLE close ends negotiation. Reset and startup also look unavailable. */
  readonly refusedFeedClientId: string | null;
  readonly mutationOverlay: CloudMutationOverlay;
  /**
   * Read marks owed to the server, by entry id: of an activation that ran
   * without holding its entry (a push tapped before its row reached this
   * window), and of a row read while the server could not take it. The row
   * shows read meanwhile, for as long as the app is open. Each waits for
   * the lane to serve the account the click was made in and goes only to that
   * account; an entry for another account is dropped once a different one is
   * served. A click made before any account was known owes its mark to no
   * account until the served feed holds its row. Not cleared by `reset`: the
   * stream opening for the click's own account resets the store first. A mark
   * settles only on the server applying it: a row reading as read may be a
   * local optimistic write, which proves nothing.
   */
  readonly occurrenceReads: Readonly<
    Partial<Record<string, CloudOccurrenceRead>>
  >;
  /** Not cleared by `reset`, like `occurrenceReads`. */
  readonly occurrenceDelivery: CloudOccurrenceDelivery;
  queueOccurrenceRead(entryId: string, accountId: string | null): void;
  /**
   * Records where marks can go now. A change starts a new generation and
   * sends every failed mark again.
   */
  observeOccurrenceDelivery(key: string | null): void;
  /** Marks the entry sending; the attempt's id, `null` if it is not queued. */
  beginOccurrenceReadAttempt(entryId: string): number | null;
  /**
   * Settles an attempt. A stale attempt is ignored. Applied drops the entry.
   * A failure goes back to pending when delivery is open in a newer
   * generation than the attempt's, and otherwise waits for the next change.
   */
  finishOccurrenceReadAttempt(input: {
    readonly entryId: string;
    readonly attempt: number;
    readonly applied: boolean;
  }): void;
  dropOccurrenceReads(entryIds: ReadonlyArray<string>): void;
  applySnapshot(input: {
    readonly rows: ReadonlyArray<HostNotificationsCloudFeedRowV114>;
    readonly summary: HostNotificationsCloudFeedSummary;
    readonly version: number;
  }): ReadonlyArray<HostNotificationsCloudFeedRowV114> | null;
  /**
   * Paints the replica tier's copy of the feed before this session's first
   * snapshot. A no-op once a snapshot landed. It leaves `hasSnapshot` false
   * and `version` null, so the seeded rows are never authoritative: no bulk
   * mutation names them, they raise no arrival, and the first snapshot
   * replaces them wholesale. `sourceGeneration` is the feed version the page
   * was stored with, and becomes `copyVersion`.
   */
  seedFromReplica(input: {
    readonly accountId: string;
    readonly rows: ReadonlyArray<HostNotificationsCloudFeedRowV114>;
    readonly summary: HostNotificationsCloudFeedSummary;
    readonly sourceGeneration: number | null;
  }): void;
  /** The replica no longer admits its page: drop the rows it seeded, and the
   * copy version with them. A live snapshot, once held, is the feed's own
   * and stays. */
  revokeReplicaSeed(): void;
  /** Optimistic set-once marker application. Records an in-flight read overlay
   * so pre-write snapshots cannot revert the row before the mutation settles. */
  markReadLocally(entryId: string, readAt: number): void;
  /** Optimistically covers the whole raw snapshot summary, including unread
   * entries omitted from `rows` because this client cannot render them. */
  markAllReadLocally(readAt: number): void;
  /** One atomic step for a view-consumption fan-out: claim every entry as
   * in-flight and apply its optimistic marker in a single write, so no
   * subscriber can observe the new rows before the claim is visible. */
  beginEntityRead(entryIds: ReadonlyArray<string>, readAt: number): void;
  /** Registers a request-scoped in-flight entry read overlay so overlapping
   * reads settle independently by token. */
  beginEntryReadOverlay(input: {
    readonly entryId: string;
    readonly readAt: number;
    readonly token: string;
    readonly accountId: string | null;
    readonly overlayEpoch: number;
  }): void;
  /** Pins an entry read overlay to the confirmed merge version until a
   * snapshot at or above that version arrives. */
  confirmEntryReadOverlay(input: {
    readonly entryId: string;
    readonly version: number;
    readonly readAt: number;
    readonly token: string | null;
    readonly accountId: string | null;
    readonly overlayEpoch: number;
  }): void;
  /** Drops only the matching in-flight entry read token on failure so
   * overlapping pending reads and confirmed floors stay intact. */
  dropEntryReadOverlay(input: {
    readonly entryId: string;
    readonly token: string | null;
    readonly accountId: string | null;
    readonly overlayEpoch: number;
  }): void;
  /** Pins a confirmed clear overlay and hides the row immediately while the
   * painted snapshot lags `version`. */
  confirmEntryClearOverlay(input: {
    readonly entryId: string;
    readonly version: number;
    readonly accountId: string | null;
    readonly overlayEpoch: number;
  }): void;
  /** Pins an in-flight bulk mark-all-read overlay to the confirmed version. */
  confirmBulkReadOverlay(input: {
    readonly version: number;
    readonly readAt: number;
    readonly accountId: string | null;
    readonly overlayEpoch: number;
  }): void;
  /** Drops an in-flight bulk mark-all-read overlay on failure or unsupported
   * fallback so the next snapshot reconciles. */
  dropBulkReadOverlay(input: {
    readonly readAt: number;
    readonly accountId: string | null;
    readonly overlayEpoch: number;
  }): void;
  /** Pins a confirmed bulk clear-all overlay and hides covered rows/summary
   * counts immediately while the painted snapshot lags `version`. */
  confirmBulkClearOverlay(input: {
    readonly scope: CloudBulkClearScope;
    readonly version: number;
    readonly accountId: string | null;
    readonly overlayEpoch: number;
  }): void;
  /** The server took the marker: stop retrying it, and never rediscover it. */
  recordEntityReadSuccess(entryId: string): void;
  /** The server did not take it: count the attempt and park the entry until
   * `nextEligibleAt`. */
  recordEntityReadFailure(entryId: string, nextEligibleAt: number): void;
  /** Drop retry state for an entry the feed no longer carries - a mark for a
   * row that is gone has nothing left to converge on. */
  clearEntityReadRetries(entryIds: ReadonlyArray<string>): void;
  setConnectionState(state: CloudNotificationsConnectionState): void;
  /**
   * Starts a new relay session for the same account and keeps the painted rows
   * until its first snapshot replaces them. The rows stop being authoritative,
   * exactly as `reset` leaves them, so no bulk mutation names them and the
   * next snapshot raises no arrivals.
   */
  retainRowsForNewSession(): void;
  reset(): void;
}

export interface CloudEntityReadRetry {
  /** Failed attempts so far. `0` while the first attempt is in flight. */
  readonly attempts: number;
  /** `Infinity` while an attempt is in flight. */
  readonly nextEligibleAt: number;
}

/**
 * The entries a visit to `entity` should mark read, mirroring the host's
 * `hostNotificationsMarkEntityRead` SQL exactly:
 *
 * - `severity IN ('needs_action','done','failure')` - looking at a chat
 *   acknowledges its notification rows without resolving the underlying
 *   approval or interview workflow.
 * - `read_at IS NULL` - set-once markers never re-fire.
 * - entity clause: a chat visit matches that chat plus its Task-level rows;
 *   an epic visit matches `epic_id = ? AND chat_id IS NULL`, i.e. epic-level
 *   rows ONLY. A focused child is inside its Task and therefore covers the
 *   Task row, while visiting a Task must not mark sibling chats read.
 *
 * Visibility needs no clause here: a cloud snapshot is already the visible set.
 * Entries already accepted, in flight, or waiting out a backoff are excluded -
 * those are driven by `selectCloudEntityReadRetries` instead.
 */
export function selectCloudEntityReadTargets(
  state: Pick<
    CloudNotificationsState,
    "rows" | "entityReadSucceeded" | "entityReadRetries"
  >,
  entity: HostNotificationsEntityRef,
  originHostId: string | null,
): ReadonlyArray<string> {
  const targets: string[] = [];
  for (const row of Object.values(state.rows)) {
    if (row === undefined) continue;
    const { entry } = row;
    if (!countsTowardEntityUnread(entry)) continue;
    // A focused tile supplies its bound host and must only acknowledge that
    // exact lineage. An epic-only surface has no host binding, so it retains
    // the existing epic-level behavior across visible origins.
    if (originHostId !== null && row.originHostId !== originHostId) continue;
    if (state.entityReadSucceeded.has(row.entryId)) continue;
    if (Object.hasOwn(state.entityReadRetries, row.entryId)) continue;
    const matchesEntity =
      entry.epicId === entity.epicId &&
      (entry.chatId === null || entry.chatId === entity.chatId);
    if (!matchesEntity) continue;
    targets.push(row.entryId);
  }
  return targets;
}

/**
 * Entries whose backoff has elapsed and are due another attempt.
 *
 * Deliberately NOT filtered on the row's local `readAt`: the optimistic marker
 * was already applied when the attempt began, so re-deriving retries from the
 * rows would make every failure permanently invisible. Retry state is the
 * record of what the server has not yet accepted; the local marker only says
 * what the user has been shown.
 */
export function selectCloudEntityReadRetries(
  state: Pick<CloudNotificationsState, "rows" | "entityReadRetries">,
  now: number,
): {
  readonly due: ReadonlyArray<string>;
  readonly dropped: ReadonlyArray<string>;
} {
  const due: string[] = [];
  const dropped: string[] = [];
  for (const [entryId, retry] of Object.entries(state.entityReadRetries)) {
    if (!Object.hasOwn(state.rows, cloudNotificationFeedId(entryId))) {
      dropped.push(entryId);
      continue;
    }
    if (retry !== undefined && retry.nextEligibleAt <= now) due.push(entryId);
  }
  return { due, dropped };
}

/**
 * Whether the cloud lane is delivering this client's cloud rows right now:
 * its snapshot has landed and it stays connected. While it is not, the GUI
 * still holds the rows it last received, and the host serves its own origin.
 */
/**
 * Which generation the lane serves: the account, relay session and serving
 * generation, `null` while it does not serve. Any change is the lane serving
 * anew.
 */
export function selectCloudServingKey(
  state: Pick<
    CloudNotificationsState,
    | "hasSnapshot"
    | "connectionState"
    | "accountId"
    | "sessionEpoch"
    | "servingGeneration"
  >,
): string | null {
  if (!selectCloudLaneServing(state) || state.accountId === null) return null;
  return `${state.accountId}:${String(state.sessionEpoch)}:${String(state.servingGeneration)}`;
}

export function selectCloudLaneServing(
  state: Pick<CloudNotificationsState, "hasSnapshot" | "connectionState">,
): boolean {
  return state.hasSnapshot && state.connectionState === "connected";
}

export function cloudNotificationFeedId(entryId: string): string {
  return `cloud:${encodeURIComponent(entryId)}`;
}

function rowKey(
  row: Pick<HostNotificationsCloudFeedRowV114, "entryId">,
): string {
  return cloudNotificationFeedId(row.entryId);
}

/**
 * What reading a row takes off the kept summary: the relay summary's own
 * predicates (the seam's `needsAttention`), and nothing for a bot row, which
 * the kept summary already leaves out.
 */
function countedOnRead(row: HostNotificationsCloudFeedRowV114): {
  readonly unread: number;
  readonly attention: number;
} {
  if (isBotNotification(row.entry)) return { unread: 0, attention: 0 };
  return notificationSummaryContribution(row.entry, EVERY_SEVERITY_COUNTED);
}

/** The painted feed with `row`, which it shows unread, read at `readAt`. */
function readPaint(
  state: Pick<CloudNotificationsState, "rows" | "summary">,
  row: HostNotificationsCloudFeedRowV114,
  readAt: number,
): Pick<CloudNotificationsState, "rows" | "summary"> {
  const counted = countedOnRead(row);
  const { summary } = state;
  return {
    rows: {
      ...state.rows,
      [rowKey(row)]: { ...row, entry: { ...row.entry, readAt } },
    },
    summary:
      summary === null
        ? null
        : {
            ...summary,
            unreadCount: Math.max(0, summary.unreadCount - counted.unread),
            attentionCount: Math.max(
              0,
              summary.attentionCount - counted.attention,
            ),
          },
  };
}

function isDroppedCloudRow(row: HostNotificationsCloudFeedRowV114): boolean {
  return isDroppedNotification(row.entry, row.entryId);
}

/** The rows this client keeps, and the summary less what the dropped ones
 * counted, so the bell never counts a row the center will not show, and less
 * what the kept bot rows counted, which the center lists uncounted. */
function keptCloudFeed(
  previous: CloudNotificationsState["rows"],
  input: {
    readonly rows: ReadonlyArray<HostNotificationsCloudFeedRowV114>;
    readonly summary: HostNotificationsCloudFeedSummary;
  },
): {
  readonly rows: ReadonlyArray<HostNotificationsCloudFeedRowV114>;
  readonly summary: HostNotificationsCloudFeedSummary;
} {
  const rows: HostNotificationsCloudFeedRowV114[] = [];
  let { totalCount, unreadCount, attentionCount } = input.summary;
  for (const row of input.rows) {
    const dropped = isDroppedCloudRow(row);
    if (!dropped) {
      // A fresh snapshot re-decodes the whole page. Retain equal entries
      // (including payloads under new read markers) across that boundary.
      const kept = replaceEqualDeep(previous[rowKey(row)], row);
      knownFeedPayload(kept.entry);
      const chatId = notificationEntityFromHostEntry(kept.entry)?.chatId;
      rows.push(
        chatId === undefined || chatId === kept.entry.chatId
          ? kept
          : replaceEqualDeep(previous[rowKey(row)], {
              ...kept,
              entry: { ...kept.entry, chatId },
            }),
      );
    }
    if (!dropped && !isBotNotification(row.entry)) continue;
    const counted = notificationSummaryContribution(
      row.entry,
      EVERY_SEVERITY_COUNTED,
    );
    if (dropped) totalCount -= 1;
    unreadCount -= counted.unread;
    attentionCount -= counted.attention;
  }
  return {
    rows,
    summary: {
      totalCount: Math.max(0, totalCount),
      unreadCount: Math.max(0, unreadCount),
      attentionCount: Math.max(0, attentionCount),
    },
  };
}

function emptyMutationOverlay(accountId: string | null): CloudMutationOverlay {
  return {
    accountId,
    entryReads: {},
    entryClears: {},
    bulkReads: [],
    bulkClears: [],
  };
}

const LOCAL_ENTRY_READ_TOKEN = "local";
const ENTITY_READ_TOKEN = "entity-read";
/** A read in `occurrenceReads`: shown until the server applies it. */
const OWED_READ_TOKEN = "owed";

function readOwnRecordEntry<T>(
  record: Readonly<Partial<Record<string, T>>>,
  key: string,
): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function defineOwnRecordEntry<T>(
  target: Partial<Record<string, T>>,
  key: string,
  value: T,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function setOwnRecordEntry<T>(
  record: Readonly<Partial<Record<string, T>>>,
  key: string,
  value: T,
): Partial<Record<string, T>> {
  const next: Partial<Record<string, T>> = { ...record };
  defineOwnRecordEntry(next, key, value);
  return next;
}

function deleteOwnRecordEntry<T>(
  record: Readonly<Partial<Record<string, T>>>,
  key: string,
): Partial<Record<string, T>> {
  const next: Partial<Record<string, T>> = { ...record };
  if (Object.hasOwn(next, key)) delete next[key];
  return next;
}

function stripPendingEntryReadToken(
  overlay: CloudMutationOverlay,
  token: string,
): CloudMutationOverlay {
  if (Object.keys(overlay.entryReads).length === 0) return overlay;
  let changed = false;
  const entryReads: Partial<Record<string, CloudEntryReadOverlay>> = {};
  for (const [entryId, item] of Object.entries(overlay.entryReads)) {
    if (item === undefined) continue;
    const nextEntryRead = removePendingEntryRead(item, token);
    if (nextEntryRead !== item) changed = true;
    if (nextEntryRead !== null) {
      defineOwnRecordEntry(entryReads, entryId, nextEntryRead);
    }
  }
  return changed ? { ...overlay, entryReads } : overlay;
}

// A pending read can project a new wrapper around the same raw entry on
// every clear or expiry. Share against the previous visible rows only.
function rowsRecordFromList(
  previous: CloudNotificationsState["rows"] | null,
  rowList: ReadonlyArray<HostNotificationsCloudFeedRowV114>,
): Partial<Record<string, HostNotificationsCloudFeedRowV114>> {
  const rows: Partial<Record<string, HostNotificationsCloudFeedRowV114>> = {};
  for (const row of rowList) {
    const key = rowKey(row);
    // Compare the visible row for marker overlays. A changed row already
    // carries the payload validated at ingress, so keep that exact object.
    const prior = previous?.[key];
    rows[key] =
      prior !== undefined && replaceEqualDeep(prior, row) === prior
        ? prior
        : row;
  }
  return rows;
}

function buildEntryReadOverlay(
  confirmed: CloudConfirmedEntryRead | null,
  pending: ReadonlyArray<CloudPendingEntryRead>,
): CloudEntryReadOverlay | null {
  if (confirmed === null && pending.length === 0) return null;
  let readAt = confirmed?.readAt ?? Number.POSITIVE_INFINITY;
  let expiresAt = confirmed?.expiresAt ?? 0;
  for (const item of pending) {
    if (item.readAt < readAt) readAt = item.readAt;
    if (item.expiresAt > expiresAt) expiresAt = item.expiresAt;
  }
  return {
    readAt,
    floor: confirmed !== null ? confirmed.floor : null,
    expiresAt,
    confirmed,
    pending,
  };
}

function upsertPendingEntryRead(
  existing: CloudEntryReadOverlay | undefined,
  pendingRead: CloudPendingEntryRead,
  replaceLocal: boolean,
): CloudEntryReadOverlay {
  const basePending = existing?.pending ?? [];
  const nextPending: CloudPendingEntryRead[] = [];
  for (const item of basePending) {
    if (item.token === pendingRead.token) continue;
    if (replaceLocal && item.token === LOCAL_ENTRY_READ_TOKEN) continue;
    nextPending.push(item);
  }
  nextPending.push(pendingRead);
  const built = buildEntryReadOverlay(existing?.confirmed ?? null, nextPending);
  if (built === null) {
    return {
      readAt: pendingRead.readAt,
      floor: null,
      expiresAt: pendingRead.expiresAt,
      confirmed: null,
      pending: [pendingRead],
    };
  }
  return built;
}

function removePendingEntryRead(
  existing: CloudEntryReadOverlay | undefined,
  token: string,
): CloudEntryReadOverlay | null {
  if (existing === undefined) return null;
  const nextPending = existing.pending.filter((item) => item.token !== token);
  if (nextPending.length === existing.pending.length) return existing;
  return buildEntryReadOverlay(existing.confirmed, nextPending);
}

function withEntryReadOverlay(
  baseOverlay: CloudMutationOverlay,
  entryId: string,
  nextEntryRead: CloudEntryReadOverlay | null,
): CloudMutationOverlay {
  const entryReads =
    nextEntryRead === null
      ? deleteOwnRecordEntry(baseOverlay.entryReads, entryId)
      : setOwnRecordEntry(baseOverlay.entryReads, entryId, nextEntryRead);
  return { ...baseOverlay, entryReads };
}

/**
 * `overlay` with every read owed to `accountId` for one of `rows`. It has no
 * expiry: the person read the row, and only the server's own answer says
 * more. A server-ended row is left as the cloud has it.
 */
function withOwedReads(
  overlay: CloudMutationOverlay,
  owed: CloudNotificationsState["occurrenceReads"],
  accountId: string | null,
  rows: CloudNotificationsState["rows"],
): CloudMutationOverlay {
  let next = overlay;
  for (const [entryId, read] of Object.entries(owed)) {
    const row = rows[cloudNotificationFeedId(entryId)];
    if (
      read === undefined ||
      read.accountId === null ||
      read.accountId !== accountId ||
      row === undefined ||
      isServerEndedCloudNotificationKind(row.entry.kind)
    )
      continue;
    const existing = readOwnRecordEntry(next.entryReads, entryId);
    if (existing?.pending.some(({ token }) => token === OWED_READ_TOKEN))
      continue;
    next = withEntryReadOverlay(
      next,
      entryId,
      upsertPendingEntryRead(
        existing,
        {
          token: OWED_READ_TOKEN,
          readAt: read.readAt,
          expiresAt: Number.POSITIVE_INFINITY,
        },
        false,
      ),
    );
  }
  return next;
}

/** The painted feed with each row `overlay` holds an owed read for read. */
function paintOwedReads(
  painted: Pick<CloudNotificationsState, "rows" | "summary">,
  overlay: CloudMutationOverlay,
): Pick<CloudNotificationsState, "rows" | "summary"> {
  let next = { rows: painted.rows, summary: painted.summary };
  for (const [entryId, read] of Object.entries(overlay.entryReads)) {
    const row = next.rows[cloudNotificationFeedId(entryId)];
    const owed = read?.pending.find(({ token }) => token === OWED_READ_TOKEN);
    if (owed !== undefined && row?.entry.readAt === null)
      next = readPaint(next, row, owed.readAt);
  }
  return next;
}

/** Ends the owed reads of `entryIds`, applied or no longer to be sent. */
function withoutOwedReads(
  state: Pick<CloudNotificationsState, "occurrenceReads" | "mutationOverlay">,
  entryIds: ReadonlyArray<string>,
): Pick<CloudNotificationsState, "occurrenceReads" | "mutationOverlay"> {
  const occurrenceReads = { ...state.occurrenceReads };
  let { mutationOverlay } = state;
  for (const entryId of entryIds) {
    delete occurrenceReads[entryId];
    const existing = readOwnRecordEntry(mutationOverlay.entryReads, entryId);
    const next = removePendingEntryRead(existing, OWED_READ_TOKEN);
    if (existing !== undefined && next !== existing)
      mutationOverlay = withEntryReadOverlay(mutationOverlay, entryId, next);
  }
  return { occurrenceReads, mutationOverlay };
}

function confirmEntryReadInOverlay(input: {
  readonly baseOverlay: CloudMutationOverlay;
  readonly entryId: string;
  readonly version: number;
  readonly readAt: number;
  readonly token: string | null;
  readonly currentVersion: number | null;
  readonly now: number;
}): {
  readonly overlay: CloudMutationOverlay;
  readonly effectiveReadAt: number | null;
} {
  const existing = readOwnRecordEntry(
    input.baseOverlay.entryReads,
    input.entryId,
  );
  const existingConfirmed = existing?.confirmed ?? null;
  const tokenToDrop = input.token ?? LOCAL_ENTRY_READ_TOKEN;
  const remainingPending = (existing?.pending ?? []).filter(
    (item) =>
      item.token !== tokenToDrop && item.token !== LOCAL_ENTRY_READ_TOKEN,
  );
  if (input.currentVersion !== null && input.currentVersion >= input.version) {
    const retainedConfirmed =
      existingConfirmed !== null &&
      existingConfirmed.floor > input.currentVersion
        ? existingConfirmed
        : null;
    return {
      overlay: withEntryReadOverlay(
        input.baseOverlay,
        input.entryId,
        buildEntryReadOverlay(retainedConfirmed, remainingPending),
      ),
      effectiveReadAt: null,
    };
  }
  const effectiveReadAt = Math.min(
    existing?.readAt ?? input.readAt,
    input.readAt,
  );
  const floor =
    existingConfirmed !== null
      ? Math.max(existingConfirmed.floor, input.version)
      : input.version;
  return {
    overlay: withEntryReadOverlay(
      input.baseOverlay,
      input.entryId,
      buildEntryReadOverlay(
        {
          readAt: effectiveReadAt,
          floor,
          expiresAt: input.now + CLOUD_MUTATION_OVERLAY_TTL_MS,
        },
        remainingPending,
      ),
    ),
    effectiveReadAt,
  };
}

function sameStringSet(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function sameBulkClearScope(
  a: CloudBulkClearScope,
  b: CloudBulkClearScope,
): boolean {
  return (
    a.coveredOffWindowTotal === b.coveredOffWindowTotal &&
    a.coveredOffWindowUnread === b.coveredOffWindowUnread &&
    a.coveredOffWindowAttention === b.coveredOffWindowAttention &&
    sameStringSet(a.coveredEntryIds, b.coveredEntryIds)
  );
}

function mergeBulkClearOverlay(
  bulkClears: ReadonlyArray<CloudBulkClearOverlay>,
  scope: CloudBulkClearScope,
  version: number,
  expiresAt: number,
): ReadonlyArray<CloudBulkClearOverlay> {
  const duplicateIndex = bulkClears.findIndex((existing) =>
    sameBulkClearScope(existing, scope),
  );
  if (duplicateIndex === -1) {
    return [...bulkClears, { ...scope, floor: version, expiresAt }];
  }
  return bulkClears.map((existing, index) =>
    index === duplicateIndex
      ? {
          ...existing,
          floor: Math.max(existing.floor, version),
          expiresAt: Math.max(existing.expiresAt, expiresAt),
        }
      : existing,
  );
}

function applyBulkClearWithoutRawSnapshot(
  currentRows: CloudNotificationsState["rows"],
  currentSummary: HostNotificationsCloudFeedSummary | null,
  scope: CloudBulkClearScope,
): {
  readonly rows: Partial<Record<string, HostNotificationsCloudFeedRowV114>>;
  readonly summary: HostNotificationsCloudFeedSummary | null;
} {
  const rows: Partial<Record<string, HostNotificationsCloudFeedRowV114>> = {};
  let removedTotal = 0;
  let removedUnread = 0;
  let removedAttention = 0;
  let remainingVisibleTotal = 0;
  let remainingVisibleUnread = 0;
  let remainingVisibleAttention = 0;
  for (const [key, row] of Object.entries(currentRows)) {
    if (row === undefined) continue;
    const counted = notificationSummaryContribution(
      row.entry,
      EVERY_SEVERITY_COUNTED,
    );
    if (scope.coveredEntryIds.has(row.entryId)) {
      removedTotal += 1;
      removedUnread += counted.unread;
      removedAttention += counted.attention;
      continue;
    }
    rows[key] = row;
    remainingVisibleTotal += 1;
    remainingVisibleUnread += counted.unread;
    remainingVisibleAttention += counted.attention;
  }
  if (currentSummary === null) return { rows, summary: null };
  const totalCount = Math.max(
    remainingVisibleTotal,
    currentSummary.totalCount - removedTotal - scope.coveredOffWindowTotal,
  );
  const unreadCount = Math.min(
    totalCount,
    Math.max(
      remainingVisibleUnread,
      currentSummary.unreadCount - removedUnread - scope.coveredOffWindowUnread,
    ),
  );
  const attentionCount = Math.min(
    unreadCount,
    Math.max(
      remainingVisibleAttention,
      currentSummary.attentionCount -
        removedAttention -
        scope.coveredOffWindowAttention,
    ),
  );
  return { rows, summary: { totalCount, unreadCount, attentionCount } };
}

/** Whether `entryId` is hidden by a confirmed entry or bulk clear overlay. */
export function isCloudEntryClearedInOverlay(
  entryId: string,
  overlay: CloudMutationOverlay,
): boolean {
  return (
    readOwnRecordEntry(overlay.entryClears, entryId) !== undefined ||
    overlay.bulkClears.some((bulk) => bulk.coveredEntryIds.has(entryId))
  );
}

/** Whether `entryId` has a confirmed read overlay awaiting the version floor. */
export function hasConfirmedCloudEntryReadOverlay(
  entryId: string,
  overlay: CloudMutationOverlay,
): boolean {
  return (
    (readOwnRecordEntry(overlay.entryReads, entryId)?.confirmed ?? null) !==
    null
  );
}

const SERVER_ENDED_CLOUD_NOTIFICATION_KINDS: ReadonlySet<string> = new Set([
  "a2a.review.pending",
]);

/**
 * Whether only the cloud ends an entry of `kind`: a team's waiting review
 * count stays until its queue empties, closes, or stops being the reader's.
 * The cloud skips such an entry in every bulk clear and mark-all-read, and
 * takes nothing but a read marker for it by id. Mirrors the cloud's
 * `SERVER_ENDED_NOTIFICATION_KINDS`.
 */
export function isServerEndedCloudNotificationKind(kind: string): boolean {
  return SERVER_ENDED_CLOUD_NOTIFICATION_KINDS.has(kind);
}

/** Captures the visible rows and off-window summary counts covered by a
 * bulk `clearAll` gesture at dispatch time, using the authoritative raw
 * snapshot when present so intermediate optimistic overlays do not skew it.
 * A server-ended row ({@link isServerEndedCloudNotificationKind}) is never
 * covered: the cloud leaves it in place, so hiding it here would show a
 * clear the cloud did not make. */
export function captureCloudBulkClearScope(
  state: Pick<CloudNotificationsState, "rows" | "summary" | "rawSnapshot">,
): CloudBulkClearScope {
  const rowList =
    state.rawSnapshot !== null
      ? state.rawSnapshot.rowList
      : Object.values(state.rows);
  const summary =
    state.rawSnapshot !== null ? state.rawSnapshot.summary : state.summary;
  const coveredEntryIds = new Set<string>();
  for (const row of rowList) {
    if (
      row !== undefined &&
      !isServerEndedCloudNotificationKind(row.entry.kind)
    ) {
      coveredEntryIds.add(row.entryId);
    }
  }
  const visible = visibleSummaryCounts(rowList);
  return {
    coveredEntryIds,
    coveredOffWindowTotal:
      summary === null ? 0 : Math.max(0, summary.totalCount - visible.total),
    coveredOffWindowUnread:
      summary === null ? 0 : Math.max(0, summary.unreadCount - visible.unread),
    coveredOffWindowAttention:
      summary === null
        ? 0
        : Math.max(0, summary.attentionCount - visible.attention),
  };
}

function overlayBaseForAccount(
  overlay: CloudMutationOverlay,
  accountId: string | null,
): CloudMutationOverlay {
  if (
    overlay.accountId !== null &&
    accountId !== null &&
    overlay.accountId !== accountId
  ) {
    return emptyMutationOverlay(accountId);
  }
  if (overlay.accountId === null && accountId !== null) {
    return { ...overlay, accountId };
  }
  return overlay;
}

function accountMatchesStore(
  storeAccountId: string | null,
  inputAccountId: string | null,
): boolean {
  return (
    storeAccountId === null ||
    inputAccountId === null ||
    storeAccountId === inputAccountId
  );
}

function isOverlayEmpty(overlay: CloudMutationOverlay): boolean {
  return (
    Object.keys(overlay.entryReads).length === 0 &&
    Object.keys(overlay.entryClears).length === 0 &&
    overlay.bulkReads.length === 0 &&
    overlay.bulkClears.length === 0
  );
}

function isBelowFloor(
  floor: number | null,
  snapshotVersion: number | null,
): boolean {
  return floor === null || snapshotVersion === null || snapshotVersion < floor;
}

function pruneEntryReadOverlays(
  entryReads: CloudMutationOverlay["entryReads"],
  snapshotVersion: number | null,
  now: number,
): {
  readonly value: Partial<Record<string, CloudEntryReadOverlay>>;
  readonly changed: boolean;
} {
  let changed = false;
  const next: Partial<Record<string, CloudEntryReadOverlay>> = {};
  for (const [entryId, item] of Object.entries(entryReads)) {
    if (item === undefined) continue;
    const nextPending = item.pending.filter(
      (pending) => pending.expiresAt > now,
    );
    const nextConfirmed =
      item.confirmed !== null &&
      item.confirmed.expiresAt > now &&
      isBelowFloor(item.confirmed.floor, snapshotVersion)
        ? item.confirmed
        : null;
    if (
      nextPending.length === item.pending.length &&
      nextConfirmed === item.confirmed
    ) {
      defineOwnRecordEntry(next, entryId, item);
      continue;
    }
    changed = true;
    const rebuilt = buildEntryReadOverlay(nextConfirmed, nextPending);
    if (rebuilt !== null) defineOwnRecordEntry(next, entryId, rebuilt);
  }
  return { value: next, changed };
}

function pruneEntryClearOverlays(
  entryClears: CloudMutationOverlay["entryClears"],
  snapshotVersion: number | null,
  now: number,
): {
  readonly value: Partial<Record<string, CloudEntryClearOverlay>>;
  readonly changed: boolean;
} {
  let changed = false;
  const next: Partial<Record<string, CloudEntryClearOverlay>> = {};
  for (const [entryId, item] of Object.entries(entryClears)) {
    if (item === undefined) continue;
    if (item.expiresAt <= now || !isBelowFloor(item.floor, snapshotVersion)) {
      changed = true;
      continue;
    }
    defineOwnRecordEntry(next, entryId, item);
  }
  return { value: next, changed };
}

function pruneMutationOverlay(
  overlay: CloudMutationOverlay,
  snapshotVersion: number | null,
  now: number,
): CloudMutationOverlay {
  if (isOverlayEmpty(overlay)) return overlay;
  const entryReads = pruneEntryReadOverlays(
    overlay.entryReads,
    snapshotVersion,
    now,
  );
  const entryClears = pruneEntryClearOverlays(
    overlay.entryClears,
    snapshotVersion,
    now,
  );
  const bulkReads = overlay.bulkReads.filter(
    (item) => item.expiresAt > now && isBelowFloor(item.floor, snapshotVersion),
  );
  const bulkClears = overlay.bulkClears.filter(
    (item) => item.expiresAt > now && isBelowFloor(item.floor, snapshotVersion),
  );
  const changed =
    entryReads.changed ||
    entryClears.changed ||
    bulkReads.length !== overlay.bulkReads.length ||
    bulkClears.length !== overlay.bulkClears.length;
  if (!changed) return overlay;
  return {
    accountId: overlay.accountId,
    entryReads: entryReads.value,
    entryClears: entryClears.value,
    bulkReads,
    bulkClears,
  };
}

function soonestOverlayExpiry(overlay: CloudMutationOverlay): number | null {
  let soonest = Number.POSITIVE_INFINITY;
  for (const item of Object.values(overlay.entryReads)) {
    if (item === undefined) continue;
    if (item.confirmed !== null && item.confirmed.expiresAt < soonest) {
      soonest = item.confirmed.expiresAt;
    }
    for (const pending of item.pending) {
      if (pending.expiresAt < soonest) soonest = pending.expiresAt;
    }
  }
  for (const item of Object.values(overlay.entryClears)) {
    if (item !== undefined && item.expiresAt < soonest) {
      soonest = item.expiresAt;
    }
  }
  for (const item of overlay.bulkReads) {
    if (item.expiresAt < soonest) soonest = item.expiresAt;
  }
  for (const item of overlay.bulkClears) {
    if (item.expiresAt < soonest) soonest = item.expiresAt;
  }
  return Number.isFinite(soonest) ? soonest : null;
}

function resolveOverlayReadAt(
  entryId: string,
  overlay: CloudMutationOverlay,
): number | null {
  let readAt: number | null =
    readOwnRecordEntry(overlay.entryReads, entryId)?.readAt ?? null;
  for (const bulk of overlay.bulkReads) {
    if (!bulk.coveredEntryIds.has(entryId)) continue;
    readAt = readAt === null ? bulk.readAt : Math.min(readAt, bulk.readAt);
  }
  return readAt;
}

function projectSnapshotWithOverlay(
  keptRows: ReadonlyArray<HostNotificationsCloudFeedRowV114>,
  keptSummary: HostNotificationsCloudFeedSummary,
  overlay: CloudMutationOverlay,
): {
  readonly rows: ReadonlyArray<HostNotificationsCloudFeedRowV114>;
  readonly summary: HostNotificationsCloudFeedSummary;
} {
  if (isOverlayEmpty(overlay)) {
    return { rows: keptRows, summary: keptSummary };
  }
  const projectedRows: HostNotificationsCloudFeedRowV114[] = [];
  let totalCount = keptSummary.totalCount;
  let unreadCount = keptSummary.unreadCount;
  let attentionCount = keptSummary.attentionCount;
  let remainingVisibleTotal = 0;
  let remainingVisibleUnread = 0;
  let remainingVisibleAttention = 0;

  for (const row of keptRows) {
    const cleared = isCloudEntryClearedInOverlay(row.entryId, overlay);
    const rawContribution = notificationSummaryContribution(
      row.entry,
      EVERY_SEVERITY_COUNTED,
    );
    if (cleared) {
      totalCount -= 1;
      unreadCount -= rawContribution.unread;
      attentionCount -= rawContribution.attention;
      continue;
    }
    let projectedRow = row;
    if (row.entry.readAt === null) {
      const overlayReadAt = resolveOverlayReadAt(row.entryId, overlay);
      if (overlayReadAt !== null) {
        projectedRow = {
          ...row,
          entry: { ...row.entry, readAt: overlayReadAt },
        };
        unreadCount -= rawContribution.unread;
        attentionCount -= rawContribution.attention;
      }
    }
    projectedRows.push(projectedRow);
    remainingVisibleTotal += 1;
    const finalContribution = notificationSummaryContribution(
      projectedRow.entry,
      EVERY_SEVERITY_COUNTED,
    );
    remainingVisibleUnread += finalContribution.unread;
    remainingVisibleAttention += finalContribution.attention;
  }

  let maxOffWindowClearTotal = 0;
  let maxOffWindowClearUnread = 0;
  let maxOffWindowClearAttention = 0;
  for (const bulk of overlay.bulkClears) {
    maxOffWindowClearTotal = Math.max(
      maxOffWindowClearTotal,
      bulk.coveredOffWindowTotal,
    );
    maxOffWindowClearUnread = Math.max(
      maxOffWindowClearUnread,
      bulk.coveredOffWindowUnread,
    );
    maxOffWindowClearAttention = Math.max(
      maxOffWindowClearAttention,
      bulk.coveredOffWindowAttention,
    );
  }

  let maxOffWindowReadUnread = 0;
  let maxOffWindowReadAttention = 0;
  for (const bulk of overlay.bulkReads) {
    maxOffWindowReadUnread = Math.max(
      maxOffWindowReadUnread,
      bulk.coveredOffWindowUnread,
    );
    maxOffWindowReadAttention = Math.max(
      maxOffWindowReadAttention,
      bulk.coveredOffWindowAttention,
    );
  }

  totalCount = Math.max(
    remainingVisibleTotal,
    totalCount - maxOffWindowClearTotal,
  );
  unreadCount = Math.min(
    totalCount,
    Math.max(
      remainingVisibleUnread,
      unreadCount - Math.max(maxOffWindowClearUnread, maxOffWindowReadUnread),
    ),
  );
  attentionCount = Math.min(
    unreadCount,
    Math.max(
      remainingVisibleAttention,
      attentionCount -
        Math.max(maxOffWindowClearAttention, maxOffWindowReadAttention),
    ),
  );

  return {
    rows: projectedRows,
    summary: { totalCount, unreadCount, attentionCount },
  };
}

let occurrenceReadAttemptSequence = 0;

export const useCloudNotificationsStore = create<CloudNotificationsState>()(
  (set, get) => ({
    rows: {},
    summary: null,
    rawSnapshot: null,
    version: null,
    copyVersion: null,
    connectionState: "unavailable",
    refusedFeedClientId: null,
    mutationOverlay: emptyMutationOverlay(null),
    hasSnapshot: false,
    paintedFrom: "none",
    sessionEpoch: 0,
    overlayEpoch: 0,
    servingGeneration: 0,
    accountId: null,
    entityReadSucceeded: new Set<string>(),
    entityReadRetries: {},
    occurrenceReads: {},
    queueOccurrenceRead: (entryId, accountId) =>
      set((state) => {
        const readAt = Date.now();
        const occurrenceReads: CloudNotificationsState["occurrenceReads"] = {
          ...state.occurrenceReads,
          [entryId]: {
            readAt,
            accountId,
            delivery: "pending",
            attempt: null,
            sentInGeneration: null,
          },
        };
        const mutationOverlay = withOwedReads(
          overlayBaseForAccount(state.mutationOverlay, state.accountId),
          occurrenceReads,
          state.accountId,
          state.rows,
        );
        return {
          ...paintOwedReads(state, mutationOverlay),
          occurrenceReads,
          mutationOverlay,
        };
      }),
    occurrenceDelivery: { key: null, generation: 0 },
    observeOccurrenceDelivery: (key) =>
      set((state) => {
        if (state.occurrenceDelivery.key === key) return state;
        const occurrenceReads = { ...state.occurrenceReads };
        for (const [entryId, read] of Object.entries(occurrenceReads)) {
          if (read?.delivery === "failed") {
            occurrenceReads[entryId] = { ...read, delivery: "pending" };
          }
        }
        return {
          occurrenceDelivery: {
            key,
            generation: state.occurrenceDelivery.generation + 1,
          },
          occurrenceReads,
        };
      }),
    beginOccurrenceReadAttempt: (entryId) => {
      const read = get().occurrenceReads[entryId];
      if (read === undefined || read.delivery !== "pending") return null;
      occurrenceReadAttemptSequence += 1;
      const attempt = occurrenceReadAttemptSequence;
      set((state) => ({
        occurrenceReads: {
          ...state.occurrenceReads,
          [entryId]: {
            ...read,
            delivery: "sending",
            attempt,
            sentInGeneration: state.occurrenceDelivery.generation,
          },
        },
      }));
      return attempt;
    },
    finishOccurrenceReadAttempt: ({ entryId, attempt, applied }) =>
      set((state) => {
        const read = state.occurrenceReads[entryId];
        if (read?.delivery !== "sending" || read.attempt !== attempt) {
          return state;
        }
        if (applied) return withoutOwedReads(state, [entryId]);
        const occurrenceReads = { ...state.occurrenceReads };
        const delivery = state.occurrenceDelivery;
        const sendAgain =
          delivery.key !== null &&
          delivery.generation !== read.sentInGeneration;
        occurrenceReads[entryId] = {
          ...read,
          delivery: sendAgain ? "pending" : "failed",
        };
        return { occurrenceReads };
      }),
    dropOccurrenceReads: (entryIds) =>
      set((state) => {
        return entryIds.length === 0
          ? state
          : withoutOwedReads(state, entryIds);
      }),
    applySnapshot: (input) => {
      const currentVersion = get().version;
      // Rejected frames must not escape through the return value: the caller
      // uses accepted snapshots to drive cross-plane completion reconciliation.
      if (currentVersion !== null && input.version < currentVersion)
        return null;
      const arrivals: HostNotificationsCloudFeedRowV114[] = [];
      const kept = keptCloudFeed(get().rawSnapshot?.rows ?? get().rows, input);
      const now = Date.now();
      set((state) => {
        const rawSnapshot: CloudNotificationsRawSnapshot = {
          rows: rowsRecordFromList(null, kept.rows),
          rowList: kept.rows,
          summary: kept.summary,
          version: input.version,
        };
        const activeOverlay = withOwedReads(
          pruneMutationOverlay(
            overlayBaseForAccount(state.mutationOverlay, state.accountId),
            input.version,
            now,
          ),
          state.occurrenceReads,
          state.accountId,
          rawSnapshot.rows,
        );
        const projected = projectSnapshotWithOverlay(
          kept.rows,
          kept.summary,
          activeOverlay,
        );
        const previousRawRows = state.rawSnapshot?.rows;
        const rows = rowsRecordFromList(state.rows, projected.rows);
        for (const row of projected.rows) {
          const key = rowKey(row);
          if (
            state.hasSnapshot &&
            (previousRawRows === undefined
              ? state.rows[key] === undefined
              : previousRawRows[key] === undefined)
          ) {
            arrivals.push(row);
          }
        }
        return {
          rows,
          summary: projected.summary,
          rawSnapshot,
          mutationOverlay: activeOverlay,
          version: input.version,
          copyVersion: input.version,
          connectionState: "connected",
          hasSnapshot: true,
          paintedFrom: "live",
        };
      });
      return arrivals;
    },
    seedFromReplica: (input) => {
      set((state) => {
        if (
          state.paintedFrom === "live" ||
          (state.accountId !== null && state.accountId !== input.accountId)
        )
          return state;
        const kept = keptCloudFeed(state.rows, input);
        const rows: Partial<Record<string, HostNotificationsCloudFeedRowV114>> =
          {};
        for (const row of kept.rows) rows[rowKey(row)] = row;
        const mutationOverlay = withOwedReads(
          overlayBaseForAccount(state.mutationOverlay, input.accountId),
          state.occurrenceReads,
          input.accountId,
          rows,
        );
        return {
          accountId: input.accountId,
          ...paintOwedReads({ rows, summary: kept.summary }, mutationOverlay),
          mutationOverlay,
          copyVersion: input.sourceGeneration,
          paintedFrom: "replica",
        };
      });
    },
    revokeReplicaSeed: () => {
      set((state) =>
        state.paintedFrom === "replica"
          ? { rows: {}, summary: null, copyVersion: null, paintedFrom: "none" }
          : state,
      );
    },
    markReadLocally: (entryId, readAt) =>
      set((state) => {
        // A server-ended row painted from the replica, before any live
        // snapshot, has no baseline to come back to if its read fails, so
        // it shows read only once the read is applied
        // (`confirmEntryReadOverlay`).
        const paintedRow = state.rows[cloudNotificationFeedId(entryId)];
        if (
          state.rawSnapshot === null &&
          paintedRow !== undefined &&
          isServerEndedCloudNotificationKind(paintedRow.entry.kind)
        ) {
          return state;
        }
        const baseOverlay = overlayBaseForAccount(
          state.mutationOverlay,
          state.accountId,
        );
        const existingOverlay = readOwnRecordEntry(
          baseOverlay.entryReads,
          entryId,
        );
        const hasTrackedRead =
          existingOverlay !== undefined &&
          (existingOverlay.confirmed !== null ||
            existingOverlay.pending.some(
              (item) => item.token !== LOCAL_ENTRY_READ_TOKEN,
            ));
        const nextOverlay: CloudMutationOverlay = hasTrackedRead
          ? baseOverlay
          : withEntryReadOverlay(
              baseOverlay,
              entryId,
              upsertPendingEntryRead(
                existingOverlay,
                {
                  token: LOCAL_ENTRY_READ_TOKEN,
                  readAt,
                  expiresAt: Date.now() + CLOUD_MUTATION_OVERLAY_TTL_MS,
                },
                false,
              ),
            );
        const key = cloudNotificationFeedId(entryId);
        const row = state.rows[key];
        if (row === undefined || row.entry.readAt !== null) {
          return nextOverlay === state.mutationOverlay
            ? state
            : { mutationOverlay: nextOverlay };
        }
        return {
          ...readPaint(state, row, readAt),
          mutationOverlay: nextOverlay,
        };
      }),
    markAllReadLocally: (readAt) =>
      set((state) => {
        const baseOverlay = overlayBaseForAccount(
          state.mutationOverlay,
          state.accountId,
        );
        const scopeRows =
          state.rawSnapshot !== null
            ? state.rawSnapshot.rowList
            : Object.values(state.rows);
        const scopeSummary =
          state.rawSnapshot !== null
            ? state.rawSnapshot.summary
            : state.summary;
        const visible = visibleSummaryCounts(scopeRows);
        // A server-ended row is neither covered nor shown read: the cloud's
        // mark-all-read never reaches it, and its own read by id shows it
        // read once that lands.
        const coveredEntryIds = new Set<string>();
        for (const row of scopeRows) {
          if (
            row !== undefined &&
            !isServerEndedCloudNotificationKind(row.entry.kind)
          ) {
            coveredEntryIds.add(row.entryId);
          }
        }
        const rows = { ...state.rows };
        let serverEndedUnread = 0;
        let serverEndedAttention = 0;
        for (const [key, row] of Object.entries(rows)) {
          if (row === undefined) continue;
          if (isServerEndedCloudNotificationKind(row.entry.kind)) {
            if (row.entry.readAt === null) {
              const counted = countedOnRead(row);
              serverEndedUnread += counted.unread;
              serverEndedAttention += counted.attention;
            }
            continue;
          }
          coveredEntryIds.add(row.entryId);
          if (row.entry.readAt !== null) continue;
          rows[key] = { ...row, entry: { ...row.entry, readAt } };
        }
        const bulkOverlay: CloudBulkReadOverlay = {
          readAt,
          coveredEntryIds,
          coveredOffWindowUnread:
            scopeSummary === null
              ? 0
              : Math.max(0, scopeSummary.unreadCount - visible.unread),
          coveredOffWindowAttention:
            scopeSummary === null
              ? 0
              : Math.max(0, scopeSummary.attentionCount - visible.attention),
          floor: null,
          expiresAt: Date.now() + CLOUD_MUTATION_OVERLAY_TTL_MS,
        };
        return {
          rows,
          mutationOverlay: {
            ...baseOverlay,
            bulkReads: [...baseOverlay.bulkReads, bulkOverlay],
          },
          summary:
            state.summary === null
              ? null
              : {
                  ...state.summary,
                  unreadCount: serverEndedUnread,
                  attentionCount: serverEndedAttention,
                },
        };
      }),
    beginEntityRead: (entryIds, readAt) =>
      set((state) => {
        const retries = { ...state.entityReadRetries };
        const rows = { ...state.rows };
        const baseOverlay = overlayBaseForAccount(
          state.mutationOverlay,
          state.accountId,
        );
        const entryReads = { ...baseOverlay.entryReads };
        const expiresAt = Date.now() + CLOUD_MUTATION_OVERLAY_TTL_MS;
        let unreadFlipped = 0;
        let attentionFlipped = 0;
        for (const entryId of entryIds) {
          defineOwnRecordEntry(retries, entryId, {
            attempts: readOwnRecordEntry(retries, entryId)?.attempts ?? 0,
            nextEligibleAt: Number.POSITIVE_INFINITY,
          });
          defineOwnRecordEntry(
            entryReads,
            entryId,
            upsertPendingEntryRead(
              readOwnRecordEntry(entryReads, entryId),
              { token: ENTITY_READ_TOKEN, readAt, expiresAt },
              false,
            ),
          );
          const key = cloudNotificationFeedId(entryId);
          const row = rows[key];
          if (row === undefined || row.entry.readAt !== null) continue;
          const counted = countedOnRead(row);
          unreadFlipped += counted.unread;
          attentionFlipped += counted.attention;
          rows[key] = { ...row, entry: { ...row.entry, readAt } };
        }
        return {
          rows,
          entityReadRetries: retries,
          mutationOverlay: { ...baseOverlay, entryReads },
          summary:
            state.summary === null
              ? null
              : {
                  ...state.summary,
                  unreadCount: Math.max(
                    0,
                    state.summary.unreadCount - unreadFlipped,
                  ),
                  attentionCount: Math.max(
                    0,
                    state.summary.attentionCount - attentionFlipped,
                  ),
                },
        };
      }),
    beginEntryReadOverlay: ({
      entryId,
      readAt,
      token,
      accountId,
      overlayEpoch,
    }) =>
      set((state) => {
        if (
          state.overlayEpoch !== overlayEpoch ||
          !accountMatchesStore(state.accountId, accountId)
        ) {
          return state;
        }
        const baseOverlay = overlayBaseForAccount(
          state.mutationOverlay,
          state.accountId,
        );
        const expiresAt = Date.now() + CLOUD_MUTATION_OVERLAY_TTL_MS;
        return {
          mutationOverlay: withEntryReadOverlay(
            baseOverlay,
            entryId,
            upsertPendingEntryRead(
              readOwnRecordEntry(baseOverlay.entryReads, entryId),
              { token, readAt, expiresAt },
              true,
            ),
          ),
        };
      }),
    confirmEntryReadOverlay: ({
      entryId,
      version,
      readAt,
      token,
      accountId,
      overlayEpoch,
    }) =>
      set((state) => {
        if (
          state.overlayEpoch !== overlayEpoch ||
          !accountMatchesStore(state.accountId, accountId)
        ) {
          return state;
        }
        const baseOverlay = overlayBaseForAccount(
          state.mutationOverlay,
          state.accountId,
        );
        const { overlay: nextOverlay, effectiveReadAt } =
          confirmEntryReadInOverlay({
            baseOverlay,
            entryId,
            version,
            readAt,
            token,
            currentVersion: state.version,
            now: Date.now(),
          });
        if (effectiveReadAt === null) {
          return { mutationOverlay: nextOverlay };
        }
        const key = cloudNotificationFeedId(entryId);
        const row = state.rows[key];
        if (row === undefined || row.entry.readAt !== null) {
          return { mutationOverlay: nextOverlay };
        }
        return {
          ...readPaint(state, row, effectiveReadAt),
          mutationOverlay: nextOverlay,
        };
      }),
    dropEntryReadOverlay: ({ entryId, token, accountId, overlayEpoch }) =>
      set((state) => {
        if (
          state.overlayEpoch !== overlayEpoch ||
          !accountMatchesStore(state.accountId, accountId)
        ) {
          return state;
        }
        const existing = readOwnRecordEntry(
          state.mutationOverlay.entryReads,
          entryId,
        );
        if (existing === undefined) return state;
        const tokenToDrop = token ?? LOCAL_ENTRY_READ_TOKEN;
        const nextEntryRead = removePendingEntryRead(existing, tokenToDrop);
        if (nextEntryRead === existing) return state;
        const nextOverlay = withEntryReadOverlay(
          state.mutationOverlay,
          entryId,
          nextEntryRead,
        );
        const rawRow =
          state.rawSnapshot?.rows[cloudNotificationFeedId(entryId)];
        if (
          state.rawSnapshot === null ||
          rawRow === undefined ||
          !isServerEndedCloudNotificationKind(rawRow.entry.kind)
        ) {
          return { mutationOverlay: nextOverlay };
        }
        // A server-ended row's read failed: the cloud still holds it unread,
        // and nothing else will end it, so the row and the bell go back to
        // the last snapshot now. The gesture's local read goes with it; any
        // other overlay, and the snapshot itself, still apply.
        const reconciledOverlay = withEntryReadOverlay(
          nextOverlay,
          entryId,
          removePendingEntryRead(
            nextEntryRead ?? undefined,
            LOCAL_ENTRY_READ_TOKEN,
          ),
        );
        const projected = projectSnapshotWithOverlay(
          state.rawSnapshot.rowList,
          state.rawSnapshot.summary,
          reconciledOverlay,
        );
        return {
          rows: rowsRecordFromList(state.rows, projected.rows),
          summary: projected.summary,
          mutationOverlay: reconciledOverlay,
        };
      }),
    confirmEntryClearOverlay: ({ entryId, version, accountId, overlayEpoch }) =>
      set((state) => {
        if (
          state.overlayEpoch !== overlayEpoch ||
          !accountMatchesStore(state.accountId, accountId)
        ) {
          return state;
        }
        if (state.version !== null && state.version >= version) return state;
        const baseOverlay = overlayBaseForAccount(
          state.mutationOverlay,
          state.accountId,
        );
        const existing = readOwnRecordEntry(baseOverlay.entryClears, entryId);
        const floor =
          existing !== undefined ? Math.max(existing.floor, version) : version;
        const nextOverlay: CloudMutationOverlay = {
          ...baseOverlay,
          entryClears: setOwnRecordEntry(baseOverlay.entryClears, entryId, {
            floor,
            expiresAt: Date.now() + CLOUD_MUTATION_OVERLAY_TTL_MS,
          }),
        };
        if (state.rawSnapshot !== null) {
          const projected = projectSnapshotWithOverlay(
            state.rawSnapshot.rowList,
            state.rawSnapshot.summary,
            nextOverlay,
          );
          return {
            rows: rowsRecordFromList(state.rows, projected.rows),
            summary: projected.summary,
            mutationOverlay: nextOverlay,
          };
        }
        const key = cloudNotificationFeedId(entryId);
        const row = state.rows[key];
        if (row === undefined) return { mutationOverlay: nextOverlay };
        const rows = { ...state.rows };
        delete rows[key];
        const counted = notificationSummaryContribution(
          row.entry,
          EVERY_SEVERITY_COUNTED,
        );
        return {
          rows,
          mutationOverlay: nextOverlay,
          summary:
            state.summary === null
              ? null
              : {
                  totalCount: Math.max(0, state.summary.totalCount - 1),
                  unreadCount: Math.max(
                    0,
                    state.summary.unreadCount - counted.unread,
                  ),
                  attentionCount: Math.max(
                    0,
                    state.summary.attentionCount - counted.attention,
                  ),
                },
        };
      }),
    confirmBulkReadOverlay: ({ version, readAt, accountId, overlayEpoch }) =>
      set((state) => {
        if (
          state.overlayEpoch !== overlayEpoch ||
          !accountMatchesStore(state.accountId, accountId)
        ) {
          return state;
        }
        const baseOverlay = overlayBaseForAccount(
          state.mutationOverlay,
          state.accountId,
        );
        const matchIndex = baseOverlay.bulkReads.findIndex(
          (item) => item.floor === null && item.readAt === readAt,
        );
        if (matchIndex === -1) return state;
        if (state.version !== null && state.version >= version) {
          const bulkReads = baseOverlay.bulkReads.filter(
            (_item, index) => index !== matchIndex,
          );
          return { mutationOverlay: { ...baseOverlay, bulkReads } };
        }
        const expiresAt = Date.now() + CLOUD_MUTATION_OVERLAY_TTL_MS;
        const bulkReads = baseOverlay.bulkReads.map((item, index) =>
          index === matchIndex ? { ...item, floor: version, expiresAt } : item,
        );
        return { mutationOverlay: { ...baseOverlay, bulkReads } };
      }),
    dropBulkReadOverlay: ({ readAt, accountId, overlayEpoch }) =>
      set((state) => {
        if (
          state.overlayEpoch !== overlayEpoch ||
          !accountMatchesStore(state.accountId, accountId)
        ) {
          return state;
        }
        const matchIndex = state.mutationOverlay.bulkReads.findIndex(
          (item) => item.floor === null && item.readAt === readAt,
        );
        if (matchIndex === -1) return state;
        const bulkReads = state.mutationOverlay.bulkReads.filter(
          (_item, index) => index !== matchIndex,
        );
        return {
          mutationOverlay: { ...state.mutationOverlay, bulkReads },
        };
      }),
    confirmBulkClearOverlay: ({ scope, version, accountId, overlayEpoch }) =>
      set((state) => {
        if (
          state.overlayEpoch !== overlayEpoch ||
          !accountMatchesStore(state.accountId, accountId)
        ) {
          return state;
        }
        if (state.version !== null && state.version >= version) return state;
        const baseOverlay = overlayBaseForAccount(
          state.mutationOverlay,
          state.accountId,
        );
        const nextOverlay: CloudMutationOverlay = {
          ...baseOverlay,
          bulkClears: mergeBulkClearOverlay(
            baseOverlay.bulkClears,
            scope,
            version,
            Date.now() + CLOUD_MUTATION_OVERLAY_TTL_MS,
          ),
        };
        if (state.rawSnapshot !== null) {
          const projected = projectSnapshotWithOverlay(
            state.rawSnapshot.rowList,
            state.rawSnapshot.summary,
            nextOverlay,
          );
          return {
            rows: rowsRecordFromList(state.rows, projected.rows),
            summary: projected.summary,
            mutationOverlay: nextOverlay,
          };
        }
        return {
          ...applyBulkClearWithoutRawSnapshot(state.rows, state.summary, scope),
          mutationOverlay: nextOverlay,
        };
      }),
    recordEntityReadSuccess: (entryId) =>
      set((state) => {
        const retries = deleteOwnRecordEntry(state.entityReadRetries, entryId);
        const succeeded = new Set(state.entityReadSucceeded);
        succeeded.add(entryId);
        const existingOverlay = readOwnRecordEntry(
          state.mutationOverlay.entryReads,
          entryId,
        );
        const nextEntryRead = removePendingEntryRead(
          existingOverlay,
          ENTITY_READ_TOKEN,
        );
        if (nextEntryRead === existingOverlay) {
          return { entityReadRetries: retries, entityReadSucceeded: succeeded };
        }
        return {
          entityReadRetries: retries,
          entityReadSucceeded: succeeded,
          mutationOverlay: withEntryReadOverlay(
            state.mutationOverlay,
            entryId,
            nextEntryRead,
          ),
        };
      }),
    recordEntityReadFailure: (entryId, nextEligibleAt) =>
      set((state) => {
        const entityReadRetries = setOwnRecordEntry(
          state.entityReadRetries,
          entryId,
          {
            attempts:
              (readOwnRecordEntry(state.entityReadRetries, entryId)?.attempts ??
                0) + 1,
            nextEligibleAt,
          },
        );
        const existingOverlay = readOwnRecordEntry(
          state.mutationOverlay.entryReads,
          entryId,
        );
        const nextEntryRead = removePendingEntryRead(
          existingOverlay,
          ENTITY_READ_TOKEN,
        );
        if (nextEntryRead === existingOverlay) {
          return { entityReadRetries };
        }
        return {
          entityReadRetries,
          mutationOverlay: withEntryReadOverlay(
            state.mutationOverlay,
            entryId,
            nextEntryRead,
          ),
        };
      }),
    clearEntityReadRetries: (entryIds) =>
      set((state) => {
        if (entryIds.length === 0) return state;
        const retries = { ...state.entityReadRetries };
        for (const entryId of entryIds) {
          if (Object.hasOwn(retries, entryId)) delete retries[entryId];
        }
        return { entityReadRetries: retries };
      }),
    setConnectionState: (connectionState) => set({ connectionState }),
    retainRowsForNewSession: () => {
      set((state) => ({
        version: null,
        connectionState: "reconnecting",
        refusedFeedClientId: null,
        hasSnapshot: false,
        sessionEpoch: state.sessionEpoch + 1,
        // Drop entity-read claims queued for the departing driver so unsent
        // entries become eligible on the replacement session's first snapshot,
        // while keeping sent request tokens and confirmed overlays intact.
        mutationOverlay: stripPendingEntryReadToken(
          state.mutationOverlay,
          ENTITY_READ_TOKEN,
        ),
        entityReadSucceeded: new Set<string>(),
        entityReadRetries: {},
      }));
    },
    reset: () => {
      set((state) => ({
        rows: {},
        summary: null,
        rawSnapshot: null,
        version: null,
        copyVersion: null,
        connectionState: "unavailable",
        refusedFeedClientId: null,
        hasSnapshot: false,
        paintedFrom: "none",
        sessionEpoch: state.sessionEpoch + 1,
        overlayEpoch: state.overlayEpoch + 1,
        accountId: null,
        mutationOverlay: emptyMutationOverlay(null),
        // View-consumption bookkeeping is relay-session scoped, like every
        // other field here: a new session rediscovers from its own snapshot.
        entityReadSucceeded: new Set<string>(),
        entityReadRetries: {},
      }));
    },
  }),
);

let overlayExpiryTimer: TimerHandle | null = null;
let overlayExpiryTargetAt: number | null = null;

function expireMutationOverlays(): void {
  const now = Date.now();
  useCloudNotificationsStore.setState((state) => {
    if (isOverlayEmpty(state.mutationOverlay)) return state;
    const activeOverlay = pruneMutationOverlay(
      state.mutationOverlay,
      state.version,
      now,
    );
    if (activeOverlay === state.mutationOverlay) return state;
    if (state.rawSnapshot === null) {
      return { mutationOverlay: activeOverlay };
    }
    const projected = projectSnapshotWithOverlay(
      state.rawSnapshot.rowList,
      state.rawSnapshot.summary,
      activeOverlay,
    );
    return {
      rows: rowsRecordFromList(state.rows, projected.rows),
      summary: projected.summary,
      mutationOverlay: activeOverlay,
    };
  });
  syncOverlayExpiryTimer(
    useCloudNotificationsStore.getState().mutationOverlay,
    Date.now(),
  );
}

function syncOverlayExpiryTimer(
  overlay: CloudMutationOverlay,
  now: number,
): void {
  const soonest = soonestOverlayExpiry(overlay);
  if (soonest === null) {
    if (overlayExpiryTimer !== null) {
      globalThis.clearTimeout(overlayExpiryTimer);
      overlayExpiryTimer = null;
      overlayExpiryTargetAt = null;
    }
    return;
  }
  if (overlayExpiryTimer !== null && overlayExpiryTargetAt === soonest) {
    return;
  }
  if (overlayExpiryTimer !== null) {
    globalThis.clearTimeout(overlayExpiryTimer);
  }
  overlayExpiryTargetAt = soonest;
  const delayMs = Math.max(0, soonest - now);
  overlayExpiryTimer = globalThis.setTimeout(() => {
    overlayExpiryTimer = null;
    overlayExpiryTargetAt = null;
    expireMutationOverlays();
  }, delayMs);
}

let servingGenerationSequence = 0;
useCloudNotificationsStore.subscribe((state, previous) => {
  if (state.mutationOverlay !== previous.mutationOverlay) {
    syncOverlayExpiryTimer(state.mutationOverlay, Date.now());
  }
  if (selectCloudLaneServing(state) && !selectCloudLaneServing(previous)) {
    servingGenerationSequence += 1;
    useCloudNotificationsStore.setState({
      servingGeneration: servingGenerationSequence,
    });
  }
});

/** Opens the distinct cloud-feed stream. It deliberately owns a fresh-session
 * retry loop: a terminal stream close is otherwise permanent in the shared
 * transport and would leave the cloud-only surface stale until app restart. */
// eslint-disable-next-line max-params -- The reconnect policy, transport, owning account and two unrelated callbacks (auth, snapshot) describe distinct stream boundaries.
export function openCloudNotificationsStream(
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
  accountId: string,
  onAuthError: (() => void) | null,
  onSnapshot:
    | ((input: {
        readonly rows: ReadonlyArray<HostNotificationsCloudFeedRowV114>;
        readonly arrivals: ReadonlyArray<HostNotificationsCloudFeedRowV114>;
      }) => void)
    | null,
): () => void {
  const state = useCloudNotificationsStore.getState();
  if (state.accountId !== accountId) {
    state.reset();
    useCloudNotificationsStore.setState({ accountId });
  }
  let disposed = false;
  let currentSession: IStreamSession | null = null;
  // Ownership is established when this relay controller opens. A replacement
  // client resets the store before opening its controller; delayed callbacks
  // from this one must never repopulate that new ownership epoch.
  const sessionEpoch = useCloudNotificationsStore.getState().sessionEpoch;
  const reopenScheduler = reconnectEngine.openReopenLane(() => {
    currentSession?.close();
    currentSession = null;
    openSession();
  }, isReopenableHostStreamClose);

  const reconnect = (): void => {
    if (disposed) return;
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    currentSession?.requestReconnect();
  };

  function openSession(): void {
    if (disposed) return;
    const cloudState = useCloudNotificationsStore.getState();
    useCloudNotificationsStore.setState({
      connectionState: cloudState.hasSnapshot ? "reconnecting" : "connecting",
      refusedFeedClientId: null,
    });
    const session = wsStreamClient.subscribe(
      "host.notifications.cloudFeed.subscribe",
      {},
    );
    currentSession = session;
    let heldConnectionState: CloudNotificationsConnectionState | null = null;
    session.onServerFrame((envelope, binaryPayload) => {
      if (currentSession !== session) return;
      if (useCloudNotificationsStore.getState().sessionEpoch !== sessionEpoch) {
        return;
      }
      if (binaryPayload !== null) {
        reconnect();
        return;
      }
      const parsed =
        hostNotificationsCloudFeedSubscribeServerFrameSchemaV114.safeParse(
          envelope,
        );
      if (!parsed.success) {
        reconnect();
        return;
      }
      switch (parsed.data.kind) {
        case "snapshot":
        case "partitionSnapshot": {
          const arrivals = useCloudNotificationsStore
            .getState()
            .applySnapshot(parsed.data);
          if (arrivals === null) return;
          if (heldConnectionState !== null) {
            heldConnectionState = "connected";
            useCloudNotificationsStore
              .getState()
              .setConnectionState("reconnecting");
          }
          const acceptedState = useCloudNotificationsStore.getState();
          const acceptedRows =
            acceptedState.rawSnapshot !== null
              ? acceptedState.rawSnapshot.rowList
              : Object.values(acceptedState.rows).filter(
                  (row): row is HostNotificationsCloudFeedRowV114 =>
                    row !== undefined,
                );
          onSnapshot?.({ rows: acceptedRows, arrivals });
          reopenScheduler.resetBackoff();
          return;
        }
        case "connectionState":
          if (heldConnectionState !== null) {
            heldConnectionState = parsed.data.connectionState;
          }
          useCloudNotificationsStore
            .getState()
            .setConnectionState(
              heldConnectionState === null
                ? parsed.data.connectionState
                : "reconnecting",
            );
          return;
        case "pong":
          return;
      }
    });
    session.onStatusChange((status, reason, _retryCause, continuity) => {
      if (
        currentSession !== session ||
        useCloudNotificationsStore.getState().sessionEpoch !== sessionEpoch
      )
        return;
      if (continuity === "held") {
        heldConnectionState ??=
          useCloudNotificationsStore.getState().connectionState;
      } else {
        if (continuity === "continued" && heldConnectionState !== null) {
          useCloudNotificationsStore
            .getState()
            .setConnectionState(heldConnectionState);
        }
        heldConnectionState = null;
      }
      if (status === "closed") {
        const refused = isMethodIncompatibleClose(reason);
        useCloudNotificationsStore.setState({
          connectionState: refused ? "unavailable" : "reconnecting",
          refusedFeedClientId: refused ? wsStreamClient.instanceId : null,
        });
        reopenScheduler.scheduleAfterClose(reason);
      } else if (status !== "open") {
        const currentState = useCloudNotificationsStore.getState();
        currentState.setConnectionState(
          currentState.hasSnapshot ? "reconnecting" : "connecting",
        );
      }
      if (
        reason?.kind === "fatalError" &&
        reason.details.code === "UNAUTHORIZED"
      ) {
        onAuthError?.();
      }
    });
  }

  openSession();
  return () => {
    disposed = true;
    reopenScheduler.dispose();
    currentSession?.close();
    currentSession = null;
    const state = useCloudNotificationsStore.getState();
    if (
      state.sessionEpoch === sessionEpoch &&
      state.refusedFeedClientId === wsStreamClient.instanceId
    ) {
      useCloudNotificationsStore.setState({ refusedFeedClientId: null });
    }
  };
}
