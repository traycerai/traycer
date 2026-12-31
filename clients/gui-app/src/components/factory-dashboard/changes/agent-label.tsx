import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useEpicChatTitleQuery } from "@/hooks/chats/use-epic-chat-title-query";
import { useTaskAgentName } from "@/hooks/factory-dashboard/use-task-agent-name";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * An agent by its name, set apart, read from the cloud when this device does
 * not hold its chat: "an agent" for one this person may not read.
 */
export function AgentLabel(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly agentId: string | null;
  /** "agent" inside a sentence, "Agent" at its start. */
  readonly starts: boolean;
}): ReactNode {
  const { agentId, client, epicId, starts } = props;
  const name = useTaskAgentName(agentId);
  if (name !== null || agentId === null || client === null)
    return <NamedAgent name={name} starts={starts} />;
  return (
    <ReadAgentLabel
      client={client}
      epicId={epicId}
      agentId={agentId}
      starts={starts}
    />
  );
}

function ReadAgentLabel(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly epicId: string;
  readonly agentId: string;
  readonly starts: boolean;
}): ReactNode {
  const { data } = useEpicChatTitleQuery({
    client: props.client,
    taskId: props.epicId,
    chatId: props.agentId,
  });
  const title = data?.chat?.title ?? "";
  return (
    <NamedAgent name={title === "" ? null : title} starts={props.starts} />
  );
}

function NamedAgent(props: {
  readonly name: string | null;
  readonly starts: boolean;
}): ReactNode {
  if (props.name === null) return props.starts ? "An agent" : "an agent";
  return (
    <>
      {props.starts ? "Agent " : "agent "}
      <b className="font-semibold">{props.name}</b>
    </>
  );
}
