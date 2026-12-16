import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { WorkItemSummary } from "@traycer/protocol/host/factory-dashboard";
import { useEpicChatTitleQuery } from "@/hooks/chats/use-epic-chat-title-query";
import type { HostRpcRegistry } from "@/lib/host";
import { producerFallback } from "@/lib/factory-dashboard/factory-work-items";

/**
 * The producing agent's title as the viewer may read it. A title the viewer
 * may not read, or not yet, keeps what produced it: its kind, or another task.
 */
export function WorkProducerName(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly item: WorkItemSummary;
}): ReactNode {
  const fallback = producerFallback(props.item, props.epicId);
  const { agentId, epicId } = props.item.producer;
  if (props.client === null || agentId === null) return fallback;
  return (
    <ProducerTitle
      client={props.client}
      taskId={epicId}
      chatId={agentId}
      fallback={fallback}
    />
  );
}

function ProducerTitle(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly taskId: string;
  readonly chatId: string;
  readonly fallback: string;
}): ReactNode {
  const title = useEpicChatTitleQuery({
    client: props.client,
    taskId: props.taskId,
    chatId: props.chatId,
  }).data?.chat?.title;
  if (title === null || title === undefined || title.length === 0) {
    return props.fallback;
  }
  return title;
}
