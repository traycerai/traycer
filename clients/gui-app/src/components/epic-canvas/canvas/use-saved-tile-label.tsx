import { WorkspaceFileIcon } from "@/components/epic-canvas/workspace-file/workspace-file-icons";
import type { ReactNode } from "react";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useChatTitleOwner } from "@/lib/chats/chat-open-expectations";
import { StaticEpicNodeIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import { TRACY_ENTRY_LABEL } from "@/components/layout/tabs/use-tracy-entry";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import { isUntitledChatName } from "@/lib/epic-selectors";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isEpicNodeTileRef } from "@/stores/epics/canvas/tile-schema";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const isChatListSettled = (s: OpenEpicState): boolean =>
  s.chatRecordListAuthoritative ||
  s.chatRecordListFailed ||
  s.snapshotFetchError !== null ||
  s.accessLost ||
  s.epicDeleted !== null ||
  s.hostTransportStatus === "closed";

/** Holds back an untitled fallback until the chat's record or list settles. */
export function useChatFirstPaintTitle(
  epicId: string,
  tile: EpicCanvasTileRef,
  title: string,
  mode: "saved" | "live" | "withheld",
): { readonly title: string; readonly pending: boolean } {
  const chat = tile.type === "chat" && mode !== "withheld" ? tile : null;
  const eligible =
    chat !== null && title === tile.name && isUntitledChatName(tile.name);
  const handle = useMaybeOpenEpicHandle();
  const assistant = useIsAssistantTask(eligible ? epicId : null);
  const resolved = useMaybeEpicStoreWhen<string | null>(
    (s) => {
      const row = Object.hasOwn(s.chats.byId, tile.id)
        ? s.chats.byId[tile.id]
        : null;
      if (row && (row.hostId === null || row.hostId === chat?.hostId)) {
        if (row.title.length > 0) return mode === "saved" ? row.title : title;
        return displayTitle("", chatTitleKindIn(s, tile.id));
      }
      return handle?.userId === null || isChatListSettled(s) ? title : null;
    },
    mode === "saved" ? null : title,
    eligible,
  );
  if (!eligible || resolved !== null)
    return { title: resolved ?? title, pending: false };
  return assistant && chat.chatMark?.kind === "bot"
    ? { title: TRACY_ENTRY_LABEL, pending: false }
    : { title, pending: true };
}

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
    ...useChatFirstPaintTitle(
      epicId,
      tab,
      hidden ? "Chat" : tab.name,
      hidden ? "withheld" : "saved",
    ),
  };
}
