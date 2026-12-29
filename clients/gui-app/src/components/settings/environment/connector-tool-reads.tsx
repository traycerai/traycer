import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import {
  useConnectorArrival,
  useSupportsConnectorArrival,
} from "@/hooks/providers/use-connector-arrival";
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
  readonly onList?: (list: ToolListQuery, earlier: boolean) => void;
  readonly children?: (list: ToolListQuery | null) => ReactNode;
}

function ProviderToolRead(props: ToolReadProps): ReactNode {
  const arrival = useSupportsConnectorArrival();
  const client = useHostClient();
  const queries = useQueryClient();
  const { providerId, onList } = props;
  // The observer counts a pre-existing request as fetched after mount when
  // it settles. Remember it before subscribing, including a data-less read.
  const [earlier] = useState(() => {
    if (!onList) return false;
    const queryKey = providersNativeQueryKeys.mcpList(
      client.getActiveHostId(),
      {
        providerId,
        scope: "global",
        workspaceRoot: null,
        account: "environment",
      },
    );
    const query = queries.getQueryCache().find({ queryKey, exact: true });
    return (
      query?.state.fetchStatus === "fetching" && query.promise !== undefined
    );
  });
  const list = useProvidersMcpList({
    providerId,
    scope: "global",
    workspaceRoot: null,
    account: arrival || providerId === "antigravity" ? "environment" : null,
    enabled: true,
    polls: props.polls,
  });
  useEffect(() => {
    onList?.(list, earlier);
  }, [onList, list, earlier]);
  return props.children?.(list) ?? null;
}

function AntigravityToolRead(props: ToolReadProps): ReactNode {
  const version = useHostNegotiatedMethodVersion(
    useHostClient(),
    "providers.list",
  );
  // A disabled query can still expose data cached before a host change.
  return version &&
    negotiatedVersionMeetsRequirement(
      version,
      ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
    ) ? (
    <ProviderToolRead {...props} />
  ) : (
    props.children?.(null)
  );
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
  const supported = useSupportsConnectorArrival();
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
  const confirmed = useRef(new Set<ProviderId>());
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
    function onList(list: ToolListQuery, earlier: boolean) {
      const rows = new Map(list.data?.servers.map((row) => [row.name, row]));
      let missing = false;
      for (const { server, serverName, using } of eligible) {
        if (asked.current.has(server.serverId)) continue;
        const row = rows.get(serverName);
        if (!row?.enabled || row.origin) {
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
      // A warm or pre-arrival answer may predate the connector. Confirm
      // once after settlement, even when the first read failed without data.
      if (
        missing &&
        list.fetchStatus === "idle" &&
        (earlier || list.isError || !list.isFetchedAfterMount) &&
        !confirmed.current.has(providerId)
      ) {
        confirmed.current.add(providerId);
        void list.refetch({ cancelRefetch: false });
      }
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
