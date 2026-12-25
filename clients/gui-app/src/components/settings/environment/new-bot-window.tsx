import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { createTaskBotWithDraft } from "@/lib/bots-in-tasks/start-thread";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import type { BotService } from "./bot-service";
import { useLeaveSettingsForTask } from "./use-leave-settings-for-task";

/**
 * Starts a new bot in the open task, with its first message begun for the
 * service. The bot exists once that message is sent. With no task open it
 * starts a new task.
 */
export function NewBotItem(props: {
  readonly service: BotService;
  readonly taskId: string | null;
}): ReactNode {
  const { service, taskId } = props;
  const leaveForTask = useLeaveSettingsForTask();
  return (
    <DropdownMenuItem
      onSelect={() => {
        if (taskId === null) {
          closeSystemOverlay();
          startNewTask({ replace: false });
          return;
        }
        leaveForTask(taskId, () => undefined);
        createTaskBotWithDraft(taskId, service.ask);
      }}
    >
      <Plus aria-hidden />
      {CONNECTOR_LIST_COPY.newBot}
    </DropdownMenuItem>
  );
}
