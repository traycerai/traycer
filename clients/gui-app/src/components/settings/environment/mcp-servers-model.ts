import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import type { EnvironmentMcpServer } from "@/hooks/environment/team/use-mcp-servers";
import { teamConnectorsUrl } from "@/components/settings/members/dashboard-urls";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  ORDERED_PROVIDERS,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  useConfigurationIsPersonal,
  useConfigurationSource,
} from "./configuration-source";
import { usePickedTeamLabel } from "./team-pick-label";

/** "Personal" or the team's name. Null for a team whose name isn't known. */
export function useKnownConfigurationName(): string | null {
  const source = useConfigurationSource();
  const personal = useConfigurationIsPersonal();
  const team = usePickedTeamLabel(
    source.kind === "pool" ? source.environmentId : "",
  );
  return personal ? "Personal" : team;
}

/** The team's Connectors page on the dashboard, where it has one. */
export function useTeamConnectorsUrl(): string | null {
  const host = useRunnerHostOrNull();
  const personal = useConfigurationIsPersonal();
  const team = useKnownConfigurationName();
  return host === null || personal || team === null
    ? null
    : teamConnectorsUrl(host.signInUrl, team);
}

/** The configuration's name in a sentence. */
export function useConfigurationName(): string {
  return useKnownConfigurationName() ?? "this team";
}

/**
 * The providers on the viewing host that take MCP servers, in rail order;
 * every provider when no host answers, and then none in `known`.
 */
export function useMcpProviders(): {
  readonly providers: readonly ProviderId[];
  readonly known: readonly ProviderId[];
} {
  const scope = useTeamViewingHost();
  const catalog = useProvidersListForClient(scope.client, {
    enabled: scope.client !== null,
    subscribed: true,
  });
  const capable = catalog.data?.providers
    .filter((state) => state.nativeCapabilities.mcp !== null)
    .map((state) => state.providerId);
  const providers = ORDERED_PROVIDERS.map(
    (provider) => provider.providerId,
  ).filter((id) => capable === undefined || capable.includes(id));
  return { providers, known: capable === undefined ? [] : providers };
}

/** Prefer providers with tool switches. Antigravity can list the shared
 * environment tools read-only when nobody else uses this server. */
export function providersUsing(
  server: EnvironmentMcpServer,
  providers: readonly ProviderId[],
): readonly ProviderId[] {
  const item = server.item;
  if (item === null) return [];
  const enabled = providers.filter(
    (id) => !item.offFor.includes(providerIdToGuiHarnessId(id)),
  );
  return enabled.length > 1
    ? enabled.filter((id) => id !== "antigravity")
    : enabled;
}

export type McpToolToggles = { [harness: string]: { [tool: string]: boolean } };

/** An item value as hosts take it: `offFor` only when it names someone. */
export function mcpItemValue(
  server: EnvironmentMcpServer,
  toolToggles: McpToolToggles,
  offFor: readonly string[],
):
  | { mcpServerId: string; toolToggles: McpToolToggles }
  | { mcpServerId: string; toolToggles: McpToolToggles; offFor: string[] } {
  return offFor.length === 0
    ? { mcpServerId: server.serverId, toolToggles }
    : { mcpServerId: server.serverId, toolToggles, offFor: [...offFor] };
}
