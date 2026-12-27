import type { ReactNode } from "react";
import { ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useProvidersMcpList } from "@/hooks/providers/use-providers-mcp-list-query";
import { useHostClient } from "@/lib/host";
import type { ToolListQuery } from "./connector-reach";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";

interface ToolReadProps {
  readonly providerId: ProviderId;
  readonly polls: boolean;
  readonly children?: (list: ToolListQuery | null) => ReactNode;
}

function AntigravityToolRead(props: ToolReadProps): ReactNode {
  const version = useHostNegotiatedMethodVersion(
    useHostClient(),
    "providers.list",
  );
  const supported =
    version !== null &&
    version !== false &&
    negotiatedVersionMeetsRequirement(
      version,
      ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
    );
  // A disabled query can still expose data cached before a host change.
  return supported ? <ProviderToolRead {...props} /> : props.children?.(null);
}

function ProviderToolRead(props: ToolReadProps): ReactNode {
  const list = useProvidersMcpList({
    providerId: props.providerId,
    scope: "global",
    workspaceRoot: null,
    account: props.providerId === "antigravity" ? "environment" : null,
    enabled: true,
    polls: props.polls,
  });
  return props.children?.(list) ?? null;
}

function ToolRead(props: ToolReadProps): ReactNode {
  return props.providerId === "antigravity" ? (
    <AntigravityToolRead {...props} />
  ) : (
    <ProviderToolRead {...props} />
  );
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
  if (providerId === undefined) return props.children(props.lists);
  return (
    <ToolRead providerId={providerId} polls={props.polls}>
      {(list) => (
        <McpToolReads
          providers={props.providers.slice(1)}
          lists={list === null ? props.lists : [...props.lists, list]}
          polls={props.polls}
        >
          {props.children}
        </McpToolReads>
      )}
    </ToolRead>
  );
}

/** Asks again for the lists the rows read, once for however many rows. */
export function McpToolPolling(props: {
  readonly providers: readonly ProviderId[];
}): ReactNode {
  return (
    <TeamViewingHostBinding unavailable={null}>
      {props.providers.map((providerId) => (
        <ToolRead key={providerId} providerId={providerId} polls />
      ))}
    </TeamViewingHostBinding>
  );
}
