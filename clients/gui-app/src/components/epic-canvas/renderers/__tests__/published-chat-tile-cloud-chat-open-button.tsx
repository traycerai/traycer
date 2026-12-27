import type { ReactNode } from "react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import {
  cloudChatOpensLive,
  makeCloudChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { poolChatOpenerRef } from "@/lib/commands/sources/open/chats-subpage";
import { useHostBinding } from "@/lib/host";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";

/**
 * Presses a chat the cloud lists onto the canvas, with the tile ref the task
 * panel builds for it (`useOpenCloudTaskChat`): the pool's opener when the
 * owner serves one, else the live or published-copy ref its reachability picks.
 */
export function CloudChatOpenButton(props: {
  readonly chat: CloudChatSummaryV13;
  readonly tabId: string;
}): ReactNode {
  const { chat, tabId } = props;
  const sessionHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const directory = useHostBinding()?.directory ?? null;
  const { openTile } = useEpicTileNavigation();
  const name = chat.title ?? "";
  return (
    <button
      type="button"
      data-testid={`cloud-chat-open-${chat.identity.chatId}`}
      onClick={(event) =>
        openTile(
          {
            chatOwnerUserId: chat.identity.ownerUserId,
            node:
              poolChatOpenerRef({
                chat,
                name,
                directory,
                readingHostId: sessionHostId,
              }) ??
              makeCloudChatOpenTileRef({
                chat,
                name,
                opensLive: cloudChatOpensLive(
                  readHostDirectoryEntry(chat.ownerHostId),
                ),
                sessionHostId,
              }),
            target: { tabId },
            gesture: "single",
            modifiers: modifiersFromMouseEvent(event),
            placement: null,
            dedupe: true,
            source: "direct_ui",
          },
          "user",
        )
      }
    >
      {name}
    </button>
  );
}
