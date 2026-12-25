import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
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
export function NewBotItem(props: {
  readonly service: BotService;
  /** The task it joins, or null for a new one. */
  readonly taskId: string | null;
  /** The computers it may start on, best first. Never none. */
  readonly hostIds: readonly string[];
}): ReactNode {
  const { service, taskId, hostIds } = props;
  const navigate = useNavigate();
  const leaveForTask = useLeaveSettingsForTask();
  return (
    <DropdownMenuItem
      onSelect={() => {
        if (taskId === null) {
          closeSystemOverlay();
          openIntroDraftWithText(navigate, service.ask, hostIds);
          return;
        }
        leaveForTask(taskId, () => undefined);
        createTaskBotWithDraft(taskId, service.ask, hostIds);
      }}
    >
      <Plus aria-hidden />
      {CONNECTOR_LIST_COPY.newBot}
    </DropdownMenuItem>
  );
}
