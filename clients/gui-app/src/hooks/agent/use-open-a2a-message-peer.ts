import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { v4 as uuidv4 } from "uuid";
import type { AgentMessagePeer } from "@traycer/protocol/host/agent/message-peer";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { chatTileIntent } from "@/lib/canvas/tile-open/intent";
import { listedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { activateTabIntent, resourceEpicTabIntent } from "@/lib/tab-navigation";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

export function useOpenA2AMessagePeer(): (
  peer: AgentMessagePeer,
  name: string,
) => void {
  const epicId = useMaybeOpenEpicId();
  const { openTile } = useEpicTileNavigation();
  const navigate = useNavigate();
  return useCallback(
    (peer, name) => {
      // A bot's session belongs to no task (its `epicId` is the bot's id), so
      // there is nothing to open.
      if (peer.bot !== null) return;
      const node: EpicArtifactRef = {
        id: peer.agentId,
        instanceId: uuidv4(),
        type: "chat",
        name,
        hostId: peer.hostId,
      };
      const chatOwnerUserId = listedChatOwner(peer.epicId, node);
      if (peer.epicId === epicId) {
        openTile(
          chatTileIntent(
            { node, chatOwnerUserId },
            { epicId },
            "explicit",
            "direct_ui",
          ),
          "user",
        );
        return;
      }
      // Tile placement alone does not activate another task's header tab.
      activateTabIntent(
        navigate,
        resourceEpicTabIntent({
          epicId: peer.epicId,
          tabId: null,
          name: undefined,
          focus: {
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            migrationSource: undefined,
          },
          preparation: {
            kind: "open-tile",
            node,
            chatOwnerUserId,
            gesture: "explicit",
          },
          includeNestedFocus: true,
        }),
        undefined,
      );
    },
    [epicId, navigate, openTile],
  );
}
