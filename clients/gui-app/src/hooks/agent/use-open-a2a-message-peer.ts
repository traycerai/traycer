import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { v4 as uuidv4 } from "uuid";
import type { AgentMessagePeer } from "@traycer/protocol/host/agent/message-peer";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { activateTabIntent, resourceEpicTabIntent } from "@/lib/tab-navigation";
import { jumpOnPlacement } from "@/lib/chats/request-placed-transcript-jump";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

export function useOpenA2AMessagePeer() {
  const open = useOpenA2AMessagePeerAt();
  return useCallback(
    (peer: AgentMessagePeer, name: string) => open(peer, name, null),
    [open],
  );
}

export function useOpenA2AMessagePeerAt(): (
  peer: AgentMessagePeer,
  name: string,
  jump: ChatTranscriptJumpTarget | null,
) => void {
  const epicId = useMaybeOpenEpicId();
  const { openTile, openTileReportingPlacement } = useEpicTileNavigation();
  const navigate = useNavigate();
  return useCallback(
    (peer, name, jump) => {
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
      const onPlacement =
        jump === null
          ? undefined
          : jumpOnPlacement({ chatId: peer.agentId, publicId: null }, jump);
      if (peer.epicId === epicId) {
        const intent = tileIntent(node, { epicId }, "explicit", "direct_ui");
        if (onPlacement === undefined) openTile(intent, "user");
        else onPlacement(openTileReportingPlacement(intent, "user").placement);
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
            gesture: "explicit",
            onPlacement,
          },
          includeNestedFocus: true,
        }),
        undefined,
      );
    },
    [epicId, navigate, openTile, openTileReportingPlacement],
  );
}
