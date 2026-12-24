import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Button } from "@/components/ui/button";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  useHoldsDashboardChat,
  useOpenDashboardChat,
} from "@/components/factory-dashboard/use-open-dashboard-chat";
import { useEpicChatTitleQuery } from "@/hooks/chats/use-epic-chat-title-query";
import type { HostRpcRegistry } from "@/lib/host";

interface DashboardAgentNameProps {
  readonly agentId: string;
  readonly fallback: string;
}

/**
 * An agent of this task by the name its viewer may read, opening its chat.
 * Without one it keeps `fallback`: a bot or thread by kind, never an id.
 */
export function DashboardAgentName(props: DashboardAgentNameProps): ReactNode {
  return (
    <AgentName {...props}>
      {(name) => (
        <OpenChatButton agentId={props.agentId} name={name} size="inline" />
      )}
    </AgentName>
  );
}

/** {@link DashboardAgentName} in a line of small print. */
export function DashboardAgentCaption(
  props: DashboardAgentNameProps,
): ReactNode {
  return (
    <AgentName {...props}>
      {(name) => (
        <OpenChatButton agentId={props.agentId} name={name} size="inline-xs" />
      )}
    </AgentName>
  );
}

/** The same name in words alone, for a control that already does something. */
export function DashboardAgentLabel(props: DashboardAgentNameProps): ReactNode {
  return <AgentName {...props}>{(name) => name}</AgentName>;
}

interface AgentNameProps extends DashboardAgentNameProps {
  readonly children: (name: string) => ReactNode;
}

function AgentName(props: AgentNameProps): ReactNode {
  const { client } = useDashboardTabScope();
  return client === null ? (
    props.children(props.fallback)
  ) : (
    <ReadAgentName {...props} client={client} />
  );
}

function ReadAgentName(
  props: AgentNameProps & { readonly client: HostClient<HostRpcRegistry> },
): ReactNode {
  const { epicId } = useDashboardTabScope();
  const { data } = useEpicChatTitleQuery({
    client: props.client,
    taskId: epicId,
    chatId: props.agentId,
  });
  const title = data?.chat?.title ?? "";
  return props.children(title.length === 0 ? props.fallback : title);
}

/** Plain text for an agent whose chat this task no longer holds. */
function OpenChatButton(props: {
  readonly agentId: string;
  readonly name: string;
  readonly size: "inline" | "inline-xs";
}): ReactNode {
  const openChat = useOpenDashboardChat();
  const held = useHoldsDashboardChat(props.agentId);
  if (!held) return props.name;
  return (
    <Button
      type="button"
      variant="name-link"
      size={props.size}
      className="max-w-full min-w-0"
      data-testid={`dashboard-agent-${props.agentId}`}
      onClick={() => openChat(props.agentId)}
    >
      <span className="truncate">{props.name}</span>
    </Button>
  );
}
