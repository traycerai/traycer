import { use, useLayoutEffect, useRef } from "react";
import type { OpenChatQueuedItem } from "@traycer/protocol/host/agent/gui/subscribe";
import { isOpeningQueueItem } from "@/components/chat/chat-queue-utils";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";

/**
 * Opens the Message queue when this window sends a message that waits in it,
 * as its chip's panel or its full row.
 *
 * Only a row this window drew for its own send counts: agents' replies, other
 * people's messages and a queue that arrives with the chat leave the list as
 * the person left it. So do rows already there when the dock mounts, so coming
 * back to a chat never reopens a list they closed.
 */
export function useOpenQueueOnSend(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly items: ReadonlyArray<OpenChatQueuedItem>;
  readonly folded: boolean;
}): void {
  const { epicId, chatId, items, folded } = input;
  const hostId = use(TabHostContext);
  const seenRef = useRef<ReadonlySet<string> | null>(null);
  // Before paint, so the sent message is never drawn behind a closed list first.
  useLayoutEffect(() => {
    const seen = seenRef.current;
    const sent = new Set(
      items
        .filter(
          (item) => isOptimisticQueuedItem(item) || isOpeningQueueItem(item),
        )
        .map((item) => item.queueItemId),
    );
    seenRef.current = sent;
    if (seen === null || [...sent].every((id) => seen.has(id))) return;
    const store = useChatDockOpenStore.getState();
    if (folded) {
      store.openSection(chatDockKey(epicId, chatId), "queue");
    } else if (hostId !== null) {
      store.setQueueCollapsed(hostId, epicId, chatId, false);
    }
  }, [items, folded, hostId, epicId, chatId]);
}
