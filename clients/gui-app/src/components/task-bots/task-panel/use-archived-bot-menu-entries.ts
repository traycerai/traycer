import { archiveMenuEntries } from "@/components/epic-canvas/sidebar/chat-row-actions";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { useOverlayAnchorHold } from "@/components/ui/overlay-anchor-hold";
import { useChatArchivePending } from "@/hooks/epic/use-chat-archive-pending";
import { useBotArchiveSupported } from "@/hooks/epic/use-chat-archive-support";
import { useChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { useEpicArchiveChat } from "@/hooks/epic/use-epic-chat-mutations";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useEpicConnectionStatus,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import type { TaskChatRow } from "./task-bots-model";

/**
 * An archived bot row's menu: Unarchive, for that bot alone, as a thread's own
 * Unarchive is. Its threads and workers stay archived. The entry is disabled
 * while it cannot be sent, so the row always has its menu, and the row stays
 * in its list until the answer is back.
 */
export function useArchivedBotMenuEntries(
  epicId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): ReadonlyArray<SidebarRowMenuEntry> {
  const hostId = bot.hostId ?? sessionHostId;
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const connected = useEpicConnectionStatus() !== "closed";
  const supported = useBotArchiveSupported(hostId);
  const route = useChatWriteRoute(true, bot.id, "epic.setChatArchived");
  const archiveChat = useEpicArchiveChat();
  const pending = useChatArchivePending(epicId, bot.id, hostId);
  useOverlayAnchorHold(pending);
  return archiveMenuEntries({
    nodeId: bot.id,
    canMutate: canEditTask && connected,
    writeRoutes: { archive: route },
    archiveEntry: {
      isArchived: true,
      disabled: !supported || pending,
      disabledTooltip: null,
    },
    onToggleArchive: () => {
      archiveChat.mutate({ epicId, chatId: bot.id, hostId, archived: false });
    },
  });
}
