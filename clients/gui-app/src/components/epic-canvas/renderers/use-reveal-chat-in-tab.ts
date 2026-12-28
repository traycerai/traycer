import type { TranscriptJumpPlacement } from "@/lib/chats/request-placed-transcript-jump";
import { use, useCallback } from "react";
import { v4 as uuidv4 } from "uuid";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";

import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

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
export function useRevealChatInTab(args: {
  readonly epicId: string;
  readonly viewTabId: string;
}): (chatId: string) => TranscriptJumpPlacement | null {
  const { viewTabId } = args;
  const handle = useOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const tabHostId = use(TabHostContext) ?? sessionHostId;
  const { openTileReportingPlacement } = useEpicTileNavigation();

  return useCallback(
    (chatId: string) => {
      const state = handle.store.getState();
      const chats = state.chats;
      if (!Object.hasOwn(chats.byId, chatId)) return null;
      const chat = chats.byId[chatId];
      const hostId = chat.hostId ?? tabHostId;
      if (hostId === null) return null;
      const node = {
        id: chat.id,
        instanceId: uuidv4(),
        type: "chat" as const,
        name: displayTitle(chat.title, chatTitleKindIn(state, chat.id)),
        hostId,
      };
      const { placement } = openTileReportingPlacement(
        tileIntent(node, { tabId: viewTabId }, "explicit", "direct_ui"),
        "user",
      );
      return "instanceId" in placement
        ? { instanceId: placement.instanceId, node }
        : null;
    },
    [handle, openTileReportingPlacement, tabHostId, viewTabId],
  );
}
