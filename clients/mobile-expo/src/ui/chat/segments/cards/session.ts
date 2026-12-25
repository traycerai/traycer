import { useEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  existingRequestActionId,
  isChatRunInProgress,
  pendingRequestInterruptId,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import type { ChatSession } from "../../../../client";
import { onAccountLeft } from "../../../auth/account-scope";
import { useTranscript, useTranscriptState } from "../context";
import { requestIdOfAnswerMessage } from "../request-answer-id";

const never = () => () => undefined;

/** The chat's live session, or `null` while the chat is connecting. */
export function useSession(): ChatSession | null {
  // Reading the state re-renders the card when the connection comes or goes.
  useTranscriptState();
  return useTranscript().thread()?.session ?? null;
}

/** `select` must return a value that is stable while the state is unchanged. */
export function useChatState<T>(
  session: ChatSession | null,
  select: (state: ChatSessionState) => T,
  absent: T,
): T {
  return useSyncExternalStore(session?.store.subscribe ?? never, () =>
    session === null ? absent : select(session.store.getState()),
  );
}

type Messages = ChatSessionState["messages"];
const delivered = new WeakMap<Messages, ReadonlyMap<string, number>>();

/** When each answer reached the agent, read once per message list. */
function deliveries(messages: Messages): ReadonlyMap<string, number> {
  const known = delivered.get(messages);
  if (known !== undefined) return known;
  const times = new Map<string, number>();
  for (const message of messages) {
    if (message.role !== "user") continue;
    const requestId = requestIdOfAnswerMessage(message.messageId);
    if (requestId !== null) times.set(requestId, message.timestamp);
  }
  delivered.set(messages, times);
  return times;
}

/** What the person has chosen for one field, before it is sent. */
export interface FieldDraft {
  readonly optionIds: readonly string[];
  readonly text: string;
  /** What `text` was typed as, with its mentions; `null` before typing. */
  readonly content: JsonContent | null;
  readonly otherSelected: boolean;
}

interface RequestDraft {
  readonly fields: Readonly<Record<string, FieldDraft>>;
  readonly sent: boolean;
}

/**
 * Half-given answers by request id. They live outside the card because the
 * list unmounts a row that is scrolled far away.
 */
const useDrafts = create<{
  readonly drafts: Readonly<Record<string, RequestDraft>>;
}>()(() => ({ drafts: {} }));
onAccountLeft(() => useDrafts.setState({ drafts: {} }));

export function updateDraft(
  requestId: string,
  update: (current: RequestDraft) => RequestDraft,
): void {
  useDrafts.setState((state) => ({
    drafts: {
      ...state.drafts,
      [requestId]: update(
        Object.hasOwn(state.drafts, requestId)
          ? state.drafts[requestId]
          : { fields: {}, sent: false },
      ),
    },
  }));
}

function dropDraft(requestId: string): void {
  useDrafts.setState((state) =>
    Object.hasOwn(state.drafts, requestId)
      ? {
          drafts: Object.fromEntries(
            Object.entries(state.drafts).filter(([id]) => id !== requestId),
          ),
        }
      : state,
  );
}

/** What the chat's live session says about one request. */
export interface RequestSession<K extends ChatRequest["kind"]> {
  readonly session: ChatSession | null;
  readonly live: Extract<ChatRequest, { kind: K }> | null;
  /** The settlement the stream told this phone, kept once the request closes. */
  readonly settlement: ChatRequestSettlement | null;
  /** An answer or decision from here is in flight or accepted. */
  readonly busy: boolean;
  readonly interrupting: boolean;
  readonly interruptRefused: boolean;
  readonly isOwner: boolean;
  readonly running: boolean;
  readonly supported: boolean;
  /** When the answer reached the agent; `null` until then. */
  readonly toldAt: number | null;
  readonly draft: RequestDraft | null;
}

export function useRequest<K extends ChatRequest["kind"]>(
  requestId: string,
  kind: K,
): RequestSession<K> {
  const session = useSession();
  const found = useChatState(
    session,
    (state) =>
      state.pendingRequests.find((request) => request.id === requestId) ?? null,
    null,
  );
  const settlement = useChatState(
    session,
    (state) => state.settledRequests.get(requestId) ?? null,
    null,
  );
  const busy = useChatState(
    session,
    (state) => existingRequestActionId(state, requestId) !== null,
    false,
  );
  const interrupting = useChatState(
    session,
    (state) => pendingRequestInterruptId(state, requestId) !== null,
    false,
  );
  const interruptRefused = useChatState(
    session,
    (state) => state.refusedInterruptRequestIds.includes(requestId),
    false,
  );
  const isOwner = useChatState(
    session,
    (state) => state.access?.role === "owner",
    false,
  );
  const running = useChatState(
    session,
    (state) => isChatRunInProgress(state.runStatus),
    false,
  );
  const supported = useChatState(
    session,
    (state) => state.requestsProtocolSupported,
    false,
  );
  const toldAt = useChatState(
    session,
    (state) => deliveries(state.messages).get(requestId) ?? null,
    null,
  );
  const draft = useDrafts((state) =>
    Object.hasOwn(state.drafts, requestId) ? state.drafts[requestId] : null,
  );
  // An answer that went out, and is neither in flight nor accepted while the
  // request is still open, was refused: it can be sent again.
  const refused =
    draft !== null && draft.sent && !busy && found?.settlement === null;
  useEffect(() => {
    if (refused)
      updateDraft(requestId, (current) => ({ ...current, sent: false }));
  }, [refused, requestId]);
  useEffect(
    () => () => {
      if (session === null) return;
      const open = session.store
        .getState()
        .pendingRequests.some(
          (request) => request.id === requestId && request.settlement === null,
        );
      if (!open) dropDraft(requestId);
    },
    [session, requestId],
  );
  const isKind = (
    request: ChatRequest,
  ): request is Extract<ChatRequest, { kind: K }> => request.kind === kind;
  return {
    session,
    live: found !== null && isKind(found) ? found : null,
    settlement,
    busy,
    interrupting,
    interruptRefused,
    isOwner,
    running,
    supported,
    toldAt,
    draft,
  };
}
