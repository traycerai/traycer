import { useEffect, useRef, type ReactNode } from "react";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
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
  readonly onList?: (list: ToolListQuery) => void;
  readonly children?: (list: ToolListQuery | null) => ReactNode;
}

function ProviderToolRead(props: ToolReadProps): ReactNode {
  const arrival = useSupportsConnectorArrival();
  const { providerId, onList } = props;
  const list = useProvidersMcpList({
    providerId,
    scope: "global",
    workspaceRoot: null,
    account: arrival || providerId === "antigravity" ? "environment" : null,
    enabled: true,
    polls: props.polls,
  });
  useEffect(() => {
    onList?.(list);
  }, [onList, list]);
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

function matches(
  row: ProviderMcpServer | undefined,
  server: NonNullable<ConnectorListing["server"]>,
): boolean {
  if (!row?.enabled || row.origin) return false;
  // Sign-in servers can be listed at their relay address.
  return (
    isServer(row, server) ||
    (row.transport.type !== "stdio" &&
      isRelayAddress(row.transport.url, server.serverId))
  );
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

interface Claim {
  readonly id: string;
  readonly replacing: boolean;
  readonly confirmed: Set<ProviderId>;
  asked: boolean;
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
  const claims = useRef(new Map<string, Claim>());
  const { mutate } = useConnectorArrival(arrivalHost);
  const targets = listings.flatMap((listing) => {
    const server =
      arrivalHost === null ? reachedServer(listing) : listing.server;
    if (!server?.item) return [];
    const using = providersUsing(server, providers);
    if (!using.length) return [];
    // Tool switches change the item revision without replacing the server.
    const { serverId, updatedAt, url, command, args, env } = server;
    const id = JSON.stringify([serverId, updatedAt, url, command, args, env]);
    return [{ id, server, serverName: server.item.key, using }];
  });
  useEffect(() => {
    const active = new Set(targets.map(({ serverName }) => serverName));
    for (const name of claims.current.keys()) {
      if (!active.has(name)) claims.current.delete(name);
    }
  }, [targets]);
  return providers.map((providerId) => {
    const eligible = targets.filter((target) =>
      target.using.includes(providerId),
    );
    if (!eligible.length) return null;
    function onList(list: ToolListQuery) {
      const rows = new Map(list.data?.servers.map((row) => [row.name, row]));
      let confirm = false;
      for (const { id, server, serverName, using } of eligible) {
        let claim = claims.current.get(serverName);
        if (claim?.id !== id) {
          claim = {
            id,
            replacing: !!claim,
            confirmed: new Set(),
            asked: false,
          };
          claims.current.set(serverName, claim);
        }
        if (claim.asked) continue;
        // Only the host sees command arguments in its last listed target.
        // List a replacement before asking even if the executable matches.
        const checked = claim.confirmed.has(providerId);
        if (claim.replacing && list.fetchStatus !== "idle") continue;
        if (
          (!claim.replacing || checked) &&
          matches(rows.get(serverName), server)
        ) {
          claim.asked = true;
          mutate({ providerId, serverId: server.serverId, serverName, using });
          continue;
        }
        // A cached or in-flight list may predate this particular target,
        // even if the observer has been mounted for the whole visit.
        if (list.fetchStatus === "idle" && !checked) {
          claim.confirmed.add(providerId);
          confirm = true;
        }
      }
      if (confirm) void list.refetch({ cancelRefetch: false });
    }
    return (
      <ToolRead
        key={providerId}
        providerId={providerId}
        polls
        onList={arrivalHost === null ? undefined : onList}
      />
    );
  });
}
