import type { ReactNode } from "react";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useProvidersMcpList } from "@/hooks/providers/use-providers-mcp-list-query";
import type { ToolListQuery } from "./connector-reach";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";

function useToolList(
  providerId: ProviderId | undefined,
  polls: boolean,
): ToolListQuery {
  return useProvidersMcpList({
    providerId: providerId ?? "claude-code",
    scope: "global",
    workspaceRoot: null,
    enabled: providerId !== undefined && providerId !== "antigravity",
    polls,
  });
}

/** Each provider retains its own cached read. */
export function McpToolReads(props: {
  readonly providers: readonly ProviderId[];
  readonly lists: readonly ToolListQuery[];
  /** Asks again while a server is still discovered. */
  readonly polls: boolean;
  readonly children: (lists: readonly ToolListQuery[]) => ReactNode;
}): ReactNode {
  const providerId = props.providers.at(0);
  const list = useToolList(providerId, props.polls);
  if (providerId === undefined) return props.children(props.lists);
  return (
    <McpToolReads
      providers={props.providers.slice(1)}
      lists={[...props.lists, list]}
      polls={props.polls}
    >
      {props.children}
    </McpToolReads>
  );
}

/** Asks again for the lists the rows read, once for however many rows. */
export function McpToolPolling(props: {
  readonly providers: readonly ProviderId[];
}): ReactNode {
  return (
    <TeamViewingHostBinding unavailable={null}>
      {props.providers.map((providerId) => (
        <ToolListPoll key={providerId} providerId={providerId} />
      ))}
    </TeamViewingHostBinding>
  );
}

function ToolListPoll(props: { readonly providerId: ProviderId }): ReactNode {
  useToolList(props.providerId, true);
  return null;
}
