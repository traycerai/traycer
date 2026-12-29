import { useLayoutEffect, useMemo } from "react";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  publishEnvironmentArmScope,
  type EnvironmentArmMethod,
  type EnvironmentArmScope,
  type ChatDiscovery,
  type GraphArmsPending,
} from "@/hooks/environment/use-environment-arms";
import { useRoutedStreamClient } from "@/hooks/host/use-pool-tier";
import { useStreamMethodSupportFor } from "@/lib/host/stream-runtime-context";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Publishes where the environment arms are read, mounted once per app.
 * Nothing in a build without a server pool, so no surface that composes arm
 * rows reads the pool's client, the verdict or the environment list itself.
 */
export function EnvironmentArmScopeMount() {
  return readProcessHostRpcTierPlan().pool === null ? null : (
    <PoolEnvironmentArmScope />
  );
}

function PoolEnvironmentArmScope(): null {
  const pool = readProcessHostRpcTierPlan().pool;
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const viewerId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const hasTeams = useAuthStore((state) => state.shareableTeams.length > 0);
  // The three arms share one route (`pool-only`), so one routed client
  // carries all of them.
  const client = useRoutedStreamClient(
    "environment.chats.subscribe",
    null,
    null,
    { userId: viewerId, computerScope: "app-serving-peer" },
  ).client;
  const chats = useStreamMethodSupportFor(
    client,
    "environment.chats.subscribe",
  );
  const terminals = useStreamMethodSupportFor(
    client,
    "environment.plainTerminals.subscribe",
  );
  const graph = useStreamMethodSupportFor(
    client,
    "environment.communicationGraph.subscribe",
  );
  const environments = useEnvironmentListQuery(authorized);
  const environmentData = environments.data;
  const teams = useMemo(
    () =>
      (environmentData?.environments ?? []).filter(
        (environment) => environment.ownerKind === "organization",
      ),
    [environmentData],
  );
  const environmentIds = useMemo(
    () => teams.map((environment) => environment.environmentId),
    [teams],
  );
  const scope = useMemo(() => {
    if (
      pool === null ||
      !authorized ||
      viewerId === null ||
      client === null ||
      environmentIds.length === 0
    ) {
      return null;
    }
    const supported = new Set<EnvironmentArmMethod>();
    if (chats === "supported") supported.add("environment.chats.subscribe");
    if (terminals === "supported") {
      supported.add("environment.plainTerminals.subscribe");
    }
    // Unknown while the pool's connection is made anew: its arms go on then.
    if (graph !== "unsupported") {
      supported.add("environment.communicationGraph.subscribe");
    }
    return {
      poolHostId: pool.hostId,
      client,
      viewerId,
      environmentIds,
      // An organization environment's `ownerId` is its team's id.
      environmentIdByTeamId: new Map(
        teams.map((environment) => [
          environment.ownerId,
          environment.environmentId,
        ]),
      ),
      supported,
    };
  }, [
    authorized,
    chats,
    client,
    environmentIds,
    graph,
    pool,
    teams,
    terminals,
    viewerId,
  ]);
  // A directory that failed to load cannot certify that there are no
  // team chats. Keep any authorized rows from a previous answer usable.
  const needsDirectory =
    authorized &&
    viewerId !== null &&
    (hasTeams || teams.length > 0) &&
    chats !== "unsupported";
  let discovery: ChatDiscovery = "ready";
  if (needsDirectory && environments.isError) discovery = "failed";
  else if (
    needsDirectory &&
    (environmentData === undefined ||
      // A cached directory can arrive before the pool binds the viewer.
      (teams.length > 0 && (client === null || chats !== "supported")))
  )
    discovery =
      chats === "supported" &&
      environments.isFetching &&
      environments.failureCount === 0
        ? "directory"
        : "pending";
  const graphPending = isGraphPending({
    viewerId,
    areTeamsRead: environmentData !== undefined,
    hasListFailed: environments.isError,
    hasTeams,
    teamEnvironments: teams.length,
    scope,
    graph,
  });
  useLayoutEffect(() => {
    publishEnvironmentArmScope(scope, discovery, graphPending);
  }, [scope, discovery, graphPending]);
  useLayoutEffect(
    () => () => publishEnvironmentArmScope(null, "ready", false),
    [],
  );
  return null;
}

/**
 * Whether there may be a graph arm that cannot say so itself yet. Without a team
 * environment there is none, whatever becomes of the pool's connection. With one
 * there is, until the pool says that it serves it; from then on each arm says
 * itself whether it delivers or was refused.
 */
function isGraphPending(known: {
  readonly viewerId: string | null;
  readonly hasTeams: boolean;
  readonly areTeamsRead: boolean;
  readonly hasListFailed: boolean;
  readonly teamEnvironments: number;
  readonly scope: EnvironmentArmScope | null;
  readonly graph: StreamMethodSupport | null;
}): GraphArmsPending {
  if (known.viewerId === null) return false;
  if (known.hasTeams && !known.areTeamsRead) {
    return known.hasListFailed ? "failed" : true;
  }
  const canOpen = known.scope !== null && known.graph !== "unknown";
  return known.teamEnvironments > 0 && !canOpen;
}
