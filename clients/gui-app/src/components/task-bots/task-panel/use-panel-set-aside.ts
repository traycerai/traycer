import { useCallback, useMemo } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { TaskChatRow } from "./task-bots-model";

/** The lane's set-aside membership, indexed once for a panel's row model. */
export function usePanelSetAside(): (chat: TaskChatRow) => boolean {
  const laneHostId = useEpicSessionHostId();
  const chats = useEpicStore((state) => state.chats.byId);
  const result = useEpicStore((state) => state.chatMigration.result);
  const ownersByChat = useMemo(() => {
    const index = new Map<string, Set<string>>();
    for (const entry of result?.setAsideChatIds ?? []) {
      const owners = index.get(entry.chatId);
      if (owners === undefined)
        index.set(entry.chatId, new Set([entry.ownerUserId]));
      else owners.add(entry.ownerUserId);
    }
    return index;
  }, [result]);
  return useCallback(
    (chat: TaskChatRow) => {
      if (chat.hostId === null || chat.hostId !== laneHostId) return false;
      const owners = ownersByChat.get(chat.id);
      if (owners === undefined) return false;
      const row = Object.hasOwn(chats, chat.id) ? chats[chat.id] : null;
      const owner =
        row !== null && (row.hostId === chat.hostId || row.hostId === null)
          ? row.userId
          : null;
      return owner === null || owners.has(owner);
    },
    [chats, laneHostId, ownersByChat],
  );
}
