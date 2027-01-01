import { useHoldChat } from "@/hooks/chats/use-chat-lookups";
import { useCallback } from "react";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import { useChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { usePublishedChatOwner } from "@/lib/chats/published-chat-owner";
import {
  useEpicNodeHostId,
  useEpicNodeOwnerUserId,
} from "@/lib/epic-selectors";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type {
  EpicArtifactRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";

interface EpicAgentOpenInput {
  readonly epicId: string;
  readonly nodeId: string;
  readonly name: string;
}

/**
 * Mints the tile ref for an agent reference at click time.
 *
 * This hook samples reachability for the decision but never follows it after
 * the tile opens. Live refs remain bound to their owner host for life;
 * published refs remain bound to the Epic session host that serves the read.
 */
export function useEpicAgentOpenRef(
  input: EpicAgentOpenInput,
): () => EpicArtifactRef | PublishedChatTileRef {
  const { epicId, nodeId, name } = input;
  useHoldChat(nodeId);
  const projectedOwnerHostId = useEpicNodeHostId(nodeId);
  const ownerUserId = useEpicNodeOwnerUserId(nodeId);
  const sessionHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const ownerReachability = useHostReachability(
    projectedOwnerHostId ?? UNKNOWN_HOST_PLACEHOLDER,
  );
  // The other way a reachable owner cannot serve the live chat: its build is
  // older than the epic's store. Learned from a live open's refusal, so this
  // read is `false` until some tile has paid that dial.
  const ownerRefusesStore = useHostRefusesEpicStore(
    projectedOwnerHostId,
    epicId,
  );
  const ownerIsUnreachable = ownerReachability.status === "unreachable";
  const publishedOwner = usePublishedChatOwner(epicId, {
    chatId: nodeId,
    hostId: projectedOwnerHostId,
    userId: ownerUserId,
  });
  const ownerPoolState = useChatOwnerPoolState(
    publishedOwner === null ? null : projectedOwnerHostId,
  );

  return useCallback(
    () =>
      makeChatOpenTileRef({
        taskId: epicId,
        chatId: nodeId,
        name,
        ownerHostId: projectedOwnerHostId,
        ownerUserId,
        ownerIsUnreachable,
        ownerRefusesStore,
        ownerPoolState,
        sessionHostId,
      }),
    [
      epicId,
      nodeId,
      name,
      ownerIsUnreachable,
      ownerRefusesStore,
      ownerPoolState,
      ownerUserId,
      projectedOwnerHostId,
      sessionHostId,
    ],
  );
}
