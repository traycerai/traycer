import { useCallback, useMemo } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { TaskChatRow } from "./task-bots-model";

export type PanelChatIdentity = Pick<TaskChatRow, "hostId" | "id">;

/** The lane's set-aside membership, indexed once for a panel's row model. */
export function usePanelSetAside(): (chat: PanelChatIdentity) => boolean {
  const laneHostId = useEpicSessionHostId();
  const chats = useMaybeEpicStore(
    (state) => state.chats.byId,
    EMPTY_CHATS_SLICE.byId,
  );
  const result = useMaybeEpicStore((state) => state.chatMigration.result, null);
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
    (chat: PanelChatIdentity) => {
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
