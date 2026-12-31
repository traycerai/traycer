import { MessageSquare } from "lucide-react";
import { useContext, useMemo, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useEpicChatTitleQuery } from "@/hooks/chats/use-epic-chat-title-query";
import { useRegisteredEpicDrawnAgents } from "@/lib/epic-selectors";
import { useOptionalHostClient, type HostRpcRegistry } from "@/lib/host";
import { chatChipLabel, UNNAMED_AGENT_LABEL } from "./agent-chip-label";
import { extractText } from "./extract-react-node-text";
import { TraycerReferenceChip } from "./traycer-reference-chip";
import { useTraycerReferenceOpenHandler } from "./use-traycer-reference-open";

interface TraycerChatReferenceProps {
  "data-epic-id"?: string;
  "data-chat-id"?: string;
  "data-title"?: string;
  children?: ReactNode;
}

/**
 * `<traycer-chat>` - opens the agent its ids name. Same-epic opens a chat
 * preview tile; cross-epic navigates and focuses the chat via
 * `focusArtifactId` (no `focusChatId`).
 *
 * The chip is drawn with the agent's own title, never with what the writer
 * put inside the tag: that text is shown only while no title is known.
 */
export function TraycerChatReference(props: TraycerChatReferenceProps) {
  const epicId = props["data-epic-id"];
  const chatId = props["data-chat-id"];
  const { onOpen, sameEpicNodeRef } = useTraycerReferenceOpenHandler({
    epicId,
    nodeId: chatId,
    requiresNode: true,
    nodeIsArtifact: false,
  });
  const defaultIcon = <MessageSquare className="size-3.5" aria-hidden />;
  const icon =
    epicId === undefined || chatId === undefined ? (
      defaultIcon
    ) : (
      <OpenTaskChatMark
        epicId={epicId}
        chat={{ chatId, ownerUserId: null, hostId: null }}
        className="size-3.5"
        mascotSize={14}
        fallback={defaultIcon}
      />
    );
  return (
    <TraycerReferenceChip
      icon={icon}
      title={props["data-title"]}
      refKind="chat"
      onOpen={onOpen}
      sameEpicNodeRef={sameEpicNodeRef}
      epicId={epicId}
    >
      {epicId === undefined || chatId === undefined ? (
        labelAsWritten(props.children)
      ) : (
        <ChatReferenceLabel taskId={epicId} chatId={chatId}>
          {props.children}
        </ChatReferenceLabel>
      )}
    </TraycerReferenceChip>
  );
}

function labelAsWritten(written: ReactNode): ReactNode {
  return extractText(written).trim().length === 0
    ? UNNAMED_AGENT_LABEL
    : written;
}

/**
 * The agent's title: a task mounted in this window answers from its live
 * projection, and only an agent no mounted task holds is looked up.
 */
function ChatReferenceLabel(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { taskId, chatId } = props;
  const refs = useMemo(
    () => [{ epicId: taskId, agentId: chatId }],
    [taskId, chatId],
  );
  const [live] = useRegisteredEpicDrawnAgents(refs);
  const queryClient = useContext(QueryClientContext);
  const hostClient = useOptionalHostClient();
  if (live !== null) {
    return chatChipLabel({ taskId, chatId, live, lookedUp: null });
  }
  // Markdown also renders with no host or query client behind it (the layout
  // editor's sample transcript).
  if (queryClient === undefined || hostClient === null) {
    return labelAsWritten(props.children);
  }
  return (
    <LookedUpChatReferenceLabel
      taskId={taskId}
      chatId={chatId}
      hostClient={hostClient}
    >
      {props.children}
    </LookedUpChatReferenceLabel>
  );
}

function LookedUpChatReferenceLabel(props: {
  readonly taskId: string;
  readonly chatId: string;
  /** The surface's host, which the lookup passes to the pool when there is one. */
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly children: ReactNode;
}): ReactNode {
  const { taskId, chatId, hostClient } = props;
  const lookup = useEpicChatTitleQuery({ client: hostClient, taskId, chatId });
  const lookedUp = lookup.data?.chat;
  return (
    chatChipLabel({ taskId, chatId, live: null, lookedUp }) ??
    labelAsWritten(props.children)
  );
}
