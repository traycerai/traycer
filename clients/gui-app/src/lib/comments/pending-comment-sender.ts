import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  toHostRpcError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  CommentThreadWire,
  CreateCommentThreadAnchor,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { extractUserMentionIds } from "@traycer/protocol/notifications/comment-notification-utils";
import {
  beginPoolCommentWrite,
  invalidateCommentThreads,
  mayWriteComments,
} from "@/hooks/comments/use-comment-thread-mutations";
import { commentThreadsQueryKey } from "@/hooks/comments/use-epic-comment-threads";
import { selectLaneCommentThreads } from "@/hooks/comments/use-lane-comment-threads";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import type { HostRpcRegistry } from "@/lib/host";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { appLogger } from "@/lib/logger";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  getEpicSessionHandleHostClient,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import {
  PENDING_COMMENT_REFUSALS,
  readPendingComment,
  usePendingCommentStore,
  type PendingComment,
  type PendingCommentFailure,
  type PendingCommentRequest,
  type PendingCommentStatus,
} from "@/stores/comments/pending-comment-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** Waits before each new send, then {@link RESEND_INTERVAL_MS} between them. */
const RESEND_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000];
const RESEND_INTERVAL_MS = 30_000;
/** How long a comment says "Saving" before it says "Still saving". */
const STILL_SAVING_AFTER_MS = 30_000;
/** How long a save is tried, from the press or a Retry, before it fails. */
const SAVE_WINDOW_MS = 10 * 60_000;
/** When the thread list is read again after a save that it does not push. */
const LIST_REFRESH_AT_MS: readonly number[] = [0, 1_000, 3_000];
/** The last of those reads. A comment still not listed by then is asked about. */
const LAST_LIST_REFRESH_AT_MS = 10_000;
/** The longest time the analytics events accept. */
const MAX_REPORTED_MS = 1_000_000;

/**
 * An older server drops the ids and saves a second comment on every send, so a
 * send is refused before it leaves rather than reach one.
 */
const CREATE_WITH_IDS = {
  method: "epic.createCommentThread",
  version: { major: 1, minor: 4 },
} as const;

interface CommentPeer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly handle: OpenEpicStoreHandle | null;
}

interface Delivery {
  readonly epicId: string;
  readonly threadId: string;
  readonly artifactId: string;
  /** Serves the sends after the task's last tab is closed. */
  lastClient: HostClient<HostRpcRegistry>;
  readonly pressedAt: number;
  pinDrawnAt: number | null;
  recorded: boolean;
  sending: boolean;
  /** The last attempt did not go out, so a regained connection sends at once. */
  waiting: boolean;
  connected: boolean;
  /** A send may have landed, so a later refusal doesn't prove it did not. */
  mayBeSaved: boolean;
  /** Saved a while ago, and the server is not asked yet if it was deleted. */
  deletionCheckOwed: boolean;
  resends: number;
  resendTimer: number | undefined;
  stillSavingTimer: number | undefined;
  windowTimer: number | undefined;
  deletionCheckTimer: number | undefined;
  readonly refreshTimers: number[];
  stopWatching: () => void;
}

const deliveries = new Map<string, Delivery>();

function currentClient(
  epicId: string,
  lastClient: HostClient<HostRpcRegistry> | null,
): HostClient<HostRpcRegistry> | null {
  const handle = getOpenEpicRegistry().peek(epicId);
  return handle === null ? lastClient : getEpicSessionHandleHostClient(handle);
}

/** The server a comment that carries its ids can go to now, if any. */
function readPeer(
  epicId: string,
  lastClient: HostClient<HostRpcRegistry> | null,
): CommentPeer | null {
  const handle = getOpenEpicRegistry().peek(epicId);
  const client = currentClient(epicId, lastClient);
  const hostId = client?.getActiveHostId() ?? null;
  if (client === null || hostId === null || !mayWriteComments(handle))
    return null;
  const version = readNegotiatedMethodVersion(hostId, CREATE_WITH_IDS.method);
  return version !== null &&
    version !== false &&
    version.major === CREATE_WITH_IDS.version.major &&
    version.minor >= CREATE_WITH_IDS.version.minor
    ? { client, hostId, handle }
    : null;
}

function isConnected(delivery: Delivery): boolean {
  const peer = readPeer(delivery.epicId, delivery.lastClient);
  return (
    peer !== null &&
    (peer.handle === null ||
      peer.handle.store.getState().hostTransportStatus === "open")
  );
}

/** The threads the task's own stream pushes, or `null` while the poll answers. */
function livePushedThreads(
  epicId: string,
  artifactId: string,
): readonly CommentThreadWire[] | null {
  const state = getOpenEpicRegistry().peek(epicId)?.store.getState();
  return state?.recordsTransportStatus === "open"
    ? selectLaneCommentThreads(state.commentThreads.byArtifactId, artifactId)
    : null;
}

/** The draft's anchor, or `null` while its element has no id to anchor to. */
function readyAnchor({
  anchor,
}: AnchoredCommentDraft): CreateCommentThreadAnchor | null {
  if (anchor.kind === "artifact" || anchor.kind === "canvas-point")
    return anchor;
  return anchor.elementId === null
    ? null
    : { ...anchor, elementId: anchor.elementId };
}

/** The anchor as a saved thread stores it. */
function storedAnchor(
  anchor: CreateCommentThreadAnchor,
): Partial<CommentThreadWire["data"]> {
  switch (anchor.kind) {
    case "artifact":
      return { anchorKind: anchor.kind };
    case "canvas-point": {
      const { kind, page, x, y, label } = anchor;
      return { anchorKind: kind, page, x, y, label };
    }
    case "element": {
      const { kind, artboard, elementId, label } = anchor;
      return { anchorKind: kind, artboard, elementId, label };
    }
    case "text": {
      const { kind, artboard, elementId, label, startOffset, endOffset } =
        anchor;
      return {
        anchorKind: kind,
        artboard,
        elementId,
        label,
        startOffset,
        endOffset,
      };
    }
  }
}

/**
 * Shows a draft's comment as a thread at once and saves it from here on, with
 * no component involved. Returns the thread's id, or `null` when this draft
 * has to be saved by its own box instead: the server is older than 1.4, the
 * element has no id yet, or the box already sent it, without ids.
 */
export function savePendingComment(
  epicId: string,
  draft: AnchoredCommentDraft,
  content: JsonContent,
): string | null {
  const anchor = readyAnchor(draft);
  const author = useAuthStore.getState().contextMetadata;
  const peer = readPeer(epicId, null);
  if (
    peer === null ||
    anchor === null ||
    author === null ||
    draft.submission !== undefined ||
    draft.insertedId !== undefined
  )
    return null;
  const { artifactId, artifactType, quotedText } = draft;
  const ids = {
    threadId: crypto.randomUUID(),
    commentId: crypto.randomUUID(),
  };
  const createdAt = Date.now();
  usePendingCommentStore.getState().add({
    request: {
      epicId,
      artifactType,
      artifactId,
      content,
      quotedText,
      anchor,
      ids,
    },
    thread: {
      threadId: ids.threadId,
      resolved: false,
      createdAt,
      comments: [
        {
          commentId: ids.commentId,
          content,
          createdAt,
          updatedAt: null,
          author: { userId: author.userId, fallbackHandle: author.username },
        },
      ],
      data: {
        createdByUserId: author.userId,
        createdByHandle: author.username,
        quotedText,
        ...storedAnchor(anchor),
      },
    },
    draft: { ...draft, content, selectAgain: undefined },
    status: { state: "saving" },
  });
  const delivery: Delivery = {
    epicId,
    threadId: ids.threadId,
    artifactId,
    lastClient: peer.client,
    pressedAt: performance.now(),
    pinDrawnAt: null,
    recorded: false,
    sending: false,
    waiting: false,
    connected: true,
    mayBeSaved: false,
    deletionCheckOwed: false,
    resends: 0,
    resendTimer: undefined,
    stillSavingTimer: undefined,
    windowTimer: undefined,
    deletionCheckTimer: undefined,
    refreshTimers: [],
    stopWatching: () => {},
  };
  deliveries.set(ids.threadId, delivery);
  delivery.stopWatching = watch(delivery);
  start(delivery);
  return ids.threadId;
}

/** Sends an unconfirmed comment again under the same ids. */
export function retryPendingComment(threadId: string): void {
  const delivery = deliveries.get(threadId);
  if (delivery === undefined) return;
  setStatus(delivery, { state: "saving" });
  start(delivery);
}

/**
 * Takes the thread list a surface shows. A comment that is in it is removed
 * here, whatever its state: the list's own thread is on screen from then on.
 * One that it should have by now may have been deleted.
 */
export function settleListedComments(
  pending: readonly PendingComment[],
  threads: readonly CommentThreadWire[] | null,
): void {
  if (threads === null) return;
  for (const { request } of pending) {
    const { threadId } = request.ids;
    const delivery = deliveries.get(threadId);
    if (threads.some((thread) => thread.threadId === threadId))
      settle(request.epicId, threadId);
    else if (delivery !== undefined) void removeIfDeleted(delivery, request);
  }
}

/** Takes the moment a pin of the comment is first drawn. */
export function notePendingPinDrawn(threadId: string): void {
  const delivery = deliveries.get(threadId);
  if (delivery !== undefined) delivery.pinDrawnAt ??= performance.now();
}

function start(delivery: Delivery): void {
  delivery.resends = 0;
  window.clearTimeout(delivery.windowTimer);
  delivery.windowTimer = window.setTimeout(() => {
    if (!isUnsettled(delivery)) return;
    delivery.mayBeSaved ||= delivery.sending;
    fail(delivery, "unsent");
  }, SAVE_WINDOW_MS);
  window.clearTimeout(delivery.stillSavingTimer);
  delivery.stillSavingTimer = window.setTimeout(() => {
    if (readStatus(delivery)?.state === "saving") showChecking(delivery);
  }, STILL_SAVING_AFTER_MS);
  send(delivery);
}

function readStatus(delivery: Delivery): PendingCommentStatus | null {
  return readPendingComment(delivery.epicId, delivery.threadId)?.status ?? null;
}

function setStatus(delivery: Delivery, status: PendingCommentStatus): void {
  usePendingCommentStore
    .getState()
    .setStatus(delivery.epicId, delivery.threadId, status);
}

function showChecking(delivery: Delivery): void {
  setStatus(delivery, {
    state: "checking",
    unsent: !delivery.sending && !delivery.mayBeSaved,
  });
}

function isUnsettled(delivery: Delivery): boolean {
  const state = readStatus(delivery)?.state;
  return state === "saving" || state === "checking";
}

/**
 * Follows the comment while it is pending, so it is finished with no surface
 * mounted: a pushed list that has it settles it, a regained connection or a
 * newer server sends it, and removing it from the store ends everything.
 */
function watch(delivery: Delivery): () => void {
  const { epicId, threadId, artifactId } = delivery;
  const onConnectionChange = (): void => {
    if (!delivery.waiting) return;
    const wasConnected = delivery.connected;
    delivery.connected = isConnected(delivery);
    if (delivery.connected && !wasConnected) send(delivery);
  };
  const stops = [
    usePendingCommentStore.subscribe(() => {
      if (readPendingComment(epicId, threadId) === null) stop(delivery);
    }),
    subscribeNegotiatedManifests(onConnectionChange),
    subscribeToRegisteredEpics(getOpenEpicRegistry(), [epicId], () => {
      const listed = livePushedThreads(epicId, artifactId)?.some(
        (thread) => thread.threadId === threadId,
      );
      if (listed === true) settle(epicId, threadId);
      else onConnectionChange();
    }),
  ];
  return () => stops.forEach((unsubscribe) => unsubscribe());
}

function stop(delivery: Delivery): void {
  deliveries.delete(delivery.threadId);
  delivery.stopWatching();
  [
    delivery.resendTimer,
    delivery.stillSavingTimer,
    delivery.windowTimer,
    delivery.deletionCheckTimer,
    ...delivery.refreshTimers,
  ].forEach((timer) => window.clearTimeout(timer));
}

/** The comment is saved and its own thread is listed, or was deleted since. */
function settle(epicId: string, threadId: string): void {
  const delivery = deliveries.get(threadId);
  if (delivery !== undefined) recordCreated(delivery);
  usePendingCommentStore.getState().remove(epicId, threadId);
}

function recordCreated(delivery: Delivery): void {
  const entry = readPendingComment(delivery.epicId, delivery.threadId);
  if (delivery.recorded || entry === null) return;
  delivery.recorded = true;
  Analytics.getInstance().track(AnalyticsEvent.CommentCreated, {
    has_mention: extractUserMentionIds(entry.request.content).length > 0,
    press_to_pin_ms:
      delivery.pinDrawnAt === null
        ? null
        : reportedMs(delivery.pinDrawnAt - delivery.pressedAt),
    press_to_saved_ms: reportedMs(performance.now() - delivery.pressedAt),
  });
}

function reportedMs(elapsed: number): number {
  return Math.min(Math.round(elapsed), MAX_REPORTED_MS);
}

function send(delivery: Delivery): void {
  const entry = readPendingComment(delivery.epicId, delivery.threadId);
  if (entry === null || delivery.sending || !isUnsettled(delivery)) return;
  window.clearTimeout(delivery.resendTimer);
  const peer = readPeer(delivery.epicId, delivery.lastClient);
  if (peer === null) waitForConnection(delivery);
  else void sendTo(delivery, peer, entry.request);
}

async function sendTo(
  delivery: Delivery,
  peer: CommentPeer,
  request: PendingCommentRequest,
): Promise<void> {
  delivery.sending = true;
  delivery.waiting = false;
  delivery.lastClient = peer.client;
  // In this same step the comment stops being editable, so no new ids can go
  // out for a text that is on its way.
  if (readStatus(delivery)?.state === "checking") showChecking(delivery);
  /** Whether the comment is still pending when its send ends. */
  const endSend = (): boolean => {
    delivery.sending = false;
    return deliveries.get(delivery.threadId) === delivery;
  };
  let response: CreateCommentThreadResponse;
  try {
    response = await createThread(peer, request);
  } catch (error) {
    if (endSend()) onFailure(delivery, error, peer.hostId);
    return;
  }
  if (endSend()) onAnswer(delivery, request, response);
}

async function createThread(
  peer: CommentPeer,
  request: PendingCommentRequest,
): Promise<CreateCommentThreadResponse> {
  const finishPoolWrite = beginPoolCommentWrite(
    peer.handle,
    peer.hostId,
    request.epicId,
  );
  try {
    return await peer.client.requestWithOptions(
      CREATE_WITH_IDS.method,
      request,
      {
        // The ids make a repeated create write nothing, so each send has a key
        // of its own.
        idempotencyKey: crypto.randomUUID(),
        responseTimeoutMs: null,
        requiredHostMethodVersion: CREATE_WITH_IDS,
        signal: undefined,
      },
    );
  } finally {
    finishPoolWrite?.();
  }
}

function onAnswer(
  delivery: Delivery,
  request: PendingCommentRequest,
  response: CreateCommentThreadResponse,
): void {
  const { threadId, commentId } = request.ids;
  if (response.threadId !== threadId || response.commentId !== commentId) {
    // The server ignored the ids, so another send could add a second comment.
    // Only the person decides on one.
    appLogger.warn("[comments] comment saved under other ids", {
      artifactId: delivery.artifactId,
    });
    delivery.mayBeSaved = true;
    fail(delivery, "unconfirmed");
    return;
  }
  endSending(delivery);
  setStatus(delivery, { state: "saved" });
  recordCreated(delivery);
  delivery.refreshTimers.push(
    ...LIST_REFRESH_AT_MS.map((delay) =>
      window.setTimeout(() => void refreshList(delivery, request), delay),
    ),
    window.setTimeout(() => {
      delivery.deletionCheckOwed = true;
      void checkUnlisted(delivery, request);
    }, LAST_LIST_REFRESH_AT_MS),
  );
}

/**
 * Reads the list again and then asks about the comment, which leaves by itself
 * if that list has it. With no list on screen, the next one shown asks.
 */
async function checkUnlisted(
  delivery: Delivery,
  request: PendingCommentRequest,
): Promise<void> {
  const read = await refreshList(delivery, request);
  if (read === true) await removeIfDeleted(delivery, request);
  else if (read === false) checkUnlistedLater(delivery, request);
}

/**
 * The list on screen may come back the same, which no surface reports, so it
 * is not left to the surfaces to ask again. They all share this one wait.
 */
function checkUnlistedLater(
  delivery: Delivery,
  request: PendingCommentRequest,
): void {
  window.clearTimeout(delivery.deletionCheckTimer);
  if (deliveries.get(delivery.threadId) !== delivery) return;
  delivery.deletionCheckTimer = window.setTimeout(
    () => void checkUnlisted(delivery, request),
    RESEND_INTERVAL_MS,
  );
}

/**
 * A saved comment that someone deletes before this app reads it is in no list,
 * and would stay on screen. The server says so when it is sent once more, which
 * is done a single time, once a list lacks it.
 */
async function removeIfDeleted(
  delivery: Delivery,
  request: PendingCommentRequest,
): Promise<void> {
  if (!delivery.deletionCheckOwed || readStatus(delivery)?.state !== "saved")
    return;
  const peer = readPeer(delivery.epicId, delivery.lastClient);
  if (peer === null) {
    checkUnlistedLater(delivery, request);
    return;
  }
  delivery.deletionCheckOwed = false;
  try {
    await createThread(peer, request);
  } catch (error) {
    const failure = toHostRpcError(error, CREATE_WITH_IDS.method);
    if (wasDeleted(failure)) settle(delivery.epicId, delivery.threadId);
    else if (hostWriteFailureOutcome(failure, peer.hostId) === "not-sent") {
      delivery.deletionCheckOwed = true;
      checkUnlistedLater(delivery, request);
    }
  }
}

function wasDeleted(failure: HostRpcError): boolean {
  return failure.code === "E_COMMENT_CREATED_THEN_DELETED";
}

function onFailure(delivery: Delivery, error: unknown, hostId: string): void {
  const failure = toHostRpcError(error, CREATE_WITH_IDS.method);
  const outcome = hostWriteFailureOutcome(failure, hostId);
  appLogger.warn("[comments] comment not confirmed", {
    artifactId: delivery.artifactId,
    code: failure.code,
    outcome,
  });
  if (outcome === "refused") {
    if (wasDeleted(failure)) {
      settle(delivery.epicId, delivery.threadId);
      return;
    }
    const refusal = PENDING_COMMENT_REFUSALS.find(
      (code) => code === failure.code,
    );
    if (refusal !== undefined) {
      fail(delivery, refusal);
      return;
    }
  }
  if (!isUnsettled(delivery)) return;
  if (outcome === "not-sent") {
    if (readStatus(delivery)?.state === "checking") showChecking(delivery);
    waitForConnection(delivery);
    return;
  }
  // Any other refusal can come from a server that passed the write on first.
  if (!delivery.mayBeSaved) {
    delivery.mayBeSaved = true;
    // Attempts that never went out don't slow the first follow-ups down.
    delivery.resends = 0;
  }
  showChecking(delivery);
  scheduleResend(delivery);
  const entry = readPendingComment(delivery.epicId, delivery.threadId);
  if (entry !== null) void refreshList(delivery, entry.request);
}

function waitForConnection(delivery: Delivery): void {
  delivery.waiting = true;
  delivery.connected = isConnected(delivery);
  scheduleResend(delivery);
}

function scheduleResend(delivery: Delivery): void {
  const delay = RESEND_DELAYS_MS.at(delivery.resends) ?? RESEND_INTERVAL_MS;
  delivery.resends += 1;
  delivery.resendTimer = window.setTimeout(() => send(delivery), delay);
}

function endSending(delivery: Delivery): void {
  delivery.waiting = false;
  window.clearTimeout(delivery.resendTimer);
  window.clearTimeout(delivery.windowTimer);
}

/** A refusal says nothing about an earlier send whose answer was lost. */
function fail(delivery: Delivery, reason: PendingCommentFailure): void {
  endSending(delivery);
  setStatus(delivery, {
    state: "failed",
    reason: delivery.mayBeSaved ? "unconfirmed" : reason,
  });
}

/** With no server known, any open comment list may be the one to read. */
function isAnyListShown(): boolean {
  return (
    queryClient.getQueryCache().findAll({
      type: "active",
      predicate: ({ queryKey }) =>
        hostQueryKeys.matchesMethodOnAnyHost(
          queryKey,
          "epic.listCommentThreads",
        ),
    }).length > 0
  );
}

/**
 * Reads the list again from whichever server the task is on by now, and tells
 * whether it could be read. `null` when nothing on screen shows it.
 */
async function refreshList(
  delivery: Delivery,
  request: PendingCommentRequest,
): Promise<boolean | null> {
  const { epicId, artifactId, lastClient } = delivery;
  if (livePushedThreads(epicId, artifactId) !== null) return true;
  const hostId = currentClient(epicId, lastClient)?.getActiveHostId() ?? null;
  if (hostId === null) return isAnyListShown() ? false : null;
  const viewerUserId = useAuthStore.getState().contextMetadata?.userId ?? "";
  await invalidateCommentThreads(
    queryClient,
    { hostId, viewerUserId },
    request,
    false,
  );
  const shown = queryClient.getQueryCache().findAll({
    queryKey: commentThreadsQueryKey(
      hostId,
      { epicId, artifactType: request.artifactType, artifactId },
      viewerUserId,
    ),
    type: "active",
  });
  return shown.length === 0
    ? null
    : shown.some(({ state }) => !state.isInvalidated);
}
