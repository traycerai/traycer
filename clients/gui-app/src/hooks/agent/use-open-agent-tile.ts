import { useCallback, type MouseEvent } from "react";
import { v4 as uuidv4 } from "uuid";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  modifiersFromMouseEvent,
  type ExplicitTilePlacement,
} from "@/lib/canvas/tile-open/intent";
import { listedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";

/** Opens an agent's chat as a tile. */
export type OpenAgentTile = (
  agent: AgentRow,
  event: MouseEvent<HTMLButtonElement>,
  placement: ExplicitTilePlacement | null,
) => void;

/**
 * Opens an agent's tile in the view tab `viewTabId` of `epicId`, focused where it is
 * already open; `placement` `null` leaves where to the placement setting.
 */
export function useOpenAgentTile(
  epicId: string,
  viewTabId: string,
): OpenAgentTile {
  const { openTile } = useEpicTileNavigation();
  return useCallback(
    (agent, event, placement) => {
      openTile(
        {
          node: {
            id: agent.id,
            instanceId: uuidv4(),
            type: "chat",
            name: agent.title,
            hostId: agent.hostId,
          },
          chatOwnerUserId: listedChatOwner(epicId, agent),
          target: { tabId: viewTabId },
          gesture: "explicit",
          modifiers: modifiersFromMouseEvent(event),
          placement,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
    },
    [epicId, viewTabId, openTile],
  );
}
