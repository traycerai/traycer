import { useEffect, useMemo, useState } from "react";
import {
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentHostReadQuery } from "@/hooks/environment/use-environment-host-read-query";
import { useEnvironmentStatusQuery } from "@/hooks/environment/use-environment-status-lifecycle";
import {
  hostEnvironmentBindingQueryKey,
  readsHostBindingsFromPool,
} from "@/hooks/environment/use-host-environment-bindings-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";

/**
 * A cache hit, a manual write and a cancelled refresh can all look successful.
 * Accept only a network answer to this read, after retiring any request for
 * the previous subject. A return to the same subject needs its own answer.
 */
export function useInventoryAnswer<Data>(
  key: QueryKey,
  query: UseQueryResult<Data> | null,
  subject: string | null,
): Data | null {
  const client = useQueryClient();
  const hash = client.defaultQueryOptions({ queryKey: key }).queryHash;
  const enabled = query?.isEnabled === true && subject !== null;
  const request = useMemo(
    () => (enabled ? { hash, subject } : null),
    [enabled, hash, subject],
  );
  const [answer, setAnswer] = useState<typeof request>(null);
  const refetch = query?.refetch;
  useEffect(() => {
    if (request === null || refetch === undefined) return;
    const cache = client.getQueryCache();
    void cache.get(request.hash)?.cancel({ revert: true });
    const unsubscribe = cache.subscribe((event) => {
      if (event.query.queryHash !== request.hash) return;
      if (event.type === "removed") setAnswer(null);
      if (event.type !== "updated") return;
      const { action } = event;
      if (action.type === "success") {
        setAnswer(action.manual === true ? null : request);
      } else if (action.type !== "fetch") {
        // Background polls share a current answer. Invalidation, failure
        // and cancellation revoke it until a real read succeeds again.
        setAnswer(null);
      }
    });
    void refetch();
    return unsubscribe;
  }, [client, refetch, request]);
  if (request === null || answer !== request || !query?.isSuccess) return null;
  const state = client.getQueryCache().get(hash)?.state;
  return state !== undefined &&
    !state.isInvalidated &&
    state.status === "success" &&
    state.data === query.data
    ? query.data
    : null;
}

function inventorySubject(
  scope: HostScope,
  requester: string | null,
  viewer: string,
): string | null {
  const { hostId, host } = scope;
  if (
    !hostId ||
    requester !== hostId ||
    host?.hostId !== hostId ||
    viewer.length === 0
  )
    return null;
  return JSON.stringify([
    viewer,
    hostId,
    host.kind,
    host.item?.owner,
    host.entry?.owner,
    host.sandbox?.summary?.environmentId,
  ]);
}

function bindingSubject(
  identity: string | null,
  status: EnvironmentStatusResponseV13 | null,
): string | null {
  if (
    status?.reachability !== "connected" ||
    status.stoppedAt !== null ||
    status.bindingGeneration === null ||
    status.principal === null
  )
    return null;
  return JSON.stringify([identity, status.principal, status.bindingGeneration]);
}

function matchesPlacement(
  host: HostScopeOption,
  status: EnvironmentStatusResponseV13 | null,
  binding: EnvironmentHostBinding,
  viewer: string,
): boolean {
  const { ownerKind, ownerId } = binding.environment;
  const team = ownerKind === "organization";
  if (
    binding.hostId !== host.hostId ||
    binding.explicit !== team ||
    team !== (status?.principal?.kind === "team") ||
    (!team && ownerId !== viewer)
  )
    return false;
  return registryAgrees(host, binding.environment);
}

function registryAgrees(
  host: HostScopeOption,
  { ownerKind, ownerId, environmentId }: EnvironmentHostBinding["environment"],
): boolean {
  const team = ownerKind === "organization";
  if (host.kind === "machine" && !team) return false;
  for (const owner of [host.item?.owner, host.entry?.owner]) {
    if (
      owner &&
      (owner.kind !== (team ? "team" : "user") || owner.id !== ownerId)
    )
      return false;
  }
  const summary = host.sandbox?.summary;
  return (
    !summary ||
    (summary.hostId === host.hostId && summary.environmentId === environmentId)
  );
}

/** Personal and unbound both answer explicit=false. The viewer's host list
 * must still confirm this placement before the inventory can be read. */
export function useOverviewInventoryBinding(
  scope: HostScope,
  usable: boolean,
): EnvironmentHostBinding | null {
  const { hostId, client, host } = scope;
  const viewer = useCloudChatViewerId();
  const requester = useRequesterHostId(client);
  const statusSupported = useHostMethodSupport(hostId, "environment.status");
  const bindingSupported = useHostMethodSupport(
    hostId,
    readsHostBindingsFromPool()
      ? "environment.binding.read"
      : "environment.host.read",
  );
  const identity =
    usable && statusSupported === true && bindingSupported === true
      ? inventorySubject(scope, requester, viewer)
      : null;
  const enabled = identity !== null;
  const placement = useEnvironmentHostReadQuery(client, hostId, enabled);
  const statusQuery = useEnvironmentStatusQuery(hostId, {
    client,
    options: { enabled },
  });
  const status = useInventoryAnswer(
    hostQueryKeys.method<HostRpcRegistry, "environment.status">(
      hostId ?? "",
      "environment.status",
      {},
    ),
    statusQuery,
    identity,
  );
  const binding = useInventoryAnswer(
    hostEnvironmentBindingQueryKey(hostId ?? "", viewer),
    placement.kind === "binding" ? placement.query : null,
    bindingSubject(identity, status),
  );
  if (
    !host ||
    !binding ||
    placement.kind !== "binding" ||
    placement.query.isFetching ||
    !matchesPlacement(host, status, binding, viewer)
  )
    return null;
  return binding;
}
