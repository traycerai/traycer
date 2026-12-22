import type { ReactNode } from "react";
import type { AgentMessagePeer } from "@traycer/protocol/host/agent/message-peer";
import type { ChatNameJump } from "@/components/epic-canvas/dnd/dnd";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { useOpenA2AMessagePeer } from "@/hooks/agent/use-open-a2a-message-peer";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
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
  const openPeer = useOpenA2AMessagePeer();
  const requestJump = useChatTranscriptJumpStore((s) => s.requestJump);
  const { setNodeRef, onPointerDown, isDragging, cursorClass } =
    useTaskChatNameDrag({
      chatId: peer?.epicId === epicId ? peer.agentId : null,
      hostId: peer?.hostId ?? null,
      jump,
    });
  const open = (target: AgentMessagePeer): void => {
    openPeer(target, name);
    // Parked for the peer's tile, which picks it up whether it is already
    // mounted or is being opened by the call above.
    if (jump !== null) requestJump(target.hostId, target.agentId, jump);
  };
  return (
    <AgentHeaderLink
      name={name}
      onOpen={peer === null ? null : () => open(peer)}
      drag={
        cursorClass === null
          ? null
          : { ref: setNodeRef, onPointerDown, isDragging }
      }
    />
  );
}
