import { useEffect, useMemo, useState } from "react";
import {
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  generationsAgree,
  type HostOwnership,
} from "@traycer-clients/shared/host-client/host-ownership";
import { isSandboxHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
import {
  configurationOf,
  type ConfigurationPick,
} from "@/lib/settings-environment-pages";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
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
  const namesRead = hostQueryKeys.matchesMethodOnAnyHost(
    key,
    "environment.secrets.list",
  );
  const request = useMemo(
    () =>
      enabled
        ? {
            hash,
            subject,
            // Only work already in the cache before this visit can belong to an
            // earlier subject. The mounted observer starts its own cold fetch.
            previous: namesRead
              ? client.getQueryCache().get(hash)?.promise
              : undefined,
          }
        : null,
    [client, enabled, hash, namesRead, subject],
  );
  const [answer, setAnswer] = useState<typeof request>(null);
  const [cancelled, setCancelled] = useState<typeof request>(null);
  const bindingRead =
    hostQueryKeys.matchesMethodOnAnyHost(key, "environment.host.read") ||
    hostQueryKeys.matchesMethodOnAnyHost(key, "environment.binding.read");
  const refetch = query?.refetch;
  useEffect(() => {
    if (request === null || refetch === undefined) return;
    const cache = client.getQueryCache();
    const entry = cache.get(request.hash);
    if (
      !namesRead ||
      (request.previous !== undefined && request.previous === entry?.promise)
    )
      void entry?.cancel({ revert: true });
    let recovered = false;
    const unsubscribe = cache.subscribe((event) => {
      if (event.query.queryHash !== request.hash) return;
      if (event.type === "removed") setAnswer(null);
      if (event.type !== "updated") return;
      const { action } = event;
      if (action.type === "success") {
        if (!action.manual) {
          recovered = false;
          setCancelled(null);
        }
        setAnswer(action.manual === true ? null : request);
      } else if (action.type !== "fetch") {
        // Background polls share a current answer. Invalidation, failure
        // and cancellation revoke it until a real read succeeds again.
        setAnswer(null);
        // A cancelled fetch reverts the entry to idle, possibly with the
        // previous data. Binding reads have no poll to replace that answer.
        if (
          bindingRead &&
          !recovered &&
          action.type === "setState" &&
          action.state.fetchStatus === "idle"
        ) {
          recovered = true;
          setCancelled(request);
        }
      }
    });
    void refetch({ cancelRefetch: !namesRead });
    return unsubscribe;
  }, [bindingRead, client, namesRead, refetch, request]);
  useEffect(() => {
    if (cancelled === null || cancelled !== request || !refetch) return;
    void refetch({ cancelRefetch: false });
  }, [cancelled, request, refetch]);
  if (request === null || answer !== request || !query?.isSuccess) return null;
  const state = client.getQueryCache().get(hash)?.state;
  return state !== undefined &&
    !state.isInvalidated &&
    state.status === "success" &&
    state.data === query.data
    ? query.data
    : null;
}

interface InventoryAuthority {
  readonly viewer: string;
  readonly pick: ConfigurationPick;
  readonly local: HostOwnership | null;
}

/** A missing sandbox summary says nothing about the kind of host. */
function isInventoryComputer(host: HostScopeOption | null): boolean {
  return (
    host !== null &&
    (host.kind === "personal" || host.kind === "machine") &&
    host.item?.hostId === host.hostId &&
    host.item.kind === host.kind &&
    host.sandbox === null &&
    (host.entry === null || !isSandboxHostDirectoryEntry(host.entry))
  );
}

/** The local owner can advance before either registry or guest status. */
function useInventoryAuthority(
  scope: HostScope,
  usable: boolean,
): InventoryAuthority | null {
  const viewer = useCloudChatViewerId();
  const pick = configurationOf(useEnvironmentPick());
  const local = scope.host?.isLocalMachine === true;
  const ownership = useHostOwnership(scope.hostId, usable && local);
  if (!usable || viewer.length === 0 || !pick) return null;
  if (!local) return { viewer, pick, local: null };
  if (
    !ownership.isEnabled ||
    !ownership.isSuccess ||
    ownership.isFetching ||
    ownership.data.hostId !== scope.hostId ||
    ownership.data.kind !== scope.host.kind
  )
    return null;
  return { viewer, pick, local: ownership.data };
}

function inventorySubject(
  scope: HostScope,
  requester: string | null,
  authority: InventoryAuthority | null,
): string | null {
  const { hostId, host } = scope;
  if (!hostId || requester !== hostId || host?.hostId !== hostId || !authority)
    return null;
  return JSON.stringify([
    authority,
    hostId,
    host.kind,
    host.item?.owner,
    host.entry?.owner,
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

function selectedEnvironment(
  { viewer, pick, local }: InventoryAuthority,
  binding: EnvironmentHostBinding,
): boolean {
  const { environment } = binding;
  if (pick.kind === "team") {
    if (
      environment.ownerKind !== "organization" ||
      environment.environmentId !== pick.environmentId
    )
      return false;
  } else if (
    environment.ownerKind !== "user" ||
    environment.ownerId !== viewer
  ) {
    return false;
  }
  if (local === null) return true;
  // The pooled and older host contracts omit the sharing generation.
  const generation =
    "sharingGeneration" in binding &&
    typeof binding.sharingGeneration === "number"
      ? binding.sharingGeneration
      : null;
  return (
    local.owner.id === environment.ownerId &&
    (local.owner.kind === "team") ===
      (environment.ownerKind === "organization") &&
    (local.environmentId === null ||
      local.environmentId === environment.environmentId) &&
    generationsAgree(local.sharingGeneration, generation)
  );
}

function matchesPlacement(
  host: HostScopeOption,
  status: EnvironmentStatusResponseV13 | null,
  binding: EnvironmentHostBinding,
  authority: InventoryAuthority,
): boolean {
  const team = binding.environment.ownerKind === "organization";
  if (
    binding.hostId !== host.hostId ||
    binding.explicit !== team ||
    team !== (status?.principal?.kind === "team") ||
    !selectedEnvironment(authority, binding)
  )
    return false;
  return registryAgrees(host, binding.environment);
}

function registryAgrees(
  host: HostScopeOption,
  { ownerKind, ownerId }: EnvironmentHostBinding["environment"],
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
  return true;
}

/** Personal and unbound both answer explicit=false. The viewer's host list
 * must still confirm this placement before the inventory can be read. */
export function useOverviewInventoryBinding(
  scope: HostScope,
  usable: boolean,
): EnvironmentHostBinding | null {
  const { hostId, client, host } = scope;
  const authority = useInventoryAuthority(
    scope,
    usable && isInventoryComputer(host),
  );
  const requester = useRequesterHostId(client);
  const statusSupported = useHostMethodSupport(hostId, "environment.status");
  const bindingSupported = useHostMethodSupport(
    hostId,
    readsHostBindingsFromPool()
      ? "environment.binding.read"
      : "environment.host.read",
  );
  const identity =
    statusSupported === true && bindingSupported === true
      ? inventorySubject(scope, requester, authority)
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
    hostEnvironmentBindingQueryKey(hostId ?? "", authority?.viewer ?? ""),
    placement.kind === "binding" ? placement.query : null,
    bindingSubject(identity, status),
  );
  if (
    !host ||
    !binding ||
    placement.kind !== "binding" ||
    placement.query.isFetching ||
    !authority ||
    !matchesPlacement(host, status, binding, authority)
  )
    return null;
  return binding;
}
