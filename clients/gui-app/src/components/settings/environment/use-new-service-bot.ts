import { useNavigate } from "@tanstack/react-router";
import { openIntroDraftWithText } from "@/components/task-bots/intro-drafts";
import { createTaskBotWithDraft } from "@/lib/bots-in-tasks/start-thread";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import type { BotService } from "./bot-service";
import { useLeaveSettingsForTask } from "./use-leave-settings-for-task";

/**
 * Starts a new bot in the open task, or in a new task where none is open or
 * the open one takes no second bot, with its first message begun for the
 * service. The bot exists once that message is sent.
 */
export function useNewServiceBot(
  service: BotService,
  taskId: string | null,
  hostIds: readonly string[],
): () => void {
  const navigate = useNavigate();
  const leaveForTask = useLeaveSettingsForTask();
  return () => {
    if (taskId === null) {
      closeSystemOverlay();
      openIntroDraftWithText(navigate, service.ask, hostIds);
      return;
    }
    leaveForTask(taskId, () => undefined);
    createTaskBotWithDraft(taskId, service.ask, hostIds);
  };
}
