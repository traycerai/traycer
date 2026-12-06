import { useEffect } from "react";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

/**
 * Whether the surrounding task's chat `chatId` on `hostId` is set aside. While
 * it is, its session on that host is ended, not left warm: a released session
 * keeps its stream open for a while, and a chat set aside reads nothing. Every
 * surface that can hold the chat's session asks through this, so whichever of
 * them is mounted when the reason arrives ends it.
 */
export function useSetAsideChat(chatId: string, hostId: string): boolean {
  const epic = useMaybeOpenEpicHandle();
  const setAside = useChatPowers(chatId, hostId) === "set-aside";
  const epicId = epic?.epicId ?? null;
  useEffect(() => {
    if (setAside && epicId !== null) {
      getChatSessionRegistry().forceRelease(epicId, chatId, hostId);
    }
  }, [chatId, epicId, hostId, setAside]);
  return setAside;
}
