import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";

/** Opens a chat of the task, and closes the dialog that covers it. */
export function useOpenDashboardChat(): (chatId: string) => void {
  const { epicId, viewTabId, onLeave } = useDashboardTabScope();
  const reveal = useRevealChatInTab({ epicId, viewTabId });
  return (chatId) => {
    onLeave?.();
    reveal(chatId);
  };
}
