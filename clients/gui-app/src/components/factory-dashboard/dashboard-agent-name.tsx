import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Button } from "@/components/ui/button";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { useOpenDashboardChat } from "@/components/factory-dashboard/use-open-dashboard-chat";
import { useEpicChatTitleQuery } from "@/hooks/chats/use-epic-chat-title-query";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { HostRpcRegistry } from "@/lib/host";

interface AgentNameProps {
  readonly agentId: string;
  readonly fallback: string;
  /** `inline-xs` inside a caption, whose text is smaller. */
  readonly size: "inline" | "inline-xs";
}

/**
 * An agent of this task by the name its viewer may read, opening its chat.
 * Without one it keeps `fallback`: a bot or thread by kind, never an id.
 */
export function DashboardAgentName(props: AgentNameProps): ReactNode {
  const { client } = useDashboardTabScope();
  return client === null ? (
    <OpenChatButton {...props} name={props.fallback} />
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
  return (
    <OpenChatButton
      {...props}
      name={title.length === 0 ? props.fallback : title}
    />
  );
}

/** Plain text for an agent whose chat this task no longer holds. */
function OpenChatButton(props: {
  readonly agentId: string;
  readonly name: string;
  readonly size: AgentNameProps["size"];
}): ReactNode {
  const openChat = useOpenDashboardChat();
  const held = useMaybeEpicStore(
    (state) => Object.hasOwn(state.chats.byId, props.agentId),
    false,
  );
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
