import { jumpOnPlacement } from "@/lib/chats/request-placed-transcript-jump";
import { knownChatPublicId } from "@/lib/chats/held-chat-public-id";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import { use, useCallback } from "react";
import { v4 as uuidv4 } from "uuid";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";

import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

interface ChatRevealScope {
  readonly epicId: string;
  readonly viewTabId: string;
}

/**
 * Puts a chat in front of the user inside a view tab. Shared by every quote
 * surface (terminal, artifact) because the step after "put this in that
 * chat's draft" is always "and show me that chat".
 *
 * `dedupe` is the "already on this canvas?" branch: a chat that is open is
 * brought forward, and only a chat that is not gets a fresh tile.
 *
 * A chat that opens here is bound to `chat.hostId ?? tabHostId` - its own
 * recorded host, or the tile's (the session's in the sidebar) for a legacy chat. Never the host of
 * whatever was quoted: the quote is content, not a binding.
 */
export function useRevealChatInTab(
  args: ChatRevealScope,
): (chatId: string) => void {
  const reveal = useRevealChatInTabAt(args);
  return useCallback((chatId: string) => reveal(chatId, null), [reveal]);
}

export function useRevealChatInTabAt(args: ChatRevealScope) {
  const { viewTabId } = args;
  const handle = useOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const tabHostId = use(TabHostContext) ?? sessionHostId;
  const { openTile, openTileReportingPlacement } = useEpicTileNavigation();

  return useCallback(
    (chatId: string, jump: ChatTranscriptJumpTarget | null) => {
      const state = handle.store.getState();
      const chats = state.chats;
      if (!Object.hasOwn(chats.byId, chatId)) return;
      const chat = chats.byId[chatId];
      const hostId = chat.hostId ?? tabHostId;
      if (hostId === null) return;
      const identity = {
        chatId,
        publicId: knownChatPublicId({
          taskId: args.epicId,
          chatId,
          ownerHostId: hostId,
          ownerUserId: chat.userId,
        }),
      };
      const node = {
        id: chat.id,
        instanceId: uuidv4(),
        type: "chat" as const,
        name: displayTitle(chat.title, chatTitleKindIn(state, chat.id)),
        hostId,
        publicId: identity.publicId,
      };
      const intent = tileIntent(
        node,
        { tabId: viewTabId },
        "explicit",
        "direct_ui",
      );
      if (jump === null) openTile(intent, "user");
      else
        jumpOnPlacement(
          identity,
          jump,
        )(openTileReportingPlacement(intent, "user").placement);
    },
    [
      args.epicId,
      handle,
      openTile,
      openTileReportingPlacement,
      tabHostId,
      viewTabId,
    ],
  );
}
