import type { ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useSettleKeptPicks } from "@/hooks/chats/use-settle-kept-picks";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useSandboxRow } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useChatSessionHandleForContainer } from "@/lib/registries/chat-session-registry";
import {
  useKeptPicksStore,
  type KeptPicksChat,
} from "@/stores/composer/kept-picks-store";

/**
 * After a held message was sent, holds its chat's session until the chat shows
 * the message, and for as long as Auto is kept: the turn it starts is moved to
 * Auto also with the chat's tile closed.
 */
export function KeptPicksAfterSend(): ReactNode {
  const chats = useKeptPicksStore(
    useShallow((state) =>
      Object.values(state.byChat)
        .filter(
          ({ permissionMode, sentMessage }) =>
            sentMessage !== null &&
            (permissionMode === "auto" || !sentMessage.shown),
        )
        .map((kept) => kept.chat),
    ),
  );
  return chats.map((chat) => (
    <KeptPicksSession
      key={JSON.stringify([chat.epicId, chat.chatId, chat.hostId])}
      chat={chat}
    />
  ));
}

function KeptPicksSession(props: { readonly chat: KeptPicksChat }): ReactNode {
  const { chat } = props;
  // A sandbox that sleeps again is not dialled; the next wake settles them.
  const awake = useSandboxRow("hostId", chat.hostId, true)?.state === "awake";
  const handle = useChatSessionHandleForContainer(
    chat.epicId,
    chat.chatId,
    chat.hostId,
    awake,
  );
  useSettleKeptPicks({
    chat,
    handle,
    client: useHostClientForHostId(chat.hostId),
  });
  return null;
}
