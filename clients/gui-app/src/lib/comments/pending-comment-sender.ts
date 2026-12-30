import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  toHostRpcError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  CommentThreadWire,
  CreateCommentThreadAnchor,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { extractUserMentionIds } from "@traycer/protocol/notifications/comment-notification-utils";
import { toast } from "sonner";
import {
  beginPoolCommentWrite,
  invalidateCommentThreads,
  mayWriteComments,
} from "@/hooks/comments/use-comment-thread-mutations";
import {
  commentTargetStands,
  type CommentWriteTarget,
} from "@/hooks/comments/use-comment-target-stands";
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
import { holdRegisteredArtifactPin } from "@/lib/registries/registered-artifact-pin";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import {
  joinBoardOrder,
  noteMissedRevision,
  noteSavedTid,
  savedTid,
  type BoardFile,
} from "./board-file-order";
import {
  captureCommentOrigin,
  commentOriginStands,
  type CommentWriteOrigin,
} from "./comment-write-origin";
import { editPendingComment } from "./edit-pending-comment";
import {
  commentDraftOwner,
  subscribeToCommentEditors,
} from "./comment-editor-registry";
import type {
  ElementStamp,
  ElementStamper,
  StampInsertion,
} from "./element-stamp";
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
export const LAST_LIST_REFRESH_AT_MS = 10_000;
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

/** What a comment is saved on, and what its board's file still needs. */
interface PlacedAnchor {
  readonly anchor: CreateCommentThreadAnchor;
  /** The board whose file does not have the element's id yet, if any. */
  readonly board: BoardFile | null;
  /** The live element with that id, for the comment that writes it. */
  readonly stamp: ElementStamp | null;
}

interface Delivery extends CommentWriteTarget {
  readonly threadId: string;
  readonly elementId: string | null;
  readonly board: BoardFile | null;
  /** Dropped once the file has the id, or may never get it. */
  stamp: ElementStamp | null;
  insertion: StampInsertion | null;
  /** Waits for what came before it on its board. */
  queued: boolean;
  leaveBoard: (changed: boolean) => void;
  /** The task session of the press, rebound only by an explicit Retry. */
  origin: CommentWriteOrigin;
  /** Serves the sends after the task's last tab is closed. */
  lastClient: HostClient<HostRpcRegistry>;
  readonly pressedAt: number;
  pinDrawnAt: number | null;
  recorded: boolean;
  sending: boolean;
  /** The last attempt did not go out, so a regained connection sends at once. */
  waiting: boolean;
  connected: boolean;
  /** A send may have landed. Only {@link PROOF_OF_NO_SAVE} says it did not. */
  mayBeSaved: boolean;
  returnDraft: boolean;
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
/** The pending comment that last wrote each element id. */
const idWriters = new Map<string, Delivery>();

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
    commentTargetStands(peer.handle, delivery) &&
    (peer.handle === null ||
      peer.handle.store.getState().hostTransportStatus === "open")
  );
}

/** The threads the task's own stream pushes, or `null` while the poll answers. */
export function livePushedThreads(
  epicId: string,
  artifactId: string,
): readonly CommentThreadWire[] | null {
  const state = getOpenEpicRegistry().peek(epicId)?.store.getState();
  return state?.recordsTransportStatus === "open"
    ? selectLaneCommentThreads(state.commentThreads.byArtifactId, artifactId)
    : null;
}

function isInPushedList({ epicId, artifactId, threadId }: Delivery): boolean {
  return (
    livePushedThreads(epicId, artifactId)?.some(
      (thread) => thread.threadId === threadId,
    ) === true
  );
}

/** Whether the task's server can save comments with no box open. */
export function savesInBackground(epicId: string): boolean {
  return readPeer(epicId, null) !== null;
}

/** Whether the board's file has the id, so nothing has to be written there. */
async function isIdInFile(
  { boardPath }: BoardFile,
  elementId: string,
  stamper: ElementStamper | null,
): Promise<boolean> {
  if (savedTid(elementId) !== null) return true;
  if ((await stamper?.isInFile(boardPath, elementId)) !== true) return false;
  noteSavedTid(elementId);
  return true;
}

/**
 * The draft's anchor with an id for its element, which is put on the live one
 * when its file has none. `null` for an element that cannot take an id there.
 */
async function placeAnchor(
  { anchor, artifactId, selection }: AnchoredCommentDraft,
  stamper: ElementStamper | null,
): Promise<PlacedAnchor | "page-changed" | null> {
  if (anchor.kind === "artifact" || anchor.kind === "canvas-point")
    return { anchor, board: null, stamp: null };
  const elementId = anchor.elementId ?? crypto.randomUUID();
  const placed = { ...anchor, elementId };
  const board = { artifactId, boardPath: anchor.artboard };
  if (anchor.elementId !== null) {
    const writer = idWriters.get(elementId);
    if (writer !== undefined && isUnsettled(writer))
      return { anchor: placed, board, stamp: null };
    if (await isIdInFile(board, elementId, stamper))
      return { anchor: placed, board: null, stamp: null };
  }
  if (
    stamper === null ||
    selection === null ||
    selection.element.generated ||
    selection.element.marker === null
  )
    return anchor.elementId === null ? null : "page-changed";
  const stamp = await stamper.stamp(selection, elementId);
  // Its own box can still save it: the server writes the id by itself.
  if (stamp === "refused" && anchor.elementId === null) return null;
  return typeof stamp === "string"
    ? "page-changed"
    : { anchor: placed, board, stamp };
}

/** The anchor as a saved thread stores it. */
function storedAnchor(
  anchor: CreateCommentThreadAnchor,
): Partial<CommentThreadWire["data"]> {
  switch (anchor.kind) {
    case "artifact":
      return { anchorKind: anchor.kind };
    case "canvas-point": {
      const { kind, page, x, y, label, noteId } = anchor;
      return { anchorKind: kind, page, x, y, label, noteId };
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
 * no component involved. `"page-changed"` when the element is not where it was
 * picked any more. `null` when this draft has to be saved by its own box: the
 * server is older than 1.4, the element cannot take an id on its page, or the
 * box already sent it, without ids.
 */
export async function savePendingComment(
  epicId: string,
  draft: AnchoredCommentDraft,
  content: JsonContent,
  stamper: ElementStamper | null,
): Promise<{ readonly threadId: string } | "page-changed" | null> {
  const pressedAt = performance.now();
  const origin = captureCommentOrigin(
    getOpenEpicRegistry().peek(epicId),
    epicId,
  );
  const author = useAuthStore.getState().contextMetadata;
  const peer = readPeer(epicId, null);
  if (
    !commentOriginStands(origin) ||
    peer === null ||
    author === null ||
    draft.submissions !== undefined ||
    draft.insertedId !== undefined
  )
    return null;
  const placed = await placeAnchor(draft, stamper);
  if (placed === null || placed === "page-changed") return placed;
  const { anchor, board, stamp } = placed;
  // Nothing of an account outlives its sign-out, and no comment its session.
  if (!commentOriginStands(origin)) {
    stamp?.disown();
    return "page-changed";
  }
  const elementId = "elementId" in anchor ? anchor.elementId : null;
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
    // As it was picked: by the time Edit opens it, the page has lost the id.
    draft: { ...draft, content, elementLost: undefined },
    status: { state: "saving" },
  });
  const delivery: Delivery = {
    epicId,
    threadId: ids.threadId,
    artifactType,
    artifactId,
    elementId,
    board,
    stamp,
    insertion: null,
    queued: false,
    leaveBoard: () => {},
    origin,
    lastClient: peer.client,
    pressedAt,
    pinDrawnAt: null,
    recorded: false,
    sending: false,
    waiting: false,
    connected: true,
    mayBeSaved: false,
    returnDraft: false,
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
  if (stamp !== null && elementId !== null) idWriters.set(elementId, delivery);
  delivery.stopWatching = watch(delivery);
  start(delivery);
  return { threadId: ids.threadId };
}

/** Sends an unconfirmed comment again under the same ids. */
export function retryPendingComment(threadId: string): void {
  const delivery = deliveries.get(threadId);
  if (delivery === undefined) return;
  const status = readStatus(delivery);
  if (status?.state !== "failed" || status.reason !== "unconfirmed") return;
  const { epicId } = delivery;
  const handle = getOpenEpicRegistry().peek(epicId);
  const origin =
    handle === null ? delivery.origin : captureCommentOrigin(handle, epicId);
  if (
    origin.userId !== delivery.origin.userId ||
    !commentOriginStands(origin) ||
    !commentTargetStands(handle, delivery)
  )
    return;
  delivery.origin = origin;
  setStatus(delivery, { state: "saving" });
  start(delivery);
}

/**
 * Takes the thread list a surface shows. A saved comment that is in it is
 * removed here: the list's own thread is on screen from then on. One that it
 * should have by now may have been deleted. A comment that is not saved yet
 * stays pending while it is listed: a server also lists what it has only
 * queued, and can still turn down.
 */
export function settleListedComments(
  pending: readonly PendingComment[],
  threads: readonly CommentThreadWire[] | null,
): void {
  if (threads === null) return;
  for (const comment of pending) {
    const { epicId, ids } = comment.request;
    const { threadId } = ids;
    const delivery = deliveries.get(threadId);
    if (threads.some((thread) => thread.threadId === threadId)) {
      if (comment.status.state === "saved") settle(epicId, threadId);
    } else if (delivery !== undefined)
      void removeIfDeleted(delivery, requestOf(delivery, comment));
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
  joinBoard(delivery);
}

/** Sends the comment once its board's file has settled, at once if it has. */
function joinBoard(delivery: Delivery): void {
  if (delivery.board === null) {
    send(delivery);
    return;
  }
  delivery.queued = true;
  delivery.leaveBoard = joinBoardOrder(
    delivery.board,
    delivery.insertion === null ? "save" : "resave",
    () => void takeTurn(delivery),
  );
}

async function takeTurn(delivery: Delivery): Promise<void> {
  delivery.queued = false;
  if (delivery.stamp !== null) {
    const insertion = await delivery.stamp.insertion();
    if (!isUnsettled(delivery)) return;
    if (typeof insertion === "string") {
      fail(delivery, insertion);
      return;
    }
    delivery.insertion = insertion;
  }
  send(delivery);
}

/**
 * The board's file has the element's id, as its live page does. `written` tells
 * whether this very save put it there.
 */
function settleBoard(delivery: Delivery, written: boolean): void {
  if (delivery.elementId !== null) noteSavedTid(delivery.elementId);
  delivery.stamp = null;
  delivery.leaveBoard(written);
}

/**
 * The board's file may never get the id its live page has. A page that counted
 * as having it is loaded again, and the comments waiting behind this one lose
 * their elements with it.
 */
function abandonBoard(delivery: Delivery): void {
  const { elementId, board, stamp, insertion } = delivery;
  delivery.queued = false;
  delivery.stamp = null;
  if (stamp !== null) {
    stamp.disown();
    for (const other of deliveries.values())
      if (
        other.queued &&
        other.board?.artifactId === board?.artifactId &&
        other.board?.boardPath === board?.boardPath &&
        (insertion !== null || other.elementId === elementId)
      )
        fail(other, "page-changed");
  }
  delivery.leaveBoard(false);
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
 * mounted: a pushed list that has it once it is saved settles it, a regained
 * connection, a newer server or a fresh answer for its artifact sends it, and
 * removing it from the store ends everything.
 */
function watch(delivery: Delivery): () => void {
  const { epicId, artifactId, threadId } = delivery;
  const onConnectionChange = (): void => {
    if (!delivery.waiting) return;
    if (!commentOriginStands(delivery.origin)) {
      send(delivery);
      return;
    }
    const wasConnected = delivery.connected;
    delivery.connected = isConnected(delivery);
    if (delivery.connected && !wasConnected) send(delivery);
  };
  const stops = [
    usePendingCommentStore.subscribe(() => {
      if (readPendingComment(epicId, threadId) === null) stop(delivery);
    }),
    subscribeNegotiatedManifests(onConnectionChange),
    subscribeToCommentEditors(() => returnUnsentDraft(delivery)),
    getEpicSessionController().subscribe(() => {
      if (
        !commentOriginStands(delivery.origin) &&
        !delivery.sending &&
        isUnsettled(delivery)
      ) {
        withdraw(delivery);
      }
    }),
    holdRegisteredArtifactPin(epicId, artifactId, onConnectionChange),
    subscribeToRegisteredEpics(getOpenEpicRegistry(), [epicId], () => {
      if (readStatus(delivery)?.state === "saved" && isInPushedList(delivery))
        settle(epicId, threadId);
      else onConnectionChange();
    }),
  ];
  return () => stops.forEach((unsubscribe) => unsubscribe());
}

function stop(delivery: Delivery): void {
  const { elementId } = delivery;
  deliveries.delete(delivery.threadId);
  abandonBoard(delivery);
  if (elementId !== null && idWriters.get(elementId) === delivery)
    idWriters.delete(elementId);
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
  if (delivery !== undefined) {
    recordCreated(delivery);
    settleBoard(delivery, false);
  }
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
  if (!commentOriginStands(delivery.origin)) {
    withdraw(delivery);
    return;
  }
  const peer = readPeer(delivery.epicId, delivery.lastClient);
  if (peer === null) waitForConnection(delivery);
  else void sendTo(delivery, peer, requestOf(delivery, entry));
}

/** The comment with the change to its board, worked out at its turn. */
function requestOf(
  { insertion }: Delivery,
  { request }: PendingComment,
): PendingCommentRequest {
  const { anchor } = request;
  return insertion === null || anchor === undefined || !("elementId" in anchor)
    ? request
    : { ...request, anchor: { ...anchor, insert: insertion.insert } };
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
    response = await createThread(peer, delivery.origin, request);
  } catch (error) {
    if (endSend()) onFailure(delivery, error, peer.hostId);
    return;
  }
  if (endSend()) onAnswer(delivery, request, response);
}

async function createThread(
  peer: CommentPeer,
  origin: CommentWriteOrigin,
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
        dispatchSignal: guardHostDispatch(
          new AbortController().signal,
          () =>
            commentOriginStands(origin) &&
            commentTargetStands(peer.handle, request),
        ),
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
  const { stamp, insertion } = delivery;
  // An answer from the thread's own record says nothing of the board.
  if (
    response.board !== undefined &&
    response.board.sha256After !== insertion?.sha256After
  )
    stamp?.disown();
  settleBoard(delivery, response.board !== undefined);
  if (isInPushedList(delivery)) {
    settle(delivery.epicId, threadId);
    return;
  }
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
  // Asking is a send, and nothing is sent once the session has ended.
  if (!commentOriginStands(delivery.origin)) return;
  const peer = readPeer(delivery.epicId, delivery.lastClient);
  if (peer === null) {
    checkUnlistedLater(delivery, request);
    return;
  }
  delivery.deletionCheckOwed = false;
  try {
    await createThread(peer, delivery.origin, request);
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
    if (!commentOriginStands(delivery.origin)) {
      withdraw(delivery);
      return;
    }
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
}

/**
 * Ends a comment whose session is over before it left. One that no send can
 * have saved goes back to its box with its text, unless a newer draft is open
 * or no surface shows the artifact: then it stays, failed, to be edited.
 */
function withdraw(delivery: Delivery): void {
  const { epicId, threadId, origin } = delivery;
  // Nothing of an account is shown once it has signed out.
  if (useAuthStore.getState().contextMetadata?.userId !== origin.userId) {
    usePendingCommentStore.getState().remove(epicId, threadId);
    return;
  }
  delivery.returnDraft = !delivery.mayBeSaved;
  fail(delivery, "unsent");
  toast.error("Couldn't post comment.");
  returnUnsentDraft(delivery);
}

function returnUnsentDraft(delivery: Delivery): void {
  const { epicId, artifactId, threadId } = delivery;
  if (!delivery.returnDraft) return;
  const entry = readPendingComment(epicId, threadId);
  if (
    entry === null ||
    commentDraftOwner(epicId, artifactId, entry.draft, "origin") === null
  )
    return;
  delivery.returnDraft = false;
  if (useAnchoredDraftStore.getState().byEpicId[epicId] === undefined)
    editPendingComment(epicId, threadId, "origin");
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

/**
 * A server refuses for the board only after it looked for the comment's ids and
 * did not find them, so no earlier send saved the comment either. Any other
 * refusal says nothing about an earlier send whose answer was lost.
 */
const PROOF_OF_NO_SAVE: ReadonlySet<PendingCommentFailure> = new Set([
  "E_COMMENT_BOARD_STALE",
  "E_COMMENT_TID_COLLISION",
  "E_COMMENT_BOARD_UNAVAILABLE",
]);

function fail(delivery: Delivery, reason: PendingCommentFailure): void {
  endSending(delivery);
  const isUnconfirmed = delivery.mayBeSaved && !PROOF_OF_NO_SAVE.has(reason);
  setStatus(delivery, {
    state: "failed",
    reason: isUnconfirmed ? "unconfirmed" : reason,
  });
  abandonBoard(delivery);
  const { board, insertion } = delivery;
  if (
    reason === "E_COMMENT_BOARD_STALE" &&
    board !== null &&
    insertion !== null
  )
    noteMissedRevision(board, insertion.insert.servedSha256);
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
