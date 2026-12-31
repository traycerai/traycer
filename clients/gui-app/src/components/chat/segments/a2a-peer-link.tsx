import type { ReactNode } from "react";
import type { AgentMessagePeer } from "@traycer/protocol/host/agent/message-peer";
import type { ChatNameJump } from "@/components/epic-canvas/dnd/dnd";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { useOpenA2AMessagePeerAt } from "@/hooks/agent/use-open-a2a-message-peer";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { AgentHeaderLink } from "./agent-header-link";

/**
 * The agent a Sent or Received card names. A click opens its chat, at `jump`
 * when the card knows the message there; a drag opens the same where it is
 * dropped. An agent of another task only clicks, since its chat opens in that
 * task.
 */
export function A2APeerLink(props: {
  readonly peer: AgentMessagePeer | null;
  readonly name: string;
  readonly jump: ChatNameJump | null;
}): ReactNode {
  const { name, jump } = props;
  // A bot's session belongs to no task, so it has nothing to open.
  const peer = props.peer?.bot === null ? props.peer : null;
  const epicId = useMaybeOpenEpicId();
  const openPeer = useOpenA2AMessagePeerAt();
  const { setNodeRef, onPointerDown, isDragging, cursorClass } =
    useTaskChatNameDrag({
      chatId: peer?.epicId === epicId ? peer.agentId : null,
      hostId: peer?.hostId ?? null,
      jump,
    });
  return (
    <AgentHeaderLink
      name={name}
      onOpen={peer === null ? null : () => openPeer(peer, name, jump)}
      drag={
        cursorClass === null
          ? null
          : { ref: setNodeRef, onPointerDown, isDragging }
      }
    />
  );
}
