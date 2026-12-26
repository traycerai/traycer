import { WorkspaceFileIcon } from "@/components/epic-canvas/workspace-file/workspace-file-icons";
import type { ReactNode } from "react";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useChatTitleOwner } from "@/lib/chats/chat-open-expectations";
import { StaticEpicNodeIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import { isEpicNodeTileRef } from "@/stores/epics/canvas/tile-schema";
export function useSavedTileLabel(epicId: string, tab: EpicCanvasTileRef) {
  const chat = tab.type === "chat" ? tab : null;
  const owner = useChatTitleOwner(
    chat ? { epicId, chatId: chat.id, hostId: chat.hostId } : null,
    tab.instanceId,
    chat?.ownerUserId,
  );
  const hidden = owner.withheld;
  const saved = hidden ? undefined : chat?.chatMark;
  const mark = saved?.kind === "bot" ? { ...saved, chatId: tab.id } : saved;
  let icon: ReactNode = null;
  if (tab.type === "workspace-file") {
    icon = <WorkspaceFileIcon fileName={tab.name} className="size-3.5" />;
  } else if (isEpicNodeTileRef(tab)) {
    const fallback = (
      <StaticEpicNodeIcon type={tab.type} className="size-3.5 shrink-0" />
    );
    icon = (
      <ResolvedTaskChatMarkIcon
        mark={mark ?? null}
        taskId={epicId}
        className="size-3.5"
        fallback={fallback}
      />
    );
  }
  return {
    icon,
    mark: mark ?? null,
    bot: mark?.kind === "bot",
    title: hidden ? "Chat" : tab.name,
  };
}
