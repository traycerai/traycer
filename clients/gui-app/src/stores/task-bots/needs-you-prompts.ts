import { weakMapMemoize } from "reselect";
import { shallow } from "zustand/shallow";
import { useSyncExternalStore } from "react";
import { approvalAwaitingJudge } from "@/components/epic-canvas/renderers/chat-approval-visibility";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { reconcileStoreSubscriptions } from "@/lib/registries/reconcile-store-subscriptions";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  FILED_ONLY_REASONS,
  needsYouItemChatId,
  needsYouItemEpicId,
  needsYouItemWorkerBot,
  needsYouReasonOfRequest,
  useFiledNeedsYouItems,
  type NeedsYouItem,
  type NeedsYouReason,
} from "@/stores/notifications/needs-you-items";
import {
  useBotServiceNeedsStore,
  type BotServiceNeed,
} from "@/stores/task-bots/bot-service-needs-store";

/** A prompt waiting on the person in a task; `chatId` is `null` for a request that names no chat. */
export interface NeedsYouPrompt {
  readonly epicId: string;
  readonly chatId: string | null;
  readonly reason: NeedsYouReason;
  /**
   * The bot a worker's request says it was started under, which places the
   * request while its task is not open here. `null` for a bot's or thread's
   * own request, and where the request does not say.
   */
  readonly workerBotId: string | null;
}

/** What a chat's live session says waits on the person: a reason, or `null` for nothing. */
interface LiveSessionAnswer {
  readonly epicId: string;
  readonly chatId: string;
  readonly reason: NeedsYouReason | null;
}

const CHAT_REGISTRY = getChatSessionRegistry();
const NO_ANSWERS: ReadonlyMap<string, LiveSessionAnswer> = new Map();

interface AnswerSnapshot {
  readonly key: string;
  readonly answers: ReadonlyMap<string, LiveSessionAnswer>;
  readonly byEpic: ReadonlyMap<string, ReadonlyMap<string, LiveSessionAnswer>>;
}

let cachedAnswers: AnswerSnapshot = {
  key: "",
  answers: NO_ANSWERS,
  byEpic: new Map(),
};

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
    state.pendingApprovals.some(
      (approval) => !approvalAwaitingJudge(approval),
    ) ||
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
function readLiveAnswers(): AnswerSnapshot {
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
  if (key === cachedAnswers.key) return cachedAnswers;
  const byEpic = new Map<string, Map<string, LiveSessionAnswer>>();
  for (const [id, answer] of answers) {
    const previous = cachedAnswers.answers.get(id);
    const current = previous?.reason === answer.reason ? previous : answer;
    answers.set(id, current);
    const group =
      byEpic.get(answer.epicId) ?? new Map<string, LiveSessionAnswer>();
    group.set(id, current);
    byEpic.set(answer.epicId, group);
  }
  const shared = new Map<string, ReadonlyMap<string, LiveSessionAnswer>>();
  for (const [epicId, group] of byEpic) {
    const previous = cachedAnswers.byEpic.get(epicId);
    shared.set(
      epicId,
      previous !== undefined && shallow(previous, group) ? previous : group,
    );
  }
  cachedAnswers = { key, answers, byEpic: shared };
  return cachedAnswers;
}

function watchLiveAnswers(onChange: () => void): () => void {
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

// One set of session subscriptions invalidates the snapshot synchronously.
// Outside the subscriber lifetime there is no listener to keep it current.
const listeners = new Set<() => void>();
let stopWatching: (() => void) | null = null;
let currentAnswers: AnswerSnapshot | null = null;

function subscribeLiveAnswers(notify: () => void): () => void {
  listeners.add(notify);
  if (stopWatching === null) {
    stopWatching = watchLiveAnswers(() => {
      currentAnswers = null;
      for (const listener of listeners) listener();
    });
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size !== 0) return;
    stopWatching?.();
    stopWatching = null;
    currentAnswers = null;
  };
}

function liveAnswersFor(
  epicId: string | null,
): ReadonlyMap<string, LiveSessionAnswer> {
  const snapshot = currentAnswers ?? readLiveAnswers();
  if (stopWatching !== null) currentAnswers = snapshot;
  return epicId === null
    ? snapshot.answers
    : (snapshot.byEpic.get(epicId) ?? NO_ANSWERS);
}

const reasonsByChat = weakMapMemoize(
  (
    answers: ReadonlyMap<string, LiveSessionAnswer>,
  ): ReadonlyMap<string, NeedsYouReason | null> =>
    new Map([...answers.values()].map((a) => [a.chatId, a.reason])),
);

const NO_LIVE_REASONS: ReadonlyMap<string, NeedsYouReason | null> = new Map();

/**
 * What waits on the person in each chat of task `epicId` that has a live
 * session in this window, by chat id: the session's own reason, or `null`
 * for nothing. A chat absent from it has no say. Empty while `enabled` is off.
 */
export function useLiveChatReasons(
  epicId: string | null,
  enabled: boolean,
): ReadonlyMap<string, NeedsYouReason | null> {
  const answers = useSyncExternalStore(
    subscribeLiveAnswers,
    () => (enabled && epicId !== null ? liveAnswersFor(epicId) : NO_ANSWERS),
    () => NO_ANSWERS,
  );
  return answers.size === 0 ? NO_LIVE_REASONS : reasonsByChat(answers);
}

/**
 * Whether a filed request's chat has a live session in this window, which
 * answers for that chat itself: the one rule for whether a filed request
 * still waits. The reasons no session rides ({@link FILED_ONLY_REASONS})
 * keep their row.
 */
function answeredLive(
  item: NeedsYouItem,
  answers: ReadonlyMap<string, LiveSessionAnswer>,
): boolean {
  const epicId = needsYouItemEpicId(item);
  const chatId = needsYouItemChatId(item);
  return (
    epicId !== null &&
    chatId !== null &&
    !FILED_ONLY_REASONS.has(item.reason) &&
    answers.has(answerKey(epicId, chatId))
  );
}

const keepWaiting = weakMapMemoize(
  (
    items: ReadonlyArray<NeedsYouItem>,
    answers: ReadonlyMap<string, LiveSessionAnswer>,
  ): ReadonlyArray<NeedsYouItem> =>
    answers.size === 0
      ? items
      : items.filter((item) => !answeredLive(item, answers)),
);

/**
 * `items` less the ones a live session in this window answers for, by the
 * rule the pills count with (`useNeedsYouPrompts`), so a row's nested
 * requests and its pill agree. `items` itself while `enabled` is off.
 */
export function useNeedsYouItemsStillWaiting(
  items: ReadonlyArray<NeedsYouItem>,
  enabled: boolean,
): ReadonlyArray<NeedsYouItem> {
  const answers = useSyncExternalStore(
    subscribeLiveAnswers,
    () => (enabled ? liveAnswersFor(null) : NO_ANSWERS),
    () => NO_ANSWERS,
  );
  return keepWaiting(items, answers);
}

const keepUnsettled = weakMapMemoize(
  (
    items: ReadonlyArray<NeedsYouItem>,
    answers: ReadonlyMap<string, LiveSessionAnswer>,
  ): ReadonlyArray<NeedsYouItem> =>
    answers.size === 0
      ? items
      : items.filter((item) => !settledLive(item, answers)),
);

/** Whether the request's chat has a live session here that says nothing waits. */
function settledLive(
  item: NeedsYouItem,
  answers: ReadonlyMap<string, LiveSessionAnswer>,
): boolean {
  const epicId = needsYouItemEpicId(item);
  const chatId = needsYouItemChatId(item);
  if (
    epicId === null ||
    chatId === null ||
    FILED_ONLY_REASONS.has(item.reason)
  ) {
    return false;
  }
  const answer = answers.get(answerKey(epicId, chatId));
  return answer !== undefined && answer.reason === null;
}

/**
 * `items` less the ones whose chat's live session in this window says nothing
 * waits. A request whose session still holds a prompt keeps its row: the row
 * is what a list of requests draws for it, where
 * {@link useNeedsYouItemsStillWaiting} hands the chat to its session's own
 * prompts.
 */
export function useNeedsYouItemsUnsettled(
  items: ReadonlyArray<NeedsYouItem>,
): ReadonlyArray<NeedsYouItem> {
  const answers = useSyncExternalStore(
    subscribeLiveAnswers,
    () => liveAnswersFor(null),
    () => NO_ANSWERS,
  );
  return keepUnsettled(items, answers);
}

function needsYouPromptsOf(
  items: ReadonlyArray<NeedsYouItem>,
  answers: ReadonlyMap<string, LiveSessionAnswer>,
): ReadonlyArray<NeedsYouPrompt> {
  const prompts: NeedsYouPrompt[] = [];
  for (const item of items) {
    const epicId = needsYouItemEpicId(item);
    if (epicId === null || answeredLive(item, answers)) continue;
    prompts.push({
      epicId,
      chatId: needsYouItemChatId(item),
      reason: item.reason,
      workerBotId: needsYouItemWorkerBot(item)?.chatId ?? null,
    });
  }
  for (const answer of answers.values()) {
    if (answer.reason === null) continue;
    prompts.push({
      epicId: answer.epicId,
      chatId: answer.chatId,
      reason: answer.reason,
      workerBotId: null,
    });
  }
  return prompts;
}

const promptsOf = weakMapMemoize(needsYouPromptsOf);

const NO_NEEDS: ReadonlyArray<BotServiceNeed> = [];

const allNeeds = weakMapMemoize(
  (
    byTask: ReadonlyMap<string, ReadonlyArray<BotServiceNeed>>,
  ): ReadonlyArray<BotServiceNeed> =>
    byTask.size === 0 ? NO_NEEDS : [...byTask.values()].flat(),
);

const withNeeds = weakMapMemoize(
  (
    prompts: ReadonlyArray<NeedsYouPrompt>,
    needs: ReadonlyArray<BotServiceNeed>,
  ): ReadonlyArray<NeedsYouPrompt> => [
    ...prompts,
    ...needs.map((need) => ({ ...need, workerBotId: null })),
  ],
);

/**
 * Every prompt waiting on the person in a task: the notifications' unresolved
 * prompts, except that a chat with a live session in this window answers for
 * itself. Its session's pending prompts stand in for its rows, so a prompt
 * shows while the notification stream is down, and one answered in another
 * window clears without waiting for it. What no session rides always comes
 * from its row, and a bot that a chat service keeps out comes from the server.
 * Pass the task id when only that task is shown.
 */
export function useNeedsYouPrompts(
  epicId: string | null,
): readonly NeedsYouPrompt[] {
  const items = useFiledNeedsYouItems(epicId === null ? "all" : { epicId });
  const answers = useSyncExternalStore(
    subscribeLiveAnswers,
    () => liveAnswersFor(epicId),
    () => NO_ANSWERS,
  );
  const needs = useBotServiceNeedsStore(({ byTask }) =>
    epicId === null ? allNeeds(byTask) : (byTask.get(epicId) ?? NO_NEEDS),
  );
  const prompts = promptsOf(items, answers);
  return needs.length === 0 ? prompts : withNeeds(prompts, needs);
}
