import { useCallback } from "react";
import { v4 as uuidv4 } from "uuid";
import type { CourierOpenAgentChat } from "@/components/courier/courier-working-line";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";

/**
 * Opens a listed agent's chat, or its terminal for a terminal agent, as a tile
 * in this view, the way the dock's agent list does. An id that is not listed
 * opens nothing.
 */
export function useOpenListedAgentInTile(
  viewTabId: string,
  agents: ReadonlyArray<AgentRow>,
): CourierOpenAgentChat {
  const { openTile } = useEpicTileNavigation();
  return useCallback(
    (_taskId: string, chatId: string) => {
      const agent = agents.find((row) => row.id === chatId);
      if (agent === undefined) return;
      openTile(
        {
          node: {
            id: agent.id,
            instanceId: uuidv4(),
            type: agent.surface === "gui" ? "chat" : "terminal-agent",
            name: agent.title,
            hostId: agent.hostId,
          },
          target: { tabId: viewTabId },
          gesture: "explicit",
          modifiers: null,
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
    },
    [agents, openTile, viewTabId],
  );
}
