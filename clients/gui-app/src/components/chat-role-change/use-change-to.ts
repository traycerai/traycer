import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import type { ChatOnComputer } from "@/components/chat-role-change/use-offered-places";
import { changeChatRole } from "@/lib/chat-role-change/change-chat-role";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";

/** Changes the chat to what was chosen, in its row or by a drop. */
export function useChangeTo({
  epicId,
  chat,
  hostId,
}: ChatOnComputer): (place: ChatRolePlace) => void {
  const wayTo = useRoleChangeWay();
  const { id, chatKind } = chat;
  return (place) => {
    if (chatKind === undefined) return;
    const chats = [{ id, kind: chatKind }];
    void changeChatRole({ epicId, hostId, chats, place }, wayTo(hostId));
  };
}
