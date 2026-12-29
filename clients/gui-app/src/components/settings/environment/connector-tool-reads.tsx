import { useEffect, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { withListTrigger } from "@/lib/list-reads";
import { useConnectorArrival } from "@/hooks/providers/use-connector-arrival";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { ConnectorListing } from "./connector-list-model";
import { providersUsing } from "./mcp-servers-model";
import { ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useProvidersMcpList } from "@/hooks/providers/use-providers-mcp-list-query";
import { useHostClient } from "@/lib/host";
import { isServer, reachedServer, type ToolListQuery } from "./connector-reach";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";

interface ToolReadProps {
  readonly providerId: ProviderId;
  readonly polls: boolean;
  readonly onList?: (list: ToolListQuery) => void;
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
  const { onList } = props;
  useEffect(() => {
    onList?.(list);
  }, [onList, list]);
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

function isRelayAddress(url: string, serverId: string): boolean {
  try {
    return (
      new URL(url).pathname ===
      `/api/v3/mcp-relay/${encodeURIComponent(serverId)}`
    );
  } catch {
    return false;
  }
}

interface PageTools {
  readonly providers: readonly ProviderId[];
  readonly listings: readonly ConnectorListing[];
}

export function McpToolPolling(props: PageTools): ReactNode {
  return (
    <TeamViewingHostBinding unavailable={null}>
      <ViewingHostTools {...props} />
    </TeamViewingHostBinding>
  );
}

function ViewingHostTools(props: PageTools): ReactNode {
  const client = useHostClient();
  const hostId = useRequesterHostId(client);
  const version = useHostNegotiatedMethodVersion(client, "providers.list");
  const supported =
    version &&
    negotiatedVersionMeetsRequirement(
      version,
      ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
    );
  return (
    <PageReads
      key={hostId}
      {...props}
      arrivalHost={supported ? hostId : null}
    />
  );
}

function PageReads({
  listings,
  providers,
  arrivalHost,
}: PageTools & {
  readonly arrivalHost: string | null;
}): ReactNode {
  // A row may be listed by several providers or appear after the first
  // response. Keep the claims above the changing set of observers.
  const asked = useRef(new Set<string>());
  const queries = useQueryClient();
  const { mutate } = useConnectorArrival(arrivalHost);
  const targets = listings.flatMap((listing) => {
    const server =
      arrivalHost === null ? reachedServer(listing) : listing.server;
    if (!server?.item) return [];
    const using = providersUsing(server, providers);
    return [
      {
        server,
        serverName: server.item.key,
        using,
        polls: reachedServer(listing) !== null,
      },
    ];
  });
  return providers.map((providerId) => {
    const eligible = targets.filter((target) =>
      target.using.includes(providerId),
    );
    if (!eligible.length) return null;
    function onList(list: ToolListQuery) {
      if (!list.data || list.data.missingNativeList) return;
      const rows = new Map(list.data.servers.map((row) => [row.name, row]));
      let missing = false;
      for (const { server, serverName, using } of eligible) {
        if (asked.current.has(server.serverId)) continue;
        const row = rows.get(serverName);
        if (
          !row?.enabled ||
          (row.origin !== null && row.origin !== undefined)
        ) {
          missing = true;
          continue;
        }
        // Sign-in servers can be listed at their relay address.
        const relay =
          row.transport.type !== "stdio" &&
          isRelayAddress(row.transport.url, server.serverId);
        if (!relay && !isServer(row, server)) {
          missing = true;
          continue;
        }
        asked.current.add(server.serverId);
        mutate({ providerId, serverName, using });
      }
      // A warm list can predate the connector itself. Confirm its target
      // before asking for discovery by name.
      if (missing && !list.isFetchedAfterMount && list.fetchStatus === "idle")
        void withListTrigger(queries, "host-relay:page", () =>
          list.refetch({ cancelRefetch: false }),
        );
    }
    return (
      <ToolRead
        key={providerId}
        providerId={providerId}
        polls={eligible.some((target) => target.polls)}
        onList={arrivalHost === null ? undefined : onList}
      />
    );
  });
}
