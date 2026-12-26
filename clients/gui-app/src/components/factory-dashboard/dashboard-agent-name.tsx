import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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

interface AgentLinkProps extends DashboardAgentNameProps {
  /** `inline-xs` inside a caption, whose text is smaller. */
  readonly size: "inline" | "inline-xs";
}

interface OfTask {
  /** The agent's own task, which work can bring in beside this one. */
  readonly epicId: string;
}

/**
 * An agent of this task by the name its viewer may read, opening its chat.
 * Without one it keeps `fallback`: a bot or thread by kind, never an id.
 */
export function DashboardAgentName(props: AgentLinkProps): ReactNode {
  const { epicId } = useDashboardTabScope();
  return <TaskAgentName {...props} epicId={epicId} />;
}

/** {@link DashboardAgentName} for an agent of any task. */
export function TaskAgentName(props: AgentLinkProps & OfTask): ReactNode {
  return (
    <AgentName {...props}>
      {(name) => (
        <OpenChatButton agentId={props.agentId} name={name} size={props.size} />
      )}
    </AgentName>
  );
}

/** The same name in words alone, for a control that already does something. */
export function DashboardAgentLabel(
  props: DashboardAgentNameProps & OfTask,
): ReactNode {
  return <AgentName {...props}>{(name) => name}</AgentName>;
}

interface AgentNameProps extends DashboardAgentNameProps, OfTask {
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
  const { data } = useEpicChatTitleQuery({
    client: props.client,
    taskId: props.epicId,
    chatId: props.agentId,
  });
  const title = data?.chat?.title ?? "";
  return props.children(title.length === 0 ? props.fallback : title);
}

/**
 * Plain text for an agent whose chat this task no longer holds. A name cut
 * short is read whole on hover.
 */
function OpenChatButton(props: {
  readonly agentId: string;
  readonly name: string;
  readonly size: AgentLinkProps["size"];
}): ReactNode {
  const openChat = useOpenDashboardChat();
  const held = useHoldsDashboardChat(props.agentId);
  return (
    <TooltipWrapper
      label={props.name}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      {held ? (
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
      ) : (
        <span className="block truncate">{props.name}</span>
      )}
    </TooltipWrapper>
  );
}
