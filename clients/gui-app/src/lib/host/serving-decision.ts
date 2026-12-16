import { useCallback, useMemo, useSyncExternalStore } from "react";
import { environmentHostBindingSchema } from "@traycer/protocol/host/environment/contracts";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRouteOf,
  isTeamComputer,
  type HostServingDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { ServingPeer } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  getNegotiatedHostMethods,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  getNegotiatedStreamMethodVersions,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { movesQueryState } from "@/lib/query/subscribe-to-query-family";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * The serving decision every account-wide route reads: the selection
 * authority's serving peer, resolved against the live directory, with what
 * that peer negotiated and, for a team computer, the environment it serves.
 *
 * One reader for dispatch (`HostClient`, through the runtime's routing port)
 * and one hook for keys and gates, over the same three sources, so a
 * surface's key, its capability read and its call all name the same peer.
 */

/** The serving peer's host id: a computer's id, `POOL_HOST_ID`, or `null`. */
export function servingPeerHostIdOf(peer: ServingPeer | null): string | null {
  if (peer === null) return null;
  return peer.kind === "pool" ? POOL_HOST_ID : peer.hostId;
}

const environmentMethods = [
  "environment.binding.read",
  "environment.host.read",
];

/**
 * The environment a computer serves, from a binding answer this app already
 * holds: the pool's (`environment.binding.read`) or the computer's own
 * (`environment.host.read`). Read only for a team computer, which answers its
 * own environment's Guide and Skills and nothing else account-wide; `null`
 * until such an answer is cached, so those calls stay on the pool until then.
 */
function cachedServedEnvironmentId(hostId: string): string | null {
  for (const method of environmentMethods) {
    for (const query of queryClient.getQueryCache().findAll({
      predicate: (candidate) =>
        hostQueryKeys.matchesMethodOnAnyHost(candidate.queryKey, method),
    })) {
      const binding = environmentHostBindingSchema.safeParse(query.state.data);
      if (binding.success && binding.data.hostId === hostId) {
        return binding.data.environment.environmentId;
      }
    }
  }
  return null;
}

function decisionFor(
  peerHostId: string | null,
  findHostById: (hostId: string) => HostDirectoryEntry | null,
  environmentId: (hostId: string) => string | null,
): HostServingDecision {
  const servingPeer = peerHostId === null ? null : findHostById(peerHostId);
  if (servingPeer === null || peerHostId === POOL_HOST_ID) {
    return {
      servingPeer,
      servingPeerMethods: null,
      servingPeerEnvironmentId: null,
    };
  }
  return {
    servingPeer,
    servingPeerMethods: getNegotiatedHostMethods(servingPeer.hostId),
    servingPeerEnvironmentId: isTeamComputer(servingPeer)
      ? environmentId(servingPeer.hostId)
      : null,
  };
}

/** The decision as it stands now, for dispatch. */
export function readHostServingDecision(
  findHostById: (hostId: string) => HostDirectoryEntry | null,
): HostServingDecision {
  return decisionFor(
    servingPeerHostIdOf(useSelectionAuthorityStore.getState().servingPeer),
    findHostById,
    cachedServedEnvironmentId,
  );
}

/** The serving peer's host id, reactively. A primitive, so render-stable. */
export function useServingPeerHostId(): string | null {
  return useSelectionAuthorityStore((state) =>
    servingPeerHostIdOf(state.servingPeer),
  );
}

/**
 * The app is on Traycer cloud: the pool serves, whatever computer the
 * selection is still trying. The one predicate for "on the cloud"; a computer
 * that is picked but connecting does not make it false.
 */
export function useServedByCloud(): boolean {
  return useSelectionAuthorityStore(
    (state) => state.servingPeer?.kind === "pool",
  );
}

function subscribeEnvironment(onChange: () => void): () => void {
  // Observer options change on ordinary renders. Only the two families
  // cachedServedEnvironmentId reads can change the answer.
  return queryClient.getQueryCache().subscribe((event) => {
    if (!movesQueryState(event)) return;
    const queryKey: unknown = event.query.queryKey;
    if (
      Array.isArray(queryKey) &&
      environmentMethods.some((method) =>
        hostQueryKeys.matchesMethodOnAnyHost(queryKey, method),
      )
    ) {
      onChange();
    }
  });
}

function skipSubscription(): () => void {
  return () => undefined;
}

/**
 * Read only the manifests that can affect this RPC's answering peer. Pass
 * null for the full decision when resolving multiple methods or streams.
 * Both forms follow the serving peer and the team computer's environment.
 */
export function useHostServingDecision(
  findHostById: (hostId: string) => HostDirectoryEntry | null,
  method: string | null,
): HostServingDecision {
  const peerHostId = useServingPeerHostId();
  // Only account-wide RPCs can change answering peer on a handshake.
  // Stream families also check that the peer supports their unary methods.
  const route = method === null ? null : hostRpcRouteOf(method);
  const needsStreams = method === null || route === "account-wide-stream";
  const needsMethods = needsStreams || route === "account-wide";
  const methods = useSyncExternalStore(
    needsMethods ? subscribeNegotiatedManifests : skipSubscription,
    () =>
      !needsMethods || peerHostId === null || peerHostId === POOL_HOST_ID
        ? null
        : getNegotiatedHostMethods(peerHostId),
  );
  const streamMethods = useSyncExternalStore(
    needsStreams ? subscribeNegotiatedStreamVersions : skipSubscription,
    () =>
      !needsStreams || peerHostId === null
        ? null
        : getNegotiatedStreamMethodVersions(peerHostId),
  );
  const servingPeer = peerHostId === null ? null : findHostById(peerHostId);
  const teamPeerId =
    servingPeer !== null && isTeamComputer(servingPeer)
      ? servingPeer.hostId
      : null;
  const readEnvironment = useCallback(
    () => (teamPeerId === null ? null : cachedServedEnvironmentId(teamPeerId)),
    [teamPeerId],
  );
  const environmentId = useSyncExternalStore(
    teamPeerId === null ? skipSubscription : subscribeEnvironment,
    readEnvironment,
  );
  return useMemo(
    () => ({
      servingPeer,
      servingPeerMethods: methods,
      servingPeerStreamMethods: streamMethods,
      servingPeerEnvironmentId: environmentId,
    }),
    [environmentId, methods, servingPeer, streamMethods],
  );
}
