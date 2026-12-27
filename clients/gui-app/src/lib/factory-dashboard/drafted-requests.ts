import type { JsonContent } from "@traycer/protocol/common/registry";
import { dashboardRequestIdsInContent } from "@traycer/protocol/common/dashboard-request-mention";
import { withoutDashboardRequest } from "@/lib/factory-dashboard/dashboard-request-draft";
import {
  chatDraftAddressFromKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

/** Whose draft holds a request; `chatId` is null in the draft of a new bot. */
export interface DraftedRequest {
  readonly requestId: string;
  readonly chatId: string | null;
}

const NO_IDS: readonly string[] = [];
const idsByContent = new WeakMap<JsonContent, readonly string[]>();

function requestIdsIn(
  content: JsonContent | null | undefined,
): readonly string[] {
  if (content === undefined || content === null) return NO_IDS;
  const known = idsByContent.get(content);
  if (known !== undefined) return known;
  const ids = dashboardRequestIdsInContent(content);
  idsByContent.set(content, ids);
  return ids;
}

/** Every request waiting in a draft of the task on this device. */
export function draftedRequests(epicId: string): readonly DraftedRequest[] {
  const { drafts } = useComposerDraftStore.getState();
  const inChats = Object.entries(drafts).flatMap(([key, draft]) => {
    const ids = requestIdsIn(draft?.content);
    if (ids.length === 0) return [];
    const address = chatDraftAddressFromKey(key);
    return address?.epicId === epicId
      ? ids.map((requestId) => ({ requestId, chatId: address.chatId }))
      : [];
  });
  const newChat =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  return [
    ...inChats,
    ...requestIdsIn(newChat?.content).map((requestId) => ({
      requestId,
      chatId: null,
    })),
  ];
}

export function subscribeDraftedRequests(onChange: () => void): () => void {
  const stops = [
    useComposerDraftStore.subscribe(onChange),
    useNewConversationModalStore.subscribe(onChange),
  ];
  return () => stops.forEach((stop) => stop());
}

/** Takes a request out of the draft that holds it, with its untouched note. */
export function removeDraftedRequest(
  epicId: string,
  drafted: DraftedRequest,
  note: string,
): void {
  const { chatId, requestId } = drafted;
  if (chatId === null) {
    const store = useNewConversationModalStore.getState();
    const content = store.draftPatchesByEpicId[epicId]?.content;
    if (content === undefined || content === null) return;
    store.setContent(epicId, withoutDashboardRequest(content, requestId, note));
    return;
  }
  const address = { epicId, chatId };
  const { content } = readComposerDraftSnapshot(address);
  useComposerDraftStore
    .getState()
    .replaceDraft(
      address,
      withoutDashboardRequest(content, requestId, note),
      null,
    );
}

/** Long enough for a chip to be cut from one draft and pasted into another. */
export const REMOVED_REQUEST_SETTLE_MS = 5_000;

/**
 * Sending a message empties its draft too, and a message to a computer that
 * has to wake is accepted minutes later. What still says "not sent" after
 * this was deleted with its draft.
 */
export const EMPTIED_DRAFT_SETTLE_MS = 180_000;

export const REMOVED_REQUEST_RETRY_MS = 180_000;

/** `unread` when the host could not say where the request stands. */
export type RemovalOutcome = "settled" | "unread" | "cancelFailed";

/**
 * What a request was taken out of: a draft the person edited, a draft that
 * was emptied, as a send does, or a message that waited in the queue.
 */
export type RequestTakenFrom = "draft" | "emptiedDraft" | "queue";

const draftsAside = new Map<string, DraftAside>();
const asideListeners = new Set<() => void>();

interface DraftAside {
  readonly address: ChatDraftAddress;
  readonly content: JsonContent;
}

export function hasDraftAside(
  address: ChatDraftAddress,
  hasWriting: (content: JsonContent) => boolean,
): boolean {
  for (const draft of draftsAside.values()) {
    if (
      draft.address.epicId === address.epicId &&
      draft.address.chatId === address.chatId &&
      hasWriting(draft.content)
    )
      return true;
  }
  return false;
}

export function subscribeDraftAsideEnd(listener: () => void) {
  asideListeners.add(listener);
  return () => {
    asideListeners.delete(listener);
  };
}

/** A queue edit has taken the message box; the draft comes back after it. */
export function setDraftAside(holderId: string, draft: DraftAside): void {
  draftsAside.set(holderId, draft);
}

/** The draft is in its message box again, or gone for good. */
export function endDraftAside(holderId: string): void {
  if (!draftsAside.delete(holderId)) return;
  for (const listener of asideListeners) listener();
}

const queueListeners = new Set<
  (epicId: string, requestIds: readonly string[]) => void
>();

/**
 * Says that the agent will not get a queued message as it was: it was
 * cancelled, for which `after` is `null`, or its edit was saved.
 */
export function takeRequestsFromQueue(
  epicId: string,
  before: JsonContent,
  after: JsonContent | null,
): void {
  const kept = requestIdsIn(after);
  const taken = requestIdsIn(before).filter((id) => !kept.includes(id));
  for (const listener of queueListeners) listener(epicId, taken);
}

/**
 * Tells of each request the person took out of its draft or of the queue,
 * once it has been in no draft of the task for a while. The caller asks the
 * host where the request stands before it cancels anything. Until that is
 * settled it is told again later, unless a draft holds the request by then. A
 * failed cancel shows a toast, so the second one is the last.
 */
export function watchRemovedRequests(
  epicId: string,
  onRemoved: (
    requestId: string,
    from: RequestTakenFrom,
  ) => Promise<RemovalOutcome>,
): () => void {
  let held = heldRequests(epicId);
  // The latest check of each request, from its wait to its outcome.
  const waiting = new Map<string, number>();
  const tellAfter = (
    ms: number,
    requestId: string,
    from: RequestTakenFrom,
    cancelFailed: boolean,
  ): void => {
    window.clearTimeout(waiting.get(requestId));
    const tell = async (): Promise<void> => {
      const outcome = await onRemoved(requestId, from);
      // Put back meanwhile, and maybe taken out again, which has its own check.
      if (waiting.get(requestId) !== timer) return;
      waiting.delete(requestId);
      const failed = outcome === "cancelFailed";
      if (outcome === "settled" || (failed && cancelFailed)) return;
      tellAfter(
        REMOVED_REQUEST_RETRY_MS,
        requestId,
        from,
        failed || cancelFailed,
      );
    };
    const timer = window.setTimeout(() => void tell(), ms);
    waiting.set(requestId, timer);
  };
  const settle = (requestId: string, from: RequestTakenFrom): void =>
    tellAfter(
      from === "emptiedDraft"
        ? EMPTIED_DRAFT_SETTLE_MS
        : REMOVED_REQUEST_SETTLE_MS,
      requestId,
      from,
      false,
    );
  const read = (): void => {
    const next = heldRequests(epicId);
    for (const requestId of next.keys()) {
      window.clearTimeout(waiting.get(requestId));
      waiting.delete(requestId);
    }
    for (const [requestId, was] of held) {
      if (next.has(requestId)) continue;
      settle(
        requestId,
        resetsOf(epicId, was.chatId) === was.resets ? "draft" : "emptiedDraft",
      );
    }
    held = next;
  };
  const fromQueue = (of: string, requestIds: readonly string[]): void => {
    if (of !== epicId) return;
    for (const requestId of requestIds)
      if (!held.has(requestId)) settle(requestId, "queue");
  };
  const stop = subscribeDraftedRequests(read);
  asideListeners.add(read);
  queueListeners.add(fromQueue);
  return () => {
    stop();
    asideListeners.delete(read);
    queueListeners.delete(fromQueue);
    for (const timer of waiting.values()) window.clearTimeout(timer);
    waiting.clear();
  };
}

interface HeldRequest {
  readonly chatId: string | null;
  readonly resets: number | null;
}

/** A draft holds it, also one a queue edit has put aside. */
export function isHeldRequest(epicId: string, requestId: string): boolean {
  return heldRequests(epicId).has(requestId);
}

function heldRequests(epicId: string): ReadonlyMap<string, HeldRequest> {
  const aside = [...draftsAside.values()].flatMap(({ address, content }) =>
    address.epicId === epicId
      ? requestIdsIn(content).map((requestId) => ({
          requestId,
          chatId: address.chatId,
        }))
      : [],
  );
  return new Map(
    [...aside, ...draftedRequests(epicId)].map(({ chatId, requestId }) => [
      requestId,
      { chatId, resets: resetsOf(epicId, chatId) },
    ]),
  );
}

/**
 * Moves when a draft is emptied or replaced from outside its message box, as
 * a send does, and never as the person types or deletes in it.
 */
function resetsOf(epicId: string, chatId: string | null): number | null {
  if (chatId !== null)
    return readComposerDraftSnapshot({ epicId, chatId }).resetEpoch;
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  return draftPatchesByEpicId[epicId] === undefined ? null : 0;
}
