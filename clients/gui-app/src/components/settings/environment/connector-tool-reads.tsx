import type { ReactNode } from "react";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useProvidersMcpList } from "@/hooks/providers/use-providers-mcp-list-query";
import type { ToolListQuery } from "./connector-reach";

/** Each provider retains its own cached read and discovery polling. */
export function McpToolReads(props: {
  readonly providers: readonly ProviderId[];
  readonly lists: readonly ToolListQuery[];
  readonly children: (lists: readonly ToolListQuery[]) => ReactNode;
}): ReactNode {
  const providerId = props.providers.at(0);
  const list = useProvidersMcpList({
    providerId: providerId ?? "claude-code",
    scope: "global",
    workspaceRoot: null,
    enabled: providerId !== undefined && providerId !== "antigravity",
  });
  if (providerId === undefined) return props.children(props.lists);
  return (
    <McpToolReads
      providers={props.providers.slice(1)}
      lists={[...props.lists, list]}
    >
      {props.children}
    </McpToolReads>
  );
}
