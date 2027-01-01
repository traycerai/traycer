import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import {
  attachChatLookupSender,
  chatGoneFact,
  chatLookupRevision,
  chatLookupVerdictSince,
  chatSettlementSeq,
  ensureChatsHeld,
  lookUpChatAgain,
  resumeChatLookups,
  subscribeChatLookups,
  type ChatGoneFact,
  type ChatLookupSession,
  type ChatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/** Sends the mounted session's chat reads by id while this is mounted. */
export function useChatLookupSender(): void {
  const handle = useMaybeOpenEpicHandle();
  const client = useEpicSessionHostClient();
  const viewerUserId = useCloudChatViewerId();
  const { canExecute, requestContextUserId } = useReactiveHostReadiness(client);
  const version = useHostMethodSchemaVersion(
    handle?.hostId ?? null,
    "epic.listChatRecords",
  );
  useEffect(() => {
    if (handle === null || client === null) return;
    return attachChatLookupSender(handle, { client, viewerUserId });
  }, [handle, client, viewerUserId]);
  // What waited for the computer to be reachable, or to read by id, leaves now.
  useEffect(() => {
    if (handle !== null) resumeChatLookups(handle);
  }, [handle, canExecute, requestContextUserId, version]);
}

/** Holds the named chats of the mounted task while their reader is mounted. */
export function useHoldChats(chatIds: ReadonlySet<string>): void {
  const handle = useMaybeOpenEpicHandle();
  useEffect(() => {
    if (handle === null || chatIds.size === 0) return;
    return ensureChatsHeld(handle, [...chatIds], handle.hostId);
  }, [handle, chatIds]);
}

/** Holds one chat of the mounted session while this is mounted; `null` for none. */
export function useHoldChat(chatId: string | null): void {
  const handle = useMaybeOpenEpicHandle();
  useEffect(() => {
    if (handle === null || chatId === null) return;
    return ensureChatsHeld(handle, [chatId], handle.hostId);
  }, [handle, chatId]);
}

function useChatLookups<T extends string | null>(
  session: ChatLookupSession | null,
  read: () => T,
): T {
  const subscribe = useCallback(
    (listener: () => void) =>
      session === null
        ? NO_SUBSCRIPTION()
        : subscribeChatLookups(session, listener),
    [session],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** {@link chatGoneFact} in the mounted session. */
export function useChatGoneFact(chatId: string): ChatGoneFact | null {
  const handle = useMaybeOpenEpicHandle();
  return useChatLookups(handle, () =>
    handle === null ? null : chatGoneFact(handle, chatId),
  );
}

/** {@link chatLookupRevision}: a dependency for an effect that reads verdicts. */
export function useChatLookupRevision(session: ChatLookupSession): string {
  return useChatLookups(session, () => chatLookupRevision(session));
}

/** A chat an address, a link or a notification asks for. */
export interface RequestedChat {
  /** One request: another key asks anew, whatever an earlier read said. */
  readonly key: string;
  /** The id to read, or `null` while nothing needs reading. */
  readonly chatId: string | null;
  /** The computer the request names the chat on. */
  readonly hostId: string;
  /** Whether the request may name no chat, and is given up when none answers. */
  readonly optional: boolean;
}

const NO_REQUEST: RequestedChat = {
  key: "",
  chatId: null,
  hostId: "",
  optional: false,
};

/**
 * Reads the requested chat by id, and answers whether an optional request
 * still waits for it: nothing has answered yet, or its row has arrived and is
 * on its way into the task's records. It waits at most
 * {@link CHAT_ANSWER_WAIT_MS}, since most such requests name no chat and a
 * computer that has yet to take in the task's list can take 10 seconds to
 * answer. One that stopped waiting does not wait again, but its read goes on.
 */
export function useRequestedChat(
  session: ChatLookupSession,
  request: RequestedChat | null,
): boolean {
  const { key, chatId, hostId, optional } = request ?? NO_REQUEST;
  const [wait, setWait] = useState(() => beginWait(key));
  const { since } = wait;
  const verdict = useChatLookups(session, (): ChatLookupVerdict =>
    chatId === null
      ? "unknown"
      : chatLookupVerdictSince(session, chatId, hostId, since),
  );
  const pending = verdict === "unknown" || verdict === "held";
  if (wait.key !== key) setWait(beginWait(key));
  else if (optional && !pending && !wait.over) setWait({ ...wait, over: true });

  const waiting = optional && chatId !== null && pending && !wait.over;
  const { visit } = wait;
  const askedVisit = useRef<symbol | null>(null);
  useEffect(() => {
    if (chatId === null) return;
    if (askedVisit.current !== visit) {
      askedVisit.current = visit;
      lookUpChatAgain(session, chatId);
    }
    return ensureChatsHeld(session, [chatId], hostId);
  }, [session, visit, chatId, hostId]);

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(
      () => setWait((now) => (now.key === key ? { ...now, over: true } : now)),
      CHAT_ANSWER_WAIT_MS,
    );
    return () => clearTimeout(timer);
  }, [waiting, key]);
  return waiting;
}

interface RequestedChatWait {
  readonly key: string;
  /** One for each time a request begins, also when an earlier one comes back. */
  readonly visit: symbol;
  /** The settlements made before the request, which do not answer it. */
  readonly since: number;
  readonly over: boolean;
}

function beginWait(key: string): RequestedChatWait {
  return { key, visit: Symbol(), since: chatSettlementSeq(), over: false };
}
