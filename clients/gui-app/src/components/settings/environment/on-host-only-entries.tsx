import { useHostSelectionKey } from "@/components/settings/environment/configuration-source";
import type { ReactNode } from "react";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { ProviderNativeScope } from "@traycer/protocol/host/provider-native-schemas";
import { useHostQueriesWithResponseMap } from "@/hooks/host/use-host-queries";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { mapProvidersListToMcpServers } from "@/hooks/providers/native-response-map";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { nativeMcpListParams } from "@/lib/query-keys/providers-native-query-keys";
import type { McpScopeTarget } from "@/components/settings/panels/provider-mcp-scope-picker";
import { useProviderNativeScope } from "@/components/settings/panels/use-provider-native-scope";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { Button } from "@/components/ui/button";
import { providerDisplayName } from "@/lib/provider-ordering";
import { openHostSettings } from "@/stores/settings/hosts-page-store";
import { AddToConfigurationButton } from "./add-to-configuration-button";
import {
  onHostOnlyHeading,
  onHostOnlyServersLine,
  onHostOnlyServersLink,
  onHostScopePhrase,
} from "./mcp-skills-copy";
import { useConfigurationName } from "./mcp-servers-model";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";

/** One place on the viewing host a provider keeps entries by itself. */
interface HostPlace {
  readonly scope: ProviderNativeScope;
  /** The project or worktree; null for the provider's global settings. */
  readonly target: McpScopeTarget | null;
}

/** An entry a provider holds at one place, and only there. */
interface HostEntry {
  readonly name: string;
  readonly place: HostPlace;
}

/**
 * The provider's global settings, then each project and worktree this client
 * opened on the viewing host, as far as the provider lists MCP servers there.
 */
function useHostPlaces(providerId: ProviderId): readonly HostPlace[] {
  const scope = useTeamViewingHost();
  const catalog = useProvidersListForClient(scope.client, {
    enabled: scope.client !== null,
    subscribed: true,
  });
  const capabilities = catalog.data?.providers.find(
    (state) => state.providerId === providerId,
  )?.nativeCapabilities;
  const listScopes: readonly ProviderNativeScope[] = capabilities?.mcp
    ?.actionScopes.list ?? ["global"];
  const { targets } = useProviderNativeScope(listScopes);
  if (providerId === "antigravity") return [];
  const global: readonly HostPlace[] = listScopes.includes("global")
    ? [{ scope: "global", target: null }]
    : [];
  const projects: readonly HostPlace[] = listScopes.includes("project")
    ? targets.map((target) => ({ scope: "project", target }))
    : [];
  return [...global, ...projects];
}

function placeKey(place: HostPlace): string {
  return place.target === null ? "global" : place.target.path;
}

/**
 * The card under a provider's MCP tab: what the provider holds on the viewing
 * host by itself, with its location and an Add action. Drawn only when there
 * is something.
 */
function OnHostOnlyCard(props: {
  readonly providerId: ProviderId;
  readonly entries: readonly HostEntry[];
}): ReactNode {
  const scope = useTeamViewingHost();
  const name = useConfigurationName();
  const host = scope.viewingHost;
  if (host === null || props.entries.length === 0) return null;
  const heading = onHostOnlyHeading(
    hostNameFromLabel(host.hostLabel, host.hostId),
  );
  return (
    <section
      className="flex flex-col gap-2 rounded-lg border border-border/60 p-3"
      aria-label={heading}
    >
      <h3 className="text-ui-sm font-medium">{heading}</h3>
      <ul className="flex flex-col gap-2">
        {props.entries.map((entry) => (
          <li
            key={`${placeKey(entry.place)}:${entry.name}`}
            className="flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="truncate text-ui-sm">{entry.name}</div>
              <div className="truncate text-ui-xs text-muted-foreground">
                {onHostScopePhrase(entry.place.target)}
              </div>
            </div>
            <AddToConfigurationButton
              providerId={props.providerId}
              scope={entry.place.scope}
              workspaceRoot={entry.place.target?.path ?? null}
              name={entry.name}
              configurationName={name}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The servers this provider holds on the viewing host that are not the
 * configuration's. At global scope one whose name the configuration holds is
 * the configuration's own copy, so it is not listed.
 */
export function OnHostOnlyServers(props: {
  readonly providerId: ProviderId;
  readonly environmentNames: readonly string[];
}): ReactNode {
  const places = useHostPlaces(props.providerId);
  const entries = useHostQueriesWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    readonly string[],
    readonly HostEntry[]
  >({
    client: useHostClient(),
    cacheKeyIdentity: "on-host-mcp",
    requests: places.map((place) => ({
      method: "providers.list",
      params: nativeMcpListParams({
        providerId: props.providerId,
        scope: place.scope,
        workspaceRoot: place.target?.path ?? null,
      }),
    })),
    options: { staleTime: 30_000, poll: false },
    mapResponse: ({ response }) =>
      mapProvidersListToMcpServers({ response }).servers.map(
        (server) => server.name,
      ),
    combine: (results) =>
      results.flatMap((result, index) => {
        const place = places[index];
        return (result.data ?? [])
          .filter(
            (serverName) =>
              place.target !== null ||
              !props.environmentNames.includes(serverName),
          )
          .map((serverName) => ({ name: serverName, place }));
      }),
  });
  return <OnHostOnlyCard providerId={props.providerId} entries={entries} />;
}

/** The servers the providers hold by themselves, and the first that holds one. */
interface OnHostServerCount {
  readonly count: number;
  readonly providerId: ProviderId | null;
}

/**
 * The line under an empty MCP servers page: how many servers the providers
 * hold in their own global settings on this computer that are not the
 * configuration's, and the provider tab that lists them. Drawn only when the
 * viewing host is this window's own computer, and only when there is one.
 */
export function OnHostOnlyServersLine(props: {
  readonly providers: readonly ProviderId[];
  readonly environmentNames: readonly string[];
}): ReactNode {
  const scopeKey = useHostSelectionKey();
  const scope = useTeamViewingHost();
  const windowHostId = usePersonalHostScope().hostId;
  const name = useConfigurationName();
  const hostGlobalProviders = props.providers.filter(
    (providerId) => providerId !== "antigravity",
  );
  const found = useHostQueriesWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    readonly string[],
    OnHostServerCount
  >({
    client: useHostClient(),
    cacheKeyIdentity: "on-host-mcp-count",
    requests: hostGlobalProviders.map((providerId) => ({
      method: "providers.list",
      params: nativeMcpListParams({
        providerId,
        scope: "global",
        workspaceRoot: null,
      }),
    })),
    options: { staleTime: 30_000, poll: false },
    mapResponse: ({ response }) =>
      mapProvidersListToMcpServers({ response }).servers.map(
        (server) => server.name,
      ),
    combine: (results) => {
      const environmentNames = new Set(props.environmentNames);
      const own = results.map((result) =>
        (result.data ?? []).filter(
          (serverName) => !environmentNames.has(serverName),
        ),
      );
      const first = own.findIndex((serverNames) => serverNames.length > 0);
      return {
        count: new Set(own.flat()).size,
        providerId: first === -1 ? null : (hostGlobalProviders[first] ?? null),
      };
    },
  });
  const host = scope.viewingHost;
  if (
    host === null ||
    host.hostId !== windowHostId ||
    found.count === 0 ||
    found.providerId === null
  )
    return null;
  const providerId = found.providerId;
  return (
    <p className="text-ui-xs text-muted-foreground">
      {onHostOnlyServersLine(found.count, name)} ·{" "}
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        onClick={() => {
          openHostSettings({
            scopeKey,
            hostName: hostNameFromLabel(host.hostLabel, host.hostId),
            section: "providers",
            hostId: host.hostId,
            hostField: {
              providerId,
              segment: "connectors",
              environmentTab: null,
            },
          });
        }}
      >
        {onHostOnlyServersLink(found.count, providerDisplayName(providerId))}
      </Button>
    </p>
  );
}
