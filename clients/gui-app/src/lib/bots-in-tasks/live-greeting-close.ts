import { isBotGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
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

/** How long a closed bot's loading session is watched for its greeting. */
const CLOSED_GREETING_WATCH_MS = 10_000;

/**
 * Stops bot `chatId`'s greeting turn, and only it: the stop names the
 * greeting's own turn, which the host refuses for any other turn
 * (`TURN_MISMATCH`), so a later job or the person's message is never cut.
 * A session still loading is watched until its snapshot says; one that goes
 * away first leaves the greeting to its 45 s cap.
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
  // Decides once the snapshot is in. The watch ends before the stop is sent:
  // the stop changes the session, which would otherwise decide again.
  const decide = (): void => {
    if (done) return;
    const state = session.store.getState();
    if (!state.snapshotLoaded) return;
    stopWatching();
    if (greetingTurnToStop(state)) state.stopTurn();
  };
  unsubscribe = session.store.subscribe(decide);
  timer = window.setTimeout(stopWatching, CLOSED_GREETING_WATCH_MS);
  decide();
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
