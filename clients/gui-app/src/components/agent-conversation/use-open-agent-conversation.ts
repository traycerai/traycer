import { useCallback } from "react";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { courierPeerName } from "@/components/courier/courier-bot-exchanges";
import { chatRow } from "@/components/task-bots/chat-rows";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";

/**
 * Opens the tab of the conversation between chat `from` and chat `to` of task
 * `epicId`, or focuses it when it is open, at the message `messageId` (the
 * receiver's message id a line stands for) when one is known.
 */
export function useOpenAgentConversation(): (input: {
  readonly epicId: string;
  readonly from: string;
  readonly to: string;
  readonly messageId: string | null;
}) => void {
  const { openTile } = useEpicTileNavigation();
  const focus = useAgentConversationFocus((state) => state.focus);
  return useCallback(
    ({ epicId, from, to, messageId }) => {
      const ref = makeAgentConversationTileRef({
        epicId,
        fromChatId: from,
        toChatId: to,
        name: `${chatName(epicId, from)} ⇄ ${chatName(epicId, to)}`,
      });
      focus(ref.id, messageId);
      openTile(tileIntent(ref, { epicId }, "explicit", "direct_ui"), "user");
    },
    [focus, openTile],
  );
}

/** A chat's name in its task, as a line names it (`courierPeerName`). */
function chatName(epicId: string, chatId: string): string {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return courierPeerName(chatId, "", "bot");
  const state = handle.store.getState();
  const kind = chatTitleKindIn(state, chatId) === "thread" ? "thread" : "bot";
  return courierPeerName(
    chatId,
    chatRow(state.chats.byId, chatId)?.title ?? "",
    kind,
  );
}
