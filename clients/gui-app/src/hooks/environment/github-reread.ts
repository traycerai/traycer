import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { HostNotificationsCloudFeedRowV116 } from "@traycer/protocol/host/notifications/contracts";
import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import { environmentQueryKeys } from "@/lib/query-keys";
import { invalidateConfigurationReads } from "./environment-host-list-key";
import {
  connectorServicesScopeKey,
  rereadConnectorServicesOnNews,
} from "./use-connector-services";
import { invalidateBotConnectorSettings } from "./use-direct-connector-action";

interface GithubReadScope {
  readonly client: QueryClient;
  readonly environmentId: string;
  readonly viewerId: string;
}

async function reread(client: QueryClient, scope: QueryFilters): Promise<void> {
  await client.cancelQueries(scope);
  await client.invalidateQueries(scope);
}

function rereadGithubTools({ client, environmentId }: GithubReadScope): void {
  invalidateConfigurationReads(client, environmentId, [
    "environment.configuration.mcpServers.list",
    "environment.configuration.items",
  ]);
}

/** Reads again everything that rests on GitHub's row, but not the row. */
export function rereadBesideGithub(scope: GithubReadScope): void {
  const { client, environmentId, viewerId } = scope;
  rereadGithubTools(scope);
  void invalidateBotConnectorSettings(client);
  void reread(client, { queryKey: ["auth", "sandbox-grants"] });
  void reread(client, {
    queryKey: environmentQueryKeys.githubAccounts(environmentId, viewerId),
  });
}

/** Reads GitHub's row again, and with `changed` everything that rests on it. */
export async function rereadGithub(
  scope: GithubReadScope,
  changed: boolean,
): Promise<void> {
  if (changed) rereadBesideGithub(scope);
  else rereadGithubTools(scope);
  await reread(scope.client, {
    queryKey: connectorServicesScopeKey(scope.environmentId, scope.viewerId),
  });
}

/** Reads GitHub again where these notices say that a request to an owner ended. */
export function rereadEndedGithubRequests(
  client: QueryClient,
  viewerId: string,
  notices: readonly HostNotificationsCloudFeedRowV116[],
): void {
  const ended = notices.flatMap(({ entry }) => {
    const payload = knownFeedPayload(entry);
    return payload?.kind === "connector_request_ended"
      ? [payload.environmentId]
      : [];
  });
  for (const environmentId of new Set(ended))
    // The read of the row can add an account's tools, so they are read after it.
    void rereadConnectorServicesOnNews(client, environmentId, viewerId).then(
      () => rereadBesideGithub({ client, environmentId, viewerId }),
    );
}
