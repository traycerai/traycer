import { weakMapMemoize } from "reselect";
import { useShallow } from "zustand/react/shallow";
import { useSyncExternalStore } from "react";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { reconcileStoreSubscriptions } from "@/lib/registries/reconcile-store-subscriptions";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  needsYouItemChatId,
  needsYouItemEpicId,
  needsYouReasonOfRequest,
  useFiledNeedsYouItems,
  type NeedsYouItem,
  type NeedsYouReason,
} from "@/stores/notifications/needs-you-items";

/** A prompt waiting on the person in a task; `chatId` is `null` for a request that names no chat. */
export interface NeedsYouPrompt {
  readonly epicId: string;
  readonly chatId: string | null;
  readonly reason: NeedsYouReason;
}

/** What a chat's live session says waits on the person: a reason, or `null` for nothing. */
interface LiveSessionAnswer {
  readonly epicId: string;
  readonly chatId: string;
  readonly reason: NeedsYouReason | null;
}

const CHAT_REGISTRY = getChatSessionRegistry();
const NO_ANSWERS: ReadonlyMap<string, LiveSessionAnswer> = new Map();

let cachedAnswers: {
  readonly key: string;
  readonly answers: ReadonlyMap<string, LiveSessionAnswer>;
} = { key: "", answers: NO_ANSWERS };

function answerKey(epicId: string, chatId: string): string {
  return `${epicId}\u0000${chatId}`;
}

/**
 * Whether a session speaks for its chat: its snapshot has landed and its
 * stream is open. One loading or reconnecting may hold prompts the host has
 * since answered, or lack ones it has since raised.
 */
function isLiveSession(state: ChatSessionState): boolean {
  return state.snapshotLoaded && state.connectionStatus === "open";
}

function pendingReasonOf(state: ChatSessionState): NeedsYouReason | null {
  if (
    state.pendingApprovals.length > 0 ||
    state.pendingFileEditApprovals.length > 0
  ) {
    return "approval";
  }
  if (state.pendingInterviews.length > 0) return "reply";
  const open = state.pendingRequests.find(
    (request) => request.settlement === null,
  );
  return open === undefined ? null : needsYouReasonOfRequest(open.kind);
}

function answerInputsChanged(
  state: ChatSessionState,
  previous: ChatSessionState,
): boolean {
  return (
    state.snapshotLoaded !== previous.snapshotLoaded ||
    state.connectionStatus !== previous.connectionStatus ||
    state.pendingApprovals !== previous.pendingApprovals ||
    state.pendingFileEditApprovals !== previous.pendingFileEditApprovals ||
    state.pendingInterviews !== previous.pendingInterviews ||
    state.pendingRequests !== previous.pendingRequests
  );
}

/**
 * Each chat with a live session in this window, and what waits on the person
 * there. A chat served by two hosts waits while either session says so.
 */
function liveAnswersSnapshot(): ReadonlyMap<string, LiveSessionAnswer> {
  const answers = new Map<string, LiveSessionAnswer>();
  for (const handle of CHAT_REGISTRY.listHandles()) {
    const state = handle.store.getState();
    if (!isLiveSession(state)) continue;
    const id = answerKey(handle.epicId, handle.chatId);
    answers.set(id, {
      epicId: handle.epicId,
      chatId: handle.chatId,
      reason: pendingReasonOf(state) ?? answers.get(id)?.reason ?? null,
    });
  }
  const key = [...answers]
    .map(([id, answer]) => `${id}\u0000${answer.reason ?? ""}`)
    .sort()
    .join("\u0001");
  if (key === cachedAnswers.key) return cachedAnswers.answers;
  for (const [id, answer] of answers) {
    const previous = cachedAnswers.answers.get(id);
    if (previous?.reason === answer.reason) answers.set(id, previous);
  }
  cachedAnswers = { key, answers };
  return answers;
}

function subscribeLiveAnswers(onChange: () => void): () => void {
  const subscriptions = new Map<ChatSessionStoreHandle, () => void>();
  const reconcile = (): void => {
    reconcileStoreSubscriptions(
      CHAT_REGISTRY.listHandles(),
      subscriptions,
      (handle) =>
        handle.store.subscribe((state, previous) => {
          if (answerInputsChanged(state, previous)) onChange();
        }),
    );
  };
  const unsubscribeRegistry = CHAT_REGISTRY.subscribe(() => {
    reconcile();
    onChange();
  });
  reconcile();
  return () => {
    unsubscribeRegistry();
    for (const unsubscribe of subscriptions.values()) unsubscribe();
    subscriptions.clear();
  };
}

function needsYouPromptsOf(
  items: ReadonlyArray<NeedsYouItem>,
  answers: ReadonlyMap<string, LiveSessionAnswer>,
): ReadonlyArray<NeedsYouPrompt> {
  const prompts: NeedsYouPrompt[] = [];
  for (const item of items) {
    const epicId = needsYouItemEpicId(item);
    if (epicId === null) continue;
    const chatId = needsYouItemChatId(item);
    const answered =
      chatId !== null &&
      item.reason !== "secret" &&
      answers.has(answerKey(epicId, chatId));
    if (!answered) prompts.push({ epicId, chatId, reason: item.reason });
  }
  for (const answer of answers.values()) {
    if (answer.reason === null) continue;
    prompts.push({
      epicId: answer.epicId,
      chatId: answer.chatId,
      reason: answer.reason,
    });
  }
  return prompts;
}

const promptsOf = weakMapMemoize(needsYouPromptsOf);

/**
 * Every prompt waiting on the person in a task: the notifications' unresolved
 * prompts, except that a chat with a live session in this window answers for
 * itself. Its session's pending prompts stand in for its rows, so a prompt
 * shows while the notification stream is down, and one answered in another
 * window clears without waiting for it. A secret request rides no session
 * and always comes from its row. Pass the task id when only that task is shown.
 */
export function useNeedsYouPrompts(
  epicId: string | null,
): readonly NeedsYouPrompt[] {
  const items = useFiledNeedsYouItems(epicId);
  const select = useShallow(
    (answers: ReadonlyMap<string, LiveSessionAnswer>) =>
      epicId === null
        ? answers
        : new Map(
            [...answers].filter(([, answer]) => answer.epicId === epicId),
          ),
  );
  const answers = useSyncExternalStore(
    subscribeLiveAnswers,
    () => select(liveAnswersSnapshot()),
    () => NO_ANSWERS,
  );
  return promptsOf(items, answers);
}
