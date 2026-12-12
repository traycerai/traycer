import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { appLogger } from "@/lib/logger";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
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

function stopGreetingOf(taskId: string, chatId: string, hostId: string): void {
  const session = getChatSessionRegistry().peek(taskId, chatId, hostId);
  if (session === null) return;
  const state = session.store.getState();
  if (!state.snapshotLoaded) return;
  if (
    chatActivityIndicator(state) !== "turn" ||
    !storedGreetingAwaitsPerson(state.messages)
  ) {
    return;
  }
  const client = resolveNamedHostClient(getHostBindingSnapshot(), hostId);
  if (client === null) return;
  client
    .request("agent.stop", { epicId: taskId, agentId: chatId, cascade: false })
    .catch((error: unknown) => {
      appLogger.error("Couldn't stop a closed bot's greeting", {}, error);
    });
}
