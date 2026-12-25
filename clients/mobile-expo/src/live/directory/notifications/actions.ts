import { requestCloudEntityRead } from "@/lib/notifications/cloud-entity-read-driver";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  captureCloudBulkClearScope,
  cloudNotificationFeedId,
  hasConfirmedCloudEntryReadOverlay,
  isCloudEntryClearedInOverlay,
  isServerEndedCloudNotificationKind,
  useCloudNotificationsStore,
  type CloudNotificationsState,
} from "@/stores/notifications/cloud-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostNotificationsEntityRef } from "@traycer/protocol/host/notifications/contracts";
import { call, callFrom, errorCode, type Answer, type Params } from "../rpc";
import { PARTITIONED } from "./mode";
import { noticeSession, type NoticeSession } from "./session";

const PAGE_LIMIT = 50;

let tokens = 0;

/** Whether `session` still reads the feed its rows came from. */
function isCurrent(session: NoticeSession): boolean {
  const now = noticeSession.get();
  return (
    now !== null &&
    now.remote === session.remote &&
    now.cloud === session.cloud &&
    now.mode === session.mode
  );
}

function cloudIsOpen(session: NoticeSession): boolean {
  return (
    session.mode === "cloud" &&
    isCurrent(session) &&
    useCloudNotificationsStore.getState().accountId === session.remote.userId
  );
}

function holdsCloudEntry(session: NoticeSession, entryId: string): boolean {
  return (
    cloudIsOpen(session) &&
    useCloudNotificationsStore.getState().rows[
      cloudNotificationFeedId(entryId)
    ] !== undefined
  );
}

/**
 * How a read shows before the server answers: `now` for a row the person read,
 * `held` where the row was already drawn read, and `taken` for one that must
 * wait for the answer.
 */
type ReadShown = "now" | "held" | "taken";

async function sendCloudRead(
  session: NoticeSession,
  entryId: string,
  shown: ReadShown,
): Promise<"applied" | "unavailable"> {
  const store = useCloudNotificationsStore.getState();
  const { overlayEpoch } = store;
  const accountId = session.remote.userId;
  const readAt = Date.now();
  tokens += 1;
  const token = `phone-read-${tokens}`;
  if (shown === "now") store.markReadLocally(entryId, readAt);
  if (shown !== "taken")
    store.beginEntryReadOverlay({
      entryId,
      readAt,
      token,
      accountId,
      overlayEpoch,
    });
  let version: number | null = null;
  try {
    const answer = await call(
      session.cloud,
      "host.notifications.cloudFeed.markRead",
      { entryId },
      null,
    );
    if (answer.status === "applied") version = answer.version;
    return answer.status;
  } finally {
    const settled = useCloudNotificationsStore.getState();
    if (version === null)
      settled.dropEntryReadOverlay({ entryId, token, accountId, overlayEpoch });
    else
      settled.confirmEntryReadOverlay({
        entryId,
        version,
        readAt,
        token,
        accountId,
        overlayEpoch,
      });
  }
}

/** Keeps a read the server could not take, to send when it can. */
function owe(session: NoticeSession, entryId: string): void {
  const store = useCloudNotificationsStore.getState();
  const accountId = session.remote.userId;
  const row = store.rows[cloudNotificationFeedId(entryId)];
  if (
    store.accountId !== accountId ||
    row === undefined ||
    isServerEndedCloudNotificationKind(row.entry.kind)
  )
    return;
  store.queueOccurrenceRead(entryId, accountId);
}

async function readCloudEntry(
  session: NoticeSession,
  entryId: string,
  shown: ReadShown,
): Promise<void> {
  const taken = holdsCloudEntry(session, entryId)
    ? await sendCloudRead(session, entryId, shown).catch(
        () => "unavailable" as const,
      )
    : "unavailable";
  if (taken !== "applied") owe(session, entryId);
}

/** Sends a read owed from earlier. False leaves it queued. */
export async function sendOwedRead(
  session: NoticeSession,
  entryId: string,
): Promise<boolean> {
  if (!cloudIsOpen(session)) return false;
  return (
    (await sendCloudRead(session, entryId, "now").catch(() => null)) ===
    "applied"
  );
}

export async function markRead(
  session: NoticeSession,
  row: MergedNotificationRow,
): Promise<void> {
  if (row.source === "app-local") {
    useAppLocalNotificationsStore
      .getState()
      .markAsRead(row.sourceId, Date.now());
    return;
  }
  if (row.source === "cloud") {
    await readCloudEntry(session, row.sourceId, "now");
    return;
  }
  const { byId, snapshotEpoch } = useHostNotificationsStore.getState();
  if (!Object.hasOwn(byId, row.sourceId)) return;
  const ids = [row.sourceId];
  await call(
    session.remote,
    "host.notifications.markRead",
    { kind: "ids", ids },
    null,
  );
  if (!isCurrent(session)) return;
  useHostNotificationsStore
    .getState()
    .markReadLocally(ids, Date.now(), snapshotEpoch);
}

/**
 * What a change to every row of this computer covers. In `cloud` mode only its
 * local rows are listed beside the account's, unless it already sends no more
 * than the account's feed is missing.
 */
function wholeFeed(session: NoticeSession, beforeUpdatedAt: number) {
  return session.mode === "cloud" &&
    !useHostNotificationsStore.getState().deltaReader
    ? { beforeUpdatedAt, home: "local" as const }
    : { beforeUpdatedAt };
}

async function readAllOnHost(session: NoticeSession): Promise<void> {
  const before = Date.now();
  const { snapshotEpoch } = useHostNotificationsStore.getState();
  await callFrom(
    session.remote,
    "host.notifications.markAllRead",
    PARTITIONED["host.notifications.markAllRead"],
    wholeFeed(session, before),
    null,
  );
  if (!isCurrent(session)) return;
  useHostNotificationsStore
    .getState()
    .markAllReadLocally(before, Date.now(), snapshotEpoch);
}

/** Unread account rows, split by whether "mark all" reaches them. */
function unreadCloudEntries(
  store: Pick<
    CloudNotificationsState,
    "rawSnapshot" | "rows" | "mutationOverlay"
  >,
): { readonly serverEnded: string[]; readonly others: string[] } {
  const rows = store.rawSnapshot?.rowList ?? Object.values(store.rows);
  const serverEnded: string[] = [];
  const others: string[] = [];
  for (const row of rows) {
    if (
      row === undefined ||
      row.entry.readAt !== null ||
      isCloudEntryClearedInOverlay(row.entryId, store.mutationOverlay) ||
      hasConfirmedCloudEntryReadOverlay(row.entryId, store.mutationOverlay)
    )
      continue;
    const list = isServerEndedCloudNotificationKind(row.entry.kind)
      ? serverEnded
      : others;
    list.push(row.entryId);
  }
  return { serverEnded, others };
}

async function readEach(
  session: NoticeSession,
  entryIds: readonly string[],
  shown: ReadShown,
): Promise<void> {
  for (const entryId of entryIds) await readCloudEntry(session, entryId, shown);
}

async function readAllInCloud(session: NoticeSession): Promise<void> {
  const store = useCloudNotificationsStore.getState();
  const { version, overlayEpoch } = store;
  const unread = unreadCloudEntries(store);
  const oweAll = () => {
    for (const entryId of unread.others) owe(session, entryId);
  };
  if (
    !cloudIsOpen(session) ||
    store.connectionState !== "connected" ||
    version === null
  ) {
    oweAll();
    return;
  }
  const readAt = Date.now();
  const accountId = session.remote.userId;
  store.markAllReadLocally(readAt);
  void readEach(session, unread.serverEnded, "taken");

  const answer = await call(
    session.cloud,
    "host.notifications.cloudFeed.markAllRead",
    { observedVersion: version },
    null,
  ).catch((error: unknown) => {
    const code = errorCode(error, "host.notifications.cloudFeed.markAllRead");
    return {
      status: isUnservedMethodCode(code)
        ? ("unsupported" as const)
        : ("unavailable" as const),
      version: null,
    };
  });
  const settled = useCloudNotificationsStore.getState();
  if (answer.status === "applied" && answer.version !== null) {
    settled.confirmBulkReadOverlay({
      version: answer.version,
      readAt,
      accountId,
      overlayEpoch,
    });
    return;
  }
  settled.dropBulkReadOverlay({ readAt, accountId, overlayEpoch });
  if (answer.status === "unsupported")
    await readEach(session, unread.others, "held");
  else oweAll();
}

/** Marks every row read, wherever it is kept. */
export async function markAllRead(session: NoticeSession): Promise<void> {
  if (session.settling) return;
  useAppLocalNotificationsStore.getState().markAllAsRead(Date.now());
  const host = readAllOnHost(session);
  if (session.mode === "cloud") await readAllInCloud(session);
  await host;
}

/** Removes one row of the account's feed. The other rows cannot be cleared. */
export async function clear(
  session: NoticeSession,
  row: MergedNotificationRow,
): Promise<void> {
  if (!canClear(row) || !holdsCloudEntry(session, row.sourceId)) return;
  const { overlayEpoch } = useCloudNotificationsStore.getState();
  const answer = await call(
    session.cloud,
    "host.notifications.cloudFeed.clear",
    { entryId: row.sourceId },
    null,
  );
  if (answer.version === null) throw new Error("Couldn't clear this.");
  useCloudNotificationsStore.getState().confirmEntryClearOverlay({
    entryId: row.sourceId,
    version: answer.version,
    accountId: session.remote.userId,
    overlayEpoch,
  });
}

/** The account's server ends some rows itself and ignores a clear for them. */
export function canClear(row: MergedNotificationRow): boolean {
  return (
    row.source === "cloud" &&
    (row.hostKind === null || !isServerEndedCloudNotificationKind(row.hostKind))
  );
}

async function clearHost(session: NoticeSession): Promise<void> {
  const before = Date.now();
  const { snapshotEpoch } = useHostNotificationsStore.getState();
  await callFrom(
    session.remote,
    "host.notifications.clearAll",
    PARTITIONED["host.notifications.clearAll"],
    wholeFeed(session, before),
    null,
  );
  if (!isCurrent(session)) return;
  useHostNotificationsStore.getState().clearAllLocally(before, snapshotEpoch);
}

async function clearCloud(session: NoticeSession): Promise<void> {
  const store = useCloudNotificationsStore.getState();
  const { version, overlayEpoch } = store;
  if (!cloudIsOpen(session) || version === null) return;
  // Covers the rows on screen, so one that arrives meanwhile is kept.
  const scope = captureCloudBulkClearScope(store);
  const answer = await call(
    session.cloud,
    "host.notifications.cloudFeed.clearAll",
    { observedVersion: version },
    null,
  );
  if (answer.version === null) throw new Error("Couldn't clear notifications.");
  useCloudNotificationsStore.getState().confirmBulkClearOverlay({
    scope,
    version: answer.version,
    accountId: session.remote.userId,
    overlayEpoch,
  });
}

/** Removes every row, wherever it is kept. */
export async function clearAll(session: NoticeSession): Promise<void> {
  if (session.settling) return;
  useAppLocalNotificationsStore.getState().clearAll();
  const cloud =
    session.mode === "cloud" ? clearCloud(session) : Promise.resolve();
  const results = await Promise.allSettled([clearHost(session), cloud]);
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
}

function listRows(
  session: NoticeSession,
  page: Params<"host.notifications.list">,
): Promise<Answer<"host.notifications.list">> {
  const method = "host.notifications.list";
  return session.mode === "cloud"
    ? callFrom(
        session.remote,
        method,
        PARTITIONED[method],
        { ...page, home: "local" },
        null,
      )
    : call(session.remote, method, page, null);
}

export type PageTrack = "recent" | "attention" | "unreadRecent";

/** The request for the next page, or null once the last one is loaded. */
function nextPage(track: PageTrack): Params<"host.notifications.list"> | null {
  const store = useHostNotificationsStore.getState();
  const limit = PAGE_LIMIT;
  switch (track) {
    case "attention": {
      const cursor = store.attentionCursor;
      return cursor === null ? null : { filter: track, limit, cursor };
    }
    case "recent": {
      const cursor = store.recentCursor;
      return cursor === null ? null : { filter: track, limit, cursor };
    }
    case "unreadRecent": {
      // Without a cursor it is not started yet, or it is finished.
      const cursor = store.unreadRecentCursor;
      return cursor === null && store.unreadRecentHasLoadedOnce
        ? null
        : { filter: track, limit, cursor: cursor ?? undefined };
    }
  }
}

export function hasNextPage(track: PageTrack): boolean {
  return nextPage(track) !== null;
}

/** Reads the next page of this computer's rows. */
export async function loadPage(
  session: NoticeSession,
  track: PageTrack,
): Promise<void> {
  const store = useHostNotificationsStore.getState();
  const request = nextPage(track);
  if (
    session.settling ||
    request === null ||
    store[`${track}Status`] === "loading"
  )
    return;
  const {
    snapshotEpoch,
    liveLifecycleRevision,
    attentionCursor,
    recentCursor,
    unreadRecentCursor,
  } = store;
  const asOf = { snapshotEpoch, liveLifecycleRevision };
  store.setPageStatus(track, "loading");
  try {
    const { entries, nextCursor } = await listRows(session, request);
    if (!isCurrent(session)) return;
    const merged = useHostNotificationsStore.getState();
    const older = nextCursor?.kind === "chronological" ? nextCursor : null;
    if (track === "attention")
      merged.mergeAttentionPage(
        entries,
        nextCursor?.kind === "attention" ? nextCursor : null,
        { ...asOf, cursor: attentionCursor },
      );
    else if (track === "recent")
      merged.mergeRecentPage(entries, older, { ...asOf, cursor: recentCursor });
    else
      merged.mergeUnreadRecentPage(entries, older, {
        ...asOf,
        cursor: unreadRecentCursor,
      });
  } catch (error) {
    const failed = useHostNotificationsStore.getState();
    if (
      isCurrent(session) &&
      failed.snapshotEpoch === snapshotEpoch &&
      failed.liveLifecycleRevision === liveLifecycleRevision
    )
      failed.setPageStatus(track, "error");
    throw error;
  }
}

/** Marks what the account's feed says about a chat or task the person opened. */
export function readCloudEntity(
  session: NoticeSession,
  originHostId: string | null,
  entity: HostNotificationsEntityRef,
): void {
  requestCloudEntityRead(originHostId, entity, {
    isActive: () => cloudIsOpen(session),
    async markRead(entryId) {
      if (
        !holdsCloudEntry(session, entryId) ||
        (await sendCloudRead(session, entryId, "held")) !== "applied"
      )
        throw new Error("The feed did not take this read.");
    },
    now: () => Date.now(),
    random: () => Math.random(),
  });
}
