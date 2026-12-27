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
import type { RequestedChatTile } from "@/lib/canvas/tile-open/intent";
import { recordedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

interface EpicAgentOpenInput {
  readonly epicId: string;
  readonly nodeId: string;
  readonly name: string;
}

/**
 * Mints the tile for an agent reference at click time. A reference names an
 * agent by its id alone, so it names the owner only where the task's records
 * hold one at the agent's address, on the live tile too, and asks for no one's
 * copy where they hold two.
 *
 * This hook samples reachability for the decision but never follows it after
 * the tile opens. Live refs remain bound to their owner host for life;
 * published refs remain bound to the Epic session host that serves the read.
 */
export function useEpicAgentOpenRef(
  input: EpicAgentOpenInput,
): () => RequestedChatTile {
  const { epicId, nodeId, name } = input;
  const handle = useOpenEpicHandle();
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

  return useCallback(() => {
    const chatOwnerUserId = recordedChatOwner(handle.store.getState(), {
      id: nodeId,
      hostId: projectedOwnerHostId ?? sessionHostId,
    });
    return makeChatOpenTileRef({
      taskId: epicId,
      chatId: nodeId,
      name,
      ownerHostId: projectedOwnerHostId,
      ownerUserId: chatOwnerUserId,
      ownerIsUnreachable,
      ownerRefusesStore,
      ownerPoolState: chatOwnerUserId === null ? "legacy" : ownerPoolState,
      sessionHostId,
    });
  }, [
    handle,
    epicId,
    nodeId,
    name,
    ownerIsUnreachable,
    ownerRefusesStore,
    ownerPoolState,
    projectedOwnerHostId,
    sessionHostId,
  ]);
}
