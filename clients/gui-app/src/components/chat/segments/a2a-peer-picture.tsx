import type { ReactNode } from "react";
import { Bot } from "lucide-react";
import type { AgentMessagePeer } from "@traycer/protocol/host/agent/message-peer";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { cn } from "@/lib/utils";

/**
 * Who an A2A card's message came from or went to, before the name: the
 * peer's mark when a task open in this window holds its chat on the host that
 * serves it (a bot's mascot, a thread's mark, a worker's mark), else the
 * agent glyph. `peer` is the chat the card resolved its peer to and that
 * chat's task and host, or `null` when it resolved none. A standalone bot
 * peer carries no appearance and keeps the glyph. `glyphClassName` colours
 * the agent glyph only; a mark is never tinted.
 */
export function A2APeerPicture(props: {
  readonly peer: Pick<
    AgentMessagePeer,
    "epicId" | "agentId" | "hostId" | "bot"
  > | null;
  readonly glyphClassName: string;
}): ReactNode {
  const glyph = (
    <Bot
      className={cn("size-3.5 shrink-0", props.glyphClassName)}
      aria-hidden
    />
  );
  return (
    <span
      className="inline-flex shrink-0"
      aria-hidden
      data-testid="a2a-peer-picture"
    >
      {props.peer === null || props.peer.bot !== null ? (
        glyph
      ) : (
        <OpenTaskChatMark
          epicId={props.peer.epicId}
          chat={{
            chatId: props.peer.agentId,
            ownerUserId: null,
            hostId: props.peer.hostId,
          }}
          className="size-3.5"
          fallback={glyph}
        />
      )}
    </span>
  );
}
