import { useMemo } from "react";
import { useSwitcherNewChat } from "@/components/epic-canvas/mobile/use-switcher-new-chat";
import type { ChatTreeSurface } from "@/components/epic-canvas/sidebar/chat-tree-surface";
import { addBotAction } from "@/components/task-bots/task-panel-actions";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";

function keepOpen(): void {}

/**
 * The chat tree's surface in the phone's task drawer: a tap opens the agent
 * and closes the drawer; on touch the row's controls are shown. "New child
 * agent" makes an empty chat under the row and opens it, as the phone's tab
 * switcher does, since a phone cold-launched onto a task never draws the
 * desktop's New Conversation dialog. A header's "+" is the Bots tab's "Add a
 * bot".
 *
 * `searchQuery` is the query the tree narrows by, `null` for the panel's own
 * search box.
 */
export function useDrawerChatTreeSurface(
  epicId: string,
  tabId: string,
  searchQuery: string | null,
): ChatTreeSurface {
  const close = useTaskPanelDrawerClose() ?? keepOpen;
  const coarsePointer = useCoarsePointer();
  const newChat = useSwitcherNewChat(epicId, tabId, close);
  const { start, unavailable } = newChat;
  const addBot = useMemo(() => {
    const add = addBotAction;
    return add === null ? null : () => add(epicId);
  }, [epicId]);
  return useMemo<ChatTreeSurface>(
    () => ({
      onRowActivated: close,
      revealRowControls: coarsePointer,
      searchQuery,
      startNewChat: start,
      newChatUnavailable: unavailable,
      addBot,
    }),
    [close, coarsePointer, searchQuery, start, unavailable, addBot],
  );
}
