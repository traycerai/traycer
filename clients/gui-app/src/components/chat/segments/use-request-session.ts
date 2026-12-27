import { useEffect } from "react";
import { create, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { OpenContentBlock } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import type {
  ExternalMessageNote,
  ExternalMessagePlace,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type {
  ChatRequestInput,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  answeredCallSubject,
  listeningAsk,
} from "@/components/chat/segments/request-card-text";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { useTranscriptAround } from "@/stores/chats/use-transcript-on-screen";
import {
  existingRequestActionId,
  isChatRunInProgress,
  pendingRequestInterruptId,
  type ChatSessionState,
  type RequestDecision,
} from "@/stores/chats/chat-session-store";

/**
 * The id of the message Traycer sends an agent a person's answer to request
 * `requestId` under (the host's `requestAnswerMessageId`).
 */
export function requestAnswerMessageId(requestId: string): string {
  return `${REQUEST_ANSWER_MESSAGE_PREFIX}${requestId}`;
}

/** The request an answer message delivers, or `null` for any other id. */
export function requestIdOfAnswerMessage(messageId: string): string | null {
  return messageId.startsWith(REQUEST_ANSWER_MESSAGE_PREFIX)
    ? messageId.slice(REQUEST_ANSWER_MESSAGE_PREFIX.length)
    : null;
}

const REQUEST_ANSWER_MESSAGE_PREFIX = "request-answer:";

/**
 * A settled request as its asking block records it, for the person's answer
 * bubble: which block asked and when, and what the answer was about.
 */
export type RecordedRequest = {
  readonly blockId: string;
  readonly askedAt: number;
  readonly settlement: ChatRequestSettlement;
} & (
  | { readonly kind: "question"; readonly input: ChatRequestInput }
  /** `subject`: the command, an edit's path, or the call. */
  | { readonly kind: "permission"; readonly subject: string }
  | { readonly kind: "secret"; readonly name: string }
);

/** The live session of the chat a card is drawn in, or one that holds nothing. */
function useCardSession() {
  const scope = useChatAttachmentScope();
  const handle = useExistingChatSessionHandle(
    scope?.epicId ?? "",
    scope?.chatId ?? "",
    scope?.hostId ?? null,
  );
  return handle === null ? noSessionSlice : handle.store;
}

/**
 * The card's session, or the transcript on screen where the card is drawn in
 * it (Focused view's own index).
 */
function useCardTranscript() {
  const scope = useChatAttachmentScope();
  return useTranscriptAround(scope, useCardSession());
}

/**
 * The settled request `requestId` from the block that raised it, in the
 * transcript this client holds; `null` while it is open or not loaded.
 */
export function useRecordedRequest(requestId: string): RecordedRequest | null {
  const transcript = useCardTranscript();
  return useStore(
    transcript,
    useShallow((state) => {
      for (const message of state.messages) {
        if (message.role !== "assistant") continue;
        for (const block of message.blocks) {
          const recorded = recordedRequestOf(block, requestId);
          if (recorded !== null) return recorded;
        }
      }
      return null;
    }),
  );
}

function recordedRequestOf(
  block: OpenContentBlock,
  requestId: string,
): RecordedRequest | null {
  if (
    block.type !== "tool_call" &&
    block.type !== "approval" &&
    block.type !== "file_change"
  ) {
    return null;
  }
  const stamp = block.request;
  if (stamp === null || stamp.requestId !== requestId) return null;
  const settlement = stamp.settlement;
  if (settlement === null) return null;
  const asked = {
    blockId: block.blockId,
    askedAt:
      block.type === "tool_call"
        ? (block.startedAt ?? block.timestamp)
        : block.timestamp,
    settlement,
  };
  if (block.type === "file_change") {
    return { ...asked, kind: "permission", subject: block.filePath };
  }
  if (stamp.secret !== null) {
    return { ...asked, kind: "secret", name: stamp.secret.name };
  }
  if (stamp.input !== null) {
    return { ...asked, kind: "question", input: stamp.input };
  }
  return {
    ...asked,
    kind: "permission",
    subject:
      stamp.listening === undefined
        ? answeredCallSubject({
            ...block,
            description: block.type === "approval" ? block.description : null,
          })
        : listeningAsk(stamp.listening),
  };
}

type ExternalMessage = Extract<
  Extract<OpenMessage, { readonly role: "user" }>["message"],
  { readonly kind: "external" }
>;

/** The notes about a place that ask the bot for nothing, as the host reads them. */
const ASKS_NOTHING: ReadonlySet<ExternalMessageNote["kind"]> = new Set([
  "deleted",
  "reaction",
  "level",
  "paused",
  "events_ended",
  "account_changed",
  "missed",
]);

/** Not a reaction, nor a note that only tells of something. */
function asksForSomething(
  message: Extract<OpenMessage, { role: "user" }>["message"],
): boolean {
  if (personReactionOfContent(message.content) !== null) return false;
  if (message.kind !== "external" || message.note === undefined) return true;
  // A `told` line names a sender only where somebody acted: a vote, a payment.
  if (message.note.kind === "told") return message.sender.displayName !== null;
  return !ASKS_NOTHING.has(message.note.kind);
}

/**
 * The message a waiting approval answers, for the card that holds the turn: it
 * has no stamp of its own. The one message that asks for something among those
 * the running turn had when the approval went up, its first and any steered in
 * before, as the host reads it for a request's card.
 *
 * `null` where there are more. Also `null` unless the host recorded the
 * approval under the running turn (a helper's goes under the turn that launched
 * it), and while a sub-agent of an earlier turn still runs, which can ask inside
 * this one. A judged call has no record until the judge hands it to the person.
 */
export function useRunningTurnMessage(approvalId: string): string | null {
  const store = useCardSession();
  return useStore(store, (state) => runningTurnMessageOf(state, approvalId));
}

function runningTurnMessageOf(
  state: CardSessionSlice,
  approvalId: string,
): string | null {
  const turn = state.activeTurn;
  if (turn === null || turn.userMessageId === null) return null;
  const asked = state.events.find(
    (event) =>
      event.type === "approval.requested" &&
      event.approvalId === approvalId &&
      event.turnId === turn.turnId,
  );
  if (asked === undefined) return null;
  const at = state.messages.findLastIndex(
    (message) =>
      message.role === "user" && message.messageId === turn.userMessageId,
  );
  if (at === -1) return null;
  // A steered message's row is stamped when it reaches the turn.
  const asking = state.messages
    .slice(at)
    .flatMap((message) =>
      message.role === "user" &&
      message.timestamp <= asked.timestamp &&
      asksForSomething(message.message)
        ? [message.messageId]
        : [],
    );
  if (asking.length !== 1 || earlierHelperRuns(state, at)) return null;
  return asking[0];
}

/** Whether a sub-agent or workflow from before row `at` is still running. */
function earlierHelperRuns(state: CardSessionSlice, at: number): boolean {
  const cardStillOpen = state.messages
    .slice(0, at)
    .some(
      (message) =>
        message.role === "assistant" &&
        message.blocks.some(
          (block) => block.type === "subagent" && block.status === "streaming",
        ),
    );
  if (cardStillOpen) return true;
  const ofThisTurn = new Set(
    [
      ...state.messages
        .slice(at + 1)
        .flatMap((message) =>
          message.role === "assistant" ? message.blocks : [],
        ),
      ...(state.liveAssistantMessage?.blocks ?? []),
    ].map(({ blockId }) => blockId),
  );
  return (state.backgroundItems ?? []).some(
    (item) =>
      (item.kind === "subagent" || item.kind === "workflow") &&
      !ofThisTurn.has(item.blockId),
  );
}

/** What somebody wrote to the bot in a place outside. */
export interface OutsideAsk {
  readonly sender: ExternalMessage["sender"];
  readonly place: ExternalMessagePlace;
}

/**
 * The outside message `messageId` as the transcript this client holds has it.
 * `null` for a note about the place, and for an event nobody wrote.
 */
export function useOutsideAsk(messageId: string | null): OutsideAsk | null {
  const transcript = useCardTranscript();
  return useStore(
    transcript,
    useShallow((state) =>
      messageId === null ? null : outsideAskIn(state.messages, messageId),
    ),
  );
}

function outsideAskIn(
  messages: ReadonlyArray<OpenMessage>,
  messageId: string,
): OutsideAsk | null {
  const record = messages.find(
    (message) => message.role === "user" && message.messageId === messageId,
  );
  if (record?.role !== "user" || record.message.kind !== "external")
    return null;
  const { note, place, sender } = record.message;
  if (place === undefined || place.message === null) return null;
  return note === undefined || note.kind === "edited"
    ? { sender, place }
    : null;
}

/** What the person has chosen for one field, before it is sent. */
export interface FieldDraft {
  readonly optionIds: ReadonlyArray<string>;
  /** The typed answer as it is sent: the plain text of `content` once edited. */
  readonly text: string;
  /**
   * The typed answer as the editor holds it, mention chips included; `null`
   * until the person edits it.
   */
  readonly content: JsonContent | null;
  readonly otherSelected: boolean;
}

/** A request's choices in this window, by field id, and whether they went out. */
interface RequestDraft {
  readonly page: number;
  readonly highlight: string | null;
  readonly fields: Readonly<Record<string, FieldDraft>>;
  readonly sent: "send" | "skip" | null;
  /** A permission's reason for a Deny, and whether its field is open. */
  readonly denial: { readonly open: boolean; readonly note: string };
}

const UNTOUCHED: RequestDraft = {
  page: 0,
  highlight: null,
  fields: {},
  sent: null,
  denial: { open: false, note: "" },
};

/**
 * Choices by request id. Outside the card because the windowed transcript
 * unmounts a row scrolled far away; a draft is the person's work. A request
 * with no entry here has not been touched. A card that unmounts once its
 * request is no longer open drops the entry.
 */
const useRequestDraftStore = create<{
  readonly drafts: Readonly<Record<string, RequestDraft>>;
}>()(() => ({ drafts: {} }));

export function readRequestDraft(requestId: string): RequestDraft | null {
  const { drafts } = useRequestDraftStore.getState();
  return Object.hasOwn(drafts, requestId) ? drafts[requestId] : null;
}

function dropRequestDraft(requestId: string): void {
  useRequestDraftStore.setState((state) => {
    if (!Object.hasOwn(state.drafts, requestId)) return state;
    return {
      drafts: Object.fromEntries(
        Object.entries(state.drafts).filter(([id]) => id !== requestId),
      ),
    };
  });
}

/** An `update` that returns the draft it was given writes nothing. */
export function updateRequestDraft(
  requestId: string,
  update: (current: RequestDraft) => RequestDraft,
): void {
  useRequestDraftStore.setState((state) => {
    const current = Object.hasOwn(state.drafts, requestId)
      ? state.drafts[requestId]
      : UNTOUCHED;
    const next = update(current);
    return next === current
      ? state
      : { drafts: { ...state.drafts, [requestId]: next } };
  });
}

type CardSessionSlice = Pick<
  ChatSessionState,
  | "pendingRequests"
  | "settledRequests"
  | "pendingActions"
  | "acceptedActions"
  | "errorNotices"
  | "access"
  | "runStatus"
  | "requestsProtocolSupported"
  | "requestAnswer"
  | "decideRequest"
  | "provideRequestSecret"
  | "interruptRequestNow"
  | "refusedInterruptRequestIds"
  | "messages"
  | "worktreeBinding"
  | "activeTurn"
  | "liveAssistantMessage"
  | "backgroundItems"
  | "events"
>;
const noSessionSlice = create<CardSessionSlice>()(() => ({
  pendingRequests: [],
  settledRequests: new Map(),
  pendingActions: {},
  acceptedActions: {},
  errorNotices: [],
  access: null,
  runStatus: "idle",
  requestsProtocolSupported: false,
  requestAnswer: () => null,
  decideRequest: () => null,
  provideRequestSecret: () => null,
  interruptRequestNow: () => null,
  refusedInterruptRequestIds: [],
  messages: [],
  worktreeBinding: null,
  activeTurn: null,
  liveAssistantMessage: null,
  backgroundItems: undefined,
  events: [],
}));

/**
 * What became of a `requestDecide` sent by this window:
 * - `"accepted"`: the host accepted this window's decision.
 * - `"rejected"`: the host refused it, or the request was already closed or
 *   settled before it could be sent; `settled` is how it settled when known.
 * - `"unknown"`: the chat disconnected or closed before an answer arrived, so
 *   the host may have taken the decision.
 */
export type RequestDecisionOutcome =
  | { readonly kind: "accepted" }
  | {
      readonly kind: "rejected";
      readonly settled: ChatRequestSettlement | null;
    }
  | { readonly kind: "unknown" };

interface LiveRequestState {
  readonly open: boolean;
  readonly settled: ChatRequestSettlement | null;
}

function liveRequestState(
  state: Pick<ChatSessionState, "pendingRequests" | "settledRequests">,
  requestId: string,
): LiveRequestState {
  const settled = state.settledRequests.get(requestId) ?? null;
  const live =
    state.pendingRequests.find((request) => request.id === requestId) ?? null;
  const current = settled ?? live?.settlement ?? null;
  return { open: live !== null && current === null, settled: current };
}

function readDecisionOutcome(
  state: Pick<
    ChatSessionState,
    | "pendingRequests"
    | "settledRequests"
    | "pendingActions"
    | "acceptedActions"
    | "errorNotices"
  >,
  requestId: string,
  actionId: string,
): RequestDecisionOutcome | null {
  if (Object.hasOwn(state.acceptedActions, actionId)) {
    return { kind: "accepted" };
  }
  if (Object.hasOwn(state.pendingActions, actionId)) {
    return null;
  }
  const { settled } = liveRequestState(state, requestId);
  // A reconnect drops a sent decision without a refusal, and the request may
  // read settled by that very decision: only a refusal or a No says it lost.
  if (
    settled?.outcome === "denied" ||
    state.errorNotices.some((notice) => notice.clientActionId === actionId)
  ) {
    return { kind: "rejected", settled };
  }
  return { kind: "unknown" };
}

function confirmDecisionInStore(
  store: {
    getState(): CardSessionSlice;
    subscribe(listener: (state: CardSessionSlice) => void): () => void;
  },
  requestId: string,
  decision: RequestDecision,
): Promise<RequestDecisionOutcome> {
  const state = store.getState();
  const before = liveRequestState(state, requestId);
  // decideRequest reuses an in-flight id. Its ack could be for a different
  // button, so only a fresh decision can confirm this press.
  if (!before.open || existingRequestActionId(state, requestId) !== null) {
    return Promise.resolve({ kind: "rejected", settled: before.settled });
  }
  const actionId = store.getState().decideRequest(requestId, decision, null);
  if (actionId === null) {
    return Promise.resolve({
      kind: "rejected",
      settled: liveRequestState(store.getState(), requestId).settled,
    });
  }
  const immediate = readDecisionOutcome(store.getState(), requestId, actionId);
  if (immediate !== null) return Promise.resolve(immediate);
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe((next) => {
      const outcome = readDecisionOutcome(next, requestId, actionId);
      if (outcome === null) return;
      unsubscribe();
      resolve(outcome);
    });
  });
}

/** What the chat's live session says about one request, for its card. */
export interface RequestSession<K extends ChatRequest["kind"]> {
  readonly live: Extract<ChatRequest, { kind: K }> | null;
  /** The settlement the stream told this client, kept once the request closes. */
  readonly settlement: ChatRequest["settlement"];
  /** An answer or decision from here is in flight or accepted. */
  readonly busy: boolean;
  /** An interrupt for this request is in flight. */
  readonly interrupting: boolean;
  /** The host refused an interrupt for this request: no turn to end. */
  readonly interruptRefused: boolean;
  readonly isOwner: boolean;
  readonly ownerName: string | null;
  readonly running: boolean;
  readonly supported: boolean;
  readonly requestAnswer: ChatSessionState["requestAnswer"];
  /** Delayed answers must re-check a request even when its row no longer exists. */
  readonly canStillAnswer: () => boolean;
  readonly decideRequest: ChatSessionState["decideRequest"];
  /**
   * Sends a permission decision only while the request is still open in the
   * live store, and resolves once the host accepts or refuses it.
   */
  readonly confirmDecision: (
    requestId: string,
    decision: RequestDecision,
  ) => Promise<RequestDecisionOutcome>;
  readonly provideRequestSecret: ChatSessionState["provideRequestSecret"];
  readonly interruptRequestNow: ChatSessionState["interruptRequestNow"];
  readonly worktreeBinding: ChatSessionState["worktreeBinding"];
  /**
   * When the answer reached the agent, as the message Traycer sent it with
   * shows it in the transcript this client holds; `null` until then.
   */
  readonly toldAt: number | null;
  readonly draft: RequestDraft | null;
}

/**
 * Keeps a request's draft honest: an answer that went out but is neither in
 * flight nor accepted (`busy`) while the request is still open was refused
 * and can be sent again, and a card that unmounts once its request is no
 * longer open drops the draft.
 */
function useRequestDraftUpkeep(input: {
  readonly store: { getState(): Pick<ChatSessionState, "pendingRequests"> };
  readonly requestId: string;
  readonly draft: RequestDraft | null;
  readonly busy: boolean;
  readonly live: ChatRequest | null;
}): void {
  const { store, requestId, draft, busy, live } = input;
  const refused =
    draft !== null && draft.sent !== null && !busy && live?.settlement === null;
  useEffect(() => {
    if (refused) {
      updateRequestDraft(requestId, (current) => ({ ...current, sent: null }));
    }
  }, [refused, requestId]);
  useEffect(
    () => () => {
      const open = store
        .getState()
        .pendingRequests.some(
          (request) => request.id === requestId && request.settlement === null,
        );
      if (!open) dropRequestDraft(requestId);
    },
    [store, requestId],
  );
}

/**
 * A request card's view of its chat: the live request when it is still on the
 * stream (narrowed to `kind`), who may act on it, and the actions.
 */
export function useRequestSession<K extends ChatRequest["kind"]>(
  requestId: string,
  kind: K,
): RequestSession<K> {
  const scope = useChatAttachmentScope();
  const handle = useExistingChatSessionHandle(
    scope?.epicId ?? "",
    scope?.chatId ?? "",
    scope?.hostId ?? null,
  );
  const store = handle === null ? noSessionSlice : handle.store;
  const live = useStore(
    store,
    (state) =>
      state.pendingRequests.find((request) => request.id === requestId) ?? null,
  );
  const settlement = useStore(
    store,
    (state) => state.settledRequests.get(requestId) ?? null,
  );
  const busy = useStore(
    store,
    (state) => existingRequestActionId(state, requestId) !== null,
  );
  const access = useStore(store, (state) => state.access);
  const running = useStore(store, (state) =>
    isChatRunInProgress(state.runStatus),
  );
  const interrupting = useStore(
    store,
    (state) => pendingRequestInterruptId(state, requestId) !== null,
  );
  const interruptRefused = useStore(store, (state) =>
    state.refusedInterruptRequestIds.includes(requestId),
  );
  const supported = useStore(store, (state) => state.requestsProtocolSupported);
  const requestAnswer = useStore(store, (state) => state.requestAnswer);
  const decideRequest = useStore(store, (state) => state.decideRequest);
  const provideRequestSecret = useStore(
    store,
    (state) => state.provideRequestSecret,
  );
  const interruptRequestNow = useStore(
    store,
    (state) => state.interruptRequestNow,
  );
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  const transcript = useTranscriptAround(scope, store);
  const toldAt = useStore(transcript, (state) => {
    const id = requestAnswerMessageId(requestId);
    const told = state.messages.find(
      (message) => message.role === "user" && message.messageId === id,
    );
    return told === undefined ? null : told.timestamp;
  });
  const draft = useRequestDraftStore((state) =>
    Object.hasOwn(state.drafts, requestId) ? state.drafts[requestId] : null,
  );
  useRequestDraftUpkeep({ store, requestId, draft, busy, live });
  const isOwner = access?.role === "owner";
  const ownerName = useCollaboratorDisplayName(
    isOwner || scope === null ? "" : scope.epicId,
    access?.ownerUserId ?? null,
  );
  const isKind = (
    request: ChatRequest,
  ): request is Extract<ChatRequest, { kind: K }> => request.kind === kind;
  return {
    live: live !== null && isKind(live) ? live : null,
    settlement,
    busy,
    interrupting,
    interruptRefused,
    isOwner,
    ownerName,
    running,
    supported,
    requestAnswer,
    canStillAnswer: () => {
      const state = store.getState();
      const current = state.pendingRequests.find(
        (item) => item.id === requestId,
      );
      return (
        live !== null &&
        current?.kind === "input" &&
        current.blockId === live.blockId &&
        current.settlement === null &&
        !state.settledRequests.has(requestId) &&
        state.requestsProtocolSupported &&
        existingRequestActionId(state, requestId) === null &&
        (state.access?.role === "owner" || current.responders === "members")
      );
    },
    decideRequest,
    confirmDecision: (targetRequestId, decision) =>
      confirmDecisionInStore(store, targetRequestId, decision),
    provideRequestSecret,
    interruptRequestNow,
    worktreeBinding,
    toldAt,
    draft,
  };
}
