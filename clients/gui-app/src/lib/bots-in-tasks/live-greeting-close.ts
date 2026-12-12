import { isBotGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";
import { storedGreetingAwaitsPerson } from "./bot-greeting-row";

/**
 * The person closed tiles of task `taskId` (`before` → `after`): a bot whose
 * greeting is still running and that they never wrote in is stopped with it,
 * so an untouched greeting does not run on, and cost, unseen. Only that
 * greeting: a bot they wrote in, or whose greeting ended, is left alone.
 */
export function stopGreetingsOfClosedBots(
  taskId: string | null,
  before: EpicCanvasState | undefined,
  after: EpicCanvasState | undefined,
): void {
  if (taskId === null || before === undefined) return;
  for (const [instanceId, tile] of Object.entries(before.tilesByInstanceId)) {
    if (tile === undefined || tile.type !== "chat") continue;
    if (after !== undefined && instanceId in after.tilesByInstanceId) continue;
    // Another tab of the same bot keeps it open.
    if (
      after !== undefined &&
      Object.values(after.tilesByInstanceId).some(
        (other) => other?.type === "chat" && other.id === tile.id,
      )
    ) {
      continue;
    }
    stopGreetingOf(taskId, tile.id, tile.hostId);
  }
}

/**
 * How long a closed bot is watched for its greeting's turn: the greeting's
 * own deadline, after which its computer has ended it anyway.
 */
const CLOSED_GREETING_WATCH_MS = 45_000;

/**
 * Stops bot `chatId`'s greeting turn, and only it, once it is known: the
 * stop names the greeting's own turn, which the host refuses for any other
 * turn (it also takes the id the turn was launched under), so a later job or
 * the person's message is never cut. The bot is watched while its snapshot
 * loads and while its greeting has not started a turn yet; the watch ends at
 * the stop, when the greeting no longer waits on the person, when the bot is
 * opened again, or after {@link CLOSED_GREETING_WATCH_MS}.
 */
function stopGreetingOf(taskId: string, chatId: string, hostId: string): void {
  const session = getChatSessionRegistry().peek(taskId, chatId, hostId);
  if (session === null) return;
  let unsubscribe: () => void = () => undefined;
  let timer: number | null = null;
  let done = false;
  const stopWatching = (): void => {
    done = true;
    unsubscribe();
    if (timer !== null) window.clearTimeout(timer);
  };
  // The watch ends before the stop is sent: the stop changes the session,
  // which would otherwise decide again.
  const decide = (): void => {
    if (done) return;
    if (botIsOpen(taskId, chatId)) {
      stopWatching();
      return;
    }
    const state = session.store.getState();
    if (!state.snapshotLoaded) return;
    if (!greetingAwaitsPerson(state)) {
      stopWatching();
      return;
    }
    if (state.activeTurn === null) return;
    stopWatching();
    if (greetingTurnToStop(state)) state.stopTurn();
  };
  unsubscribe = session.store.subscribe(decide);
  timer = window.setTimeout(stopWatching, CLOSED_GREETING_WATCH_MS);
  decide();
}

/** Whether a tab of chat `chatId` is open in task `taskId`'s canvas now. */
function botIsOpen(taskId: string, chatId: string): boolean {
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.resolveTabIdForEpic(taskId);
  if (tabId === null) return false;
  const tiles = canvas.canvasByTabId[tabId]?.tilesByInstanceId ?? {};
  return Object.values(tiles).some(
    (tile) => tile?.type === "chat" && tile.id === chatId,
  );
}

/** The greeting is the chat's opening and the person has nothing of theirs in it. */
function greetingAwaitsPerson(state: ChatSessionState): boolean {
  return (
    state.pendingUserMessages.length === 0 &&
    state.queue.items.length === 0 &&
    storedGreetingAwaitsPerson(state.messages)
  );
}

/**
 * Whether the running turn is the greeting's own and the person has nothing
 * of theirs in the chat, on its way to it or queued.
 */
function greetingTurnToStop(state: ChatSessionState): boolean {
  const turn = state.activeTurn;
  return (
    turn !== null &&
    turn.userMessageId !== null &&
    isBotGreetingMessageId(turn.userMessageId) &&
    state.pendingUserMessages.length === 0 &&
    state.queue.items.length === 0 &&
    storedGreetingAwaitsPerson(state.messages)
  );
}
