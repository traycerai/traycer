import { useLayoutEffect, useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  publishEnvironmentArmScope,
  unpublishEnvironmentArmScope,
  type EnvironmentArmMethod,
  type EnvironmentArmScope,
  type ChatDiscovery,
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
  // Apart from what the pool serves, which moves with its connection: a reader
  // that keys on these keeps its arms through that.
  const { environmentIds, environmentIdByTeamId } = useMemo(() => {
    const teams = (environmentData?.environments ?? []).filter(
      (environment) => environment.ownerKind === "organization",
    );
    return {
      environmentIds: teams.map((environment) => environment.environmentId),
      // An organization environment's `ownerId` is its team's id.
      environmentIdByTeamId: new Map(
        teams.map((environment) => [
          environment.ownerId,
          environment.environmentId,
        ]),
      ),
    };
  }, [environmentData]);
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
    if (graph !== "unsupported") {
      supported.add("environment.communicationGraph.subscribe");
    }
    return {
      poolHostId: pool.hostId,
      client,
      viewerId,
      environmentIds,
      environmentIdByTeamId,
      supported,
    };
  }, [
    authorized,
    chats,
    client,
    environmentIdByTeamId,
    environmentIds,
    graph,
    pool,
    terminals,
    viewerId,
  ]);
  const hasTeamEnvironment = environmentIds.length > 0;
  // A directory that failed to load cannot certify that there are no
  // team chats. Keep any authorized rows from a previous answer usable.
  const needsDirectory =
    authorized &&
    viewerId !== null &&
    (hasTeams || hasTeamEnvironment) &&
    chats !== "unsupported";
  let discovery: ChatDiscovery = "ready";
  if (needsDirectory && environments.isError) discovery = "failed";
  else if (
    needsDirectory &&
    (environmentData === undefined ||
      // A cached directory can arrive before the pool binds the viewer.
      (hasTeamEnvironment && (client === null || chats !== "supported")))
  )
    discovery =
      chats === "supported" &&
      environments.isFetching &&
      environments.failureCount === 0
        ? "directory"
        : "pending";
  const { graphPending, graphUnread } = graphDiscovery({
    isViewerKnown: viewerId !== null,
    hasTeams,
    hasTeamEnvironment,
    authorized,
    environments,
    scope,
  });
  useLayoutEffect(() => {
    publishEnvironmentArmScope(scope, discovery, graphPending, graphUnread);
  }, [scope, discovery, graphPending, graphUnread]);
  useLayoutEffect(() => unpublishEnvironmentArmScope, []);
  return null;
}

/**
 * What is known of which graph arms there are. Without a team environment there
 * is none, whatever becomes of the pool's connection. With one there is, and from
 * when its stream can be opened it says itself whether it delivers.
 */
function graphDiscovery(known: {
  readonly isViewerKnown: boolean;
  readonly hasTeams: boolean;
  readonly hasTeamEnvironment: boolean;
  readonly authorized: boolean;
  readonly environments: Pick<
    UseQueryResult,
    "data" | "isFetched" | "isFetching"
  >;
  readonly scope: EnvironmentArmScope | null;
}): { readonly graphPending: boolean; readonly graphUnread: boolean } {
  if (!known.isViewerKnown) return { graphPending: false, graphUnread: false };
  const { data, isFetched, isFetching } = known.environments;
  const graphUnread = known.hasTeams && data === undefined;
  // A list that has failed once names none until it is in: that it is asked for
  // again is no answer.
  const isListOnItsWay = !known.authorized || (isFetching && !isFetched);
  return {
    graphUnread,
    graphPending: graphUnread
      ? isListOnItsWay
      : known.hasTeamEnvironment && known.scope === null,
  };
}
