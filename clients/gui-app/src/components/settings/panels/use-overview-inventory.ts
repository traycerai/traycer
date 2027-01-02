import { afterPlacement } from "@/lib/query/placement-read";
import { useEffect, useMemo, useRef, useState } from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useRemoteSessionPollReadiness } from "@/hooks/agent/use-host-reachability";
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
import {
  useEnvironmentHostReadQuery,
  type EnvironmentHostRead,
} from "@/hooks/environment/use-environment-host-read-query";
import { useEnvironmentStatusQuery } from "@/hooks/environment/use-environment-status-lifecycle";
import {
  hostEnvironmentBindingQueryKey,
  readsHostBindingsFromPool,
} from "@/hooks/environment/use-host-environment-bindings-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";

/**
 * A cache hit, a manual write and a cancelled refresh can all look successful.
 * Accept only a network answer to this read, after retiring any request for
 * the previous subject. A return to the same subject needs its own answer.
 */
export function useInventoryAnswer<Data>(
  key: QueryKey,
  query: UseQueryResult<Data> | null,
  subject: string | null,
): {
  data: Data;
  answeredAt: number;
  version: number;
  isCurrent: () => boolean;
} | null {
  const client = useQueryClient();
  const hash = client.defaultQueryOptions({ queryKey: key }).queryHash;
  const cloudRead =
    hostQueryKeys.matchesMethodOnAnyHost(key, "environment.secrets.list") ||
    hostQueryKeys.matchesMethodOnAnyHost(key, "environment.host.list");
  return useInventoryEntry(
    hash,
    query,
    subject,
    cloudRead ? "cloud" : "status",
  );
}

// The same computer and viewer can move from a pool answer to a personal
// computer's answer. Follow the exact cache entry selected by the observer.
export function useBindingAnswer(
  query: Extract<EnvironmentHostRead, { kind: "binding" }>["query"] | null,
  subject: string | null,
  hostId: string | null,
  viewerId: string | null,
) {
  const client = useQueryClient();
  const hash = query?.entryHash ?? "";
  const answer = useInventoryEntry(hash, query, subject, "binding");
  if (answer === null || hostId === null || viewerId === null) return null;
  return {
    ...answer,
    // A new serving computer can take over in layout, before the effect that
    // accepts a move runs. The old computer's cache entry can still be valid.
    isCurrent: () => {
      const queryKey = hostEnvironmentBindingQueryKey(hostId, viewerId);
      return (
        answer.isCurrent() &&
        client.defaultQueryOptions({ queryKey }).queryHash === hash
      );
    },
  };
}

function useInventoryEntry<Data>(
  hash: string,
  query: UseQueryResult<Data> | null,
  subject: string | null,
  kind: "binding" | "cloud" | "status",
) {
  const client = useQueryClient();
  const enabled = query?.isEnabled === true && subject !== null;
  const cloudRead = kind === "cloud";
  const request = useMemo(
    () =>
      enabled
        ? {
            hash,
            subject,
            // Only work already in the cache before this visit can belong to an
            // earlier subject. The mounted observer starts its own cold fetch.
            previous: cloudRead
              ? client.getQueryCache().get(hash)?.promise
              : undefined,
          }
        : null,
    [client, enabled, hash, cloudRead, subject],
  );
  const [answer, setAnswer] = useState<{
    request: typeof request;
    version: number;
    answeredAt: number;
    valid: () => boolean;
  } | null>(null);
  const [cancelled, setCancelled] = useState<typeof request>(null);
  const bindingRead = kind === "binding";
  const refetch = query?.refetch;
  useEffect(() => {
    if (request === null || refetch === undefined) return;
    const cache = client.getQueryCache();
    const { hash: requestHash } = request;
    const entry = cache.get(requestHash);
    const retire =
      !cloudRead ||
      (request.previous !== undefined && request.previous === entry?.promise);
    let listening = false;
    let disposed = false;
    let recovered = false;
    // The cache can refetch a dependent query in the very same turn as
    // invalidation, before React has unmounted the previous observer.
    let active: number | null = null;
    function revoke(): void {
      active = null;
      setAnswer(null);
    }
    function accept(count: number): void {
      recovered = false;
      setCancelled(null);
      active ??= count;
      const version = active;
      setAnswer({
        request,
        answeredAt: Date.now(),
        version,
        valid: () => active === version && cache.get(requestHash) === entry,
      });
    }
    const unsubscribe = cache.subscribe((event) => {
      // A retired entry can be collected after a new visit has reused its key.
      if (!listening || event.query !== entry) return;
      if (event.type === "removed") revoke();
      if (event.type !== "updated") return;
      const { action } = event;
      if (action.type === "success") {
        if (action.manual) revoke();
        else accept(event.query.state.dataUpdateCount);
      } else if (action.type !== "fetch") {
        // Background polls share a current answer. Invalidation, failure
        // and cancellation revoke it until a real read succeeds again.
        revoke();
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
    const start = (): void => {
      if (disposed) return;
      listening = true;
      void refetch({ cancelRefetch: !cloudRead });
    };
    // A request can already have resolved while its cache still says fetching.
    // Let that completion drain before accepting answers for the new subject.
    if (retire) void afterPlacement(entry, start);
    else start();
    return () => {
      disposed = true;
      active = null;
      unsubscribe();
    };
  }, [bindingRead, client, cloudRead, refetch, request]);
  useEffect(() => {
    if (cancelled === null || cancelled !== request || !refetch) return;
    void refetch({ cancelRefetch: false });
  }, [cancelled, request, refetch]);
  if (request === null || answer?.request !== request || !query?.isSuccess)
    return null;
  const isCurrent = () => {
    const state = client.getQueryCache().get(hash)?.state;
    return (
      answer.valid() &&
      state !== undefined &&
      !state.isInvalidated &&
      state.status === "success" &&
      state.data === query.data
    );
  };
  return isCurrent()
    ? {
        data: query.data,
        answeredAt: answer.answeredAt,
        version: answer.version,
        isCurrent,
      }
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

interface InventoryAccess {
  readonly authority: InventoryAuthority | null;
  readonly ownership: UseQueryResult<HostOwnership> | null;
}

/** The local owner can advance before either registry or guest status. */
function useInventoryAuthority(
  scope: HostScope,
  usable: boolean,
): InventoryAccess {
  const viewer = useCloudChatViewerId();
  const pick = configurationOf(useEnvironmentPick());
  const local = scope.host?.isLocalMachine === true;
  const ownership = useHostOwnership(scope.hostId, usable && local);
  if (!usable || viewer.length === 0 || !pick)
    return { authority: null, ownership: null };
  if (!local)
    return { authority: { viewer, pick, local: null }, ownership: null };
  if (
    !ownership.isEnabled ||
    !ownership.isSuccess ||
    ownership.isFetching ||
    ownership.data.hostId !== scope.hostId ||
    ownership.data.kind !== scope.host.kind
  )
    return { authority: null, ownership };
  return { authority: { viewer, pick, local: ownership.data }, ownership };
}

function useInventorySubject(
  scope: HostScope,
  authority: InventoryAuthority | null,
): string | null {
  const { hostId, host, client } = scope;
  const requester = useRequesterHostId(client);
  const statusSupported = useHostMethodSupport(hostId, "environment.status");
  const bindingSupported = useHostMethodSupport(
    hostId,
    readsHostBindingsFromPool()
      ? "environment.binding.read"
      : "environment.host.read",
  );
  if (
    statusSupported !== true ||
    bindingSupported !== true ||
    !hostId ||
    requester !== hostId ||
    host?.hostId !== hostId ||
    !authority
  )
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
  status: EnvironmentStatusResponseV14 | null,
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

// The pooled and older host contracts omit the sharing generation.
function sharingGenerationOf(binding: EnvironmentHostBinding): number | null {
  return "sharingGeneration" in binding &&
    typeof binding.sharingGeneration === "number"
    ? binding.sharingGeneration
    : null;
}

function selectedEnvironment(
  { viewer, pick, local }: InventoryAuthority,
  binding: EnvironmentHostBinding,
): boolean {
  const { environment } = binding;
  if (
    pick.environmentId !== undefined &&
    environment.environmentId !== pick.environmentId
  )
    return false;
  if (pick.kind === "team") {
    if (environment.ownerKind !== "organization") return false;
  } else if (
    environment.ownerKind !== "user" ||
    environment.ownerId !== viewer
  ) {
    return false;
  }
  if (local === null) return true;
  return (
    local.owner.id === environment.ownerId &&
    (local.owner.kind === "team") ===
      (environment.ownerKind === "organization") &&
    (local.environmentId === null ||
      local.environmentId === environment.environmentId) &&
    generationsAgree(local.sharingGeneration, sharingGenerationOf(binding))
  );
}

function matchesPlacement(
  host: HostScopeOption,
  status: EnvironmentStatusResponseV14 | null,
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

function retryRead(
  query: UseQueryResult | null,
  behind: boolean,
): (() => void) | null {
  if (
    !query?.isEnabled ||
    query.fetchStatus !== "idle" ||
    (!query.isError && !behind)
  )
    return null;
  return () => {
    void query.refetch({ cancelRefetch: false });
  };
}

function laggingRead(
  authority: InventoryAuthority | null,
  binding: EnvironmentHostBinding | null,
): "binding" | "ownership" | null {
  const local = authority?.local;
  if (!local || !binding || local.hostId !== binding.hostId) return null;
  const generation = sharingGenerationOf(binding);
  if (
    generation === null ||
    local.sharingGeneration === null ||
    generation === local.sharingGeneration
  )
    return null;
  return generation > local.sharingGeneration ? "ownership" : "binding";
}

function useInventoryRetry(
  { authority, ownership }: InventoryAccess,
  placement: EnvironmentHostRead,
  subject: string | null,
  binding: EnvironmentHostBinding | null,
): (() => void) | null {
  const query =
    placement.kind === "binding" && subject !== null ? placement.query : null;
  const behind = laggingRead(
    authority,
    query?.fetchStatus === "idle" ? binding : null,
  );
  // Ownership arriving first already changes the binding subject. In the other
  // direction a move can leave a successful but older ownership answer cached.
  // Keep the attempt across the temporary loss of authority during refetch.
  const target =
    behind === "ownership" && binding
      ? JSON.stringify([
          authority?.viewer,
          binding.hostId,
          sharingGenerationOf(binding),
        ])
      : null;
  const attempted = useRef<string | null>(null);
  const [completed, setCompleted] = useState<string | null>(null);
  const refetch = ownership?.refetch;
  useEffect(() => {
    if (target === null || !refetch || attempted.current === target) return;
    attempted.current = target;
    void refetch({ cancelRefetch: false }).then(() => {
      if (attempted.current === target) setCompleted(target);
    });
  }, [target, refetch]);
  if (target !== null && target !== completed) return null;
  return (
    retryRead(ownership, behind === "ownership") ??
    retryRead(query, behind === "binding")
  );
}

/**
 * Whether this computer's own placement read was lost with its connection
 * (a restart, which a committed move expects) and the connection has not come
 * back: the page waits for the computer rather than offering a retry against
 * nothing. The read is asked again once per return of the connection; a
 * second failure on the same connection, and any failure the computer
 * answered, stay for Retry.
 */
function useLostPlacementWait(
  scope: HostScope,
  query: UseQueryResult | null,
): boolean {
  const { hostId } = scope;
  const lease = useHostLease(hostId)?.status === "ready";
  const sessionReady = useRemoteSessionPollReadiness(hostId ?? "");
  const connected = scope.host?.connectable === true && lease && sessionReady;
  const lost =
    query?.isError === true &&
    query.error instanceof HostRpcError &&
    isHostTransportFailure(query.error);
  const seen = useRef({ hostId, connected, epoch: 0, reread: -1 });
  const refetch = query?.refetch;
  useEffect(() => {
    const previous = seen.current;
    const sameHost = previous.hostId === hostId;
    const returned = sameHost && connected && !previous.connected;
    const epoch = sameHost ? previous.epoch + (returned ? 1 : 0) : 0;
    const reread = sameHost && epoch === previous.epoch ? previous.reread : -1;
    seen.current = { hostId, connected, epoch, reread };
    if (!lost || !connected || epoch === 0 || reread === epoch) return;
    if (refetch === undefined) return;
    seen.current = { ...seen.current, reread: epoch };
    void refetch({ cancelRefetch: false });
  }, [hostId, connected, lost, refetch]);
  return lost && !connected;
}

/** Personal and unbound both answer explicit=false. The viewer's host list
 * must still confirm this placement before the inventory can be read. */
export function useOverviewInventoryBinding(
  scope: HostScope,
  usable: boolean,
): { binding: EnvironmentHostBinding | null; retry: (() => void) | null } {
  const { hostId, client, host } = scope;
  const access = useInventoryAuthority(
    scope,
    usable && isInventoryComputer(host),
  );
  const { authority } = access;
  const identity = useInventorySubject(scope, authority);
  const enabled = identity !== null;
  const hostKey = hostId ?? "";
  const placement = useEnvironmentHostReadQuery(client, hostId, enabled);
  const statusQuery = useEnvironmentStatusQuery(hostId, {
    client,
    options: { enabled },
  });
  const status =
    useInventoryAnswer(
      hostQueryKeys.method<HostRpcRegistry, "environment.status">(
        hostKey,
        "environment.status",
        {},
      ),
      statusQuery,
      identity,
    )?.data ?? null;
  const subject = bindingSubject(identity, status);
  const binding =
    useBindingAnswer(
      placement.kind === "binding" ? placement.query : null,
      subject,
      hostId,
      authority?.viewer ?? null,
    )?.data ?? null;
  const placementRetry = useInventoryRetry(access, placement, subject, binding);
  const waitingForComputer = useLostPlacementWait(
    scope,
    placement.kind === "binding" ? placement.query : null,
  );
  const retry = waitingForComputer ? null : placementRetry;
  const placed = placedBinding({
    host,
    binding,
    placement,
    authority,
    status,
  });
  return placed === null
    ? { binding: null, retry }
    : { binding: placed, retry: null };
}

/** The binding once it is read, settled and agrees with where this computer is placed. */
function placedBinding(input: {
  readonly host: HostScopeOption | null;
  readonly binding: EnvironmentHostBinding | null;
  readonly placement: EnvironmentHostRead;
  readonly authority: InventoryAuthority | null;
  readonly status: EnvironmentStatusResponseV14 | null;
}): EnvironmentHostBinding | null {
  const { host, binding, placement, authority, status } = input;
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
