import { useCallback, type MouseEvent } from "react";
import { v4 as uuidv4 } from "uuid";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  modifiersFromMouseEvent,
  type ExplicitTilePlacement,
} from "@/lib/canvas/tile-open/intent";

/**
 * A row's `surface` is UI copy ("gui"/"tui"); opening a tile needs the
 * record-backed node kind. The two map 1:1 (the inverse of `surfaceOf` in
 * `use-agent-stop-controls`).
 */
export function nodeKindForSurface(
  surface: "gui" | "tui",
): "chat" | "terminal-agent" {
  return surface === "gui" ? "chat" : "terminal-agent";
}

/** Opens an agent as a tile: its chat, or a terminal agent's terminal. */
export type OpenAgentTile = (
  agent: AgentRow,
  event: MouseEvent<HTMLButtonElement>,
  placement: ExplicitTilePlacement | null,
) => void;

/**
 * Opens an agent's tile in the view tab `viewTabId`, focused where it is
 * already open; `placement` `null` leaves where to the placement setting.
 */
export function useOpenAgentTile(viewTabId: string): OpenAgentTile {
  const { openTile } = useEpicTileNavigation();
  return useCallback(
    (agent, event, placement) => {
      openTile(
        {
          node: {
            id: agent.id,
            instanceId: uuidv4(),
            type: nodeKindForSurface(agent.surface),
            name: agent.title,
            hostId: agent.hostId,
          },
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
    [viewTabId, openTile],
  );
}
