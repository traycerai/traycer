import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  readAssistantTaskId,
  useIsAssistantTask,
} from "@/hooks/epic/use-is-assistant-task";
import { plainChatAppearance } from "@/lib/task-bots/mascot-mark";

/**
 * What a bot of `taskId` is drawn from: its saved appearance, which for the
 * assistant task's bot is plain where nothing was saved.
 */
export function useBotAppearance<Saved extends ChatAppearance | null>(
  taskId: string | null,
  saved: Saved,
): Saved | ChatAppearance {
  return useIsAssistantTask(taskId) ? plainChatAppearance(saved) : saved;
}

/** {@link useBotAppearance} for a reader outside React. */
export function readBotAppearance<Saved extends ChatAppearance | null>(
  taskId: string,
  saved: Saved,
): Saved | ChatAppearance {
  return taskId === readAssistantTaskId() ? plainChatAppearance(saved) : saved;
}
