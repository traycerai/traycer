import { formatHex } from "culori";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  readAssistantTaskId,
  useIsAssistantTask,
} from "@/hooks/epic/use-is-assistant-task";
import { readCssVar } from "@/lib/css-color";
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

/** The theme's text colour now, for a mascot drawn in ink off the page. */
export function readThemeInk(): string {
  return formatHex(readCssVar(document, "--foreground")) ?? "#000000";
}
