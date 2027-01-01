import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { useEnvironmentStatusModel } from "@/components/settings/environment/use-environment-status-model";
import { useHostsRunningConfigurationRead } from "@/components/settings/environment/use-hosts-running-configuration";
import type {
  HostsRunningConfiguration,
  RunningHost,
} from "@/components/settings/environment/hosts-running-configuration-model";
import type { LocalPickerRow } from "@/components/settings/environment/environment-picker-model";
import { isEnvironmentComputer } from "@/components/settings/environment/environment-picker-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  type HostOptions,
  useHostOptions,
} from "@/components/settings/host-scope/use-host-options";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { ENVIRONMENT_DIRECTORY_QUERY_SCOPE } from "@/hooks/environment/use-environment-list-query";
import {
  hostEnvironmentBindingQueryKey,
  readsHostBindingsFromPool,
  useHostEnvironmentBindings,
} from "@/hooks/environment/use-host-environment-bindings-query";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys, queryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import type {
  ConfigurationPick,
  EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useRemoteSessionPollReadiness } from "@/hooks/agent/use-host-reachability";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

type HostEntryOutcome =
  | {
      readonly kind: "complete";
      readonly pick: EnvironmentPick;
      readonly host: { readonly hostId: string; readonly name: string };
    }
  | { readonly kind: "abandon"; readonly hostId: string };

interface HostEntryReads {
  readonly placedOutsidePersonal: (hostId: string) => boolean;
  /** A read of the host's configuration, or of who runs it, failed. */
  readonly failed: boolean;
  /**
   * The host's own status read stands failed, and the account's answers do
   * not place the host without it: asks again, as `retry` does.
   */
  readonly retryStatus: (() => void) | null;
  /** Asks again for the failed reads, and for the account's answers. */
  readonly retry: () => void;
  /** The window's default environment is known in this render. */
  readonly defaultResolved: boolean;
}

export interface HostEntryResolution extends HostEntryReads {
  /** `null` while undecided, and with no host named. */
  readonly outcome: HostEntryOutcome | null;
  /**
   * What the account answers for the host, and the host list `outcome` was
   * looked up in.
   */
  readonly account: {
    /**
     * `outcome` is only as current as the account's answers: they do not
     * place the host, or they place it without its own status.
     */
    readonly decides: boolean;
    /** That host list's query entry (`listEntryHash`). */
    readonly listEntryHash: string | null;
    /** `retry`, and whether both the binding and the host list answered. */
    readonly reread: () => Promise<boolean>;
  };
}

/** Resolves a named entry before letting any Settings host panel read. */
export function useSettingsHostEntry(): HostEntryReads & {
  /**
   * This render computed no outcome (complete or abandon) for the entry:
   * a pending one keeps waiting. Also true when none is pending.
   */
  readonly undecided: boolean;
} {
  const targetHostId = useSettingsHostScopeStore((s) => s.pendingHostId);
  // The request this render resolves: a reopen of the same computer is a new
  // request, and an answer read for the old one never acts on it.
  const targetAct = useSettingsHostScopeStore((s) => s.pendingAct);
  const resolution = useHostEntryResolution(targetHostId);
  const { outcome } = resolution;
  // Host status, binding and membership arrive independently. The target
  // stays pending until they identify its environment or prove it cannot be
  // placed; an older answer must never complete or abandon a newer request.
  useLayoutEffect(() => {
    if (outcome === null) return;
    const store = useSettingsHostScopeStore.getState();
    if (store.pendingAct !== targetAct) return;
    if (outcome.kind === "abandon") {
      if (store.editing === null) store.abandonHostEntry(outcome.hostId);
      return;
    }
    if (store.pendingHostId !== outcome.host.hostId) return;
    // The entry's request was the person's act. A later act keeps its pick
    // and its page: the entry writes neither, and ends.
    const picks = useSettingsEnvironmentPickStore.getState();
    if (picks.acts !== targetAct) {
      store.abandonHostEntry(outcome.host.hostId);
      return;
    }
    picks.followPick(targetAct, outcome.pick);
    store.completeHostEntry(outcome.host, outcome.pick);
  }, [outcome, targetAct]);
  return { ...resolution, undecided: outcome === null };
}

// A listed sandbox can still be placed when the computer directory failed.
function directoryRefusal(
  hostId: string | null,
  target: HostScopeOption | undefined,
  options: HostOptions,
): "failed" | "missing" | null {
  if (hostId === null || target !== undefined) return null;
  if (options.listsFailed) return "failed";
  return options.listsResolved ? "missing" : null;
}

/**
 * Whether Settings can open on a host by name, and on which configuration:
 * the host's own, never the one Settings shows. The named entry above acts on
 * the outcome; a caller that has to know it before opening Settings reads it
 * here, so the two cannot disagree.
 *
 * The account places a host by itself when its binding names a configuration
 * and that configuration's own host list has the host in it, by the rule the
 * Hosts page lists it by: the page then opens whether or not the host
 * answers. The host's own status is waited for only when those two do not
 * place it, which is how a computer with its own settings is told apart. A
 * host that has already said it runs its own settings is never placed by the
 * account.
 */
export function useHostEntryResolution(
  targetHostId: string | null,
): HostEntryResolution {
  const options = useHostOptions();
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const status = useEnvironmentStatusModel(scope);
  const target = scope.hosts.find((host) => host.hostId === targetHostId);
  const own = useTargetStatus(targetHostId, target, status.statuses);
  const localRow = status.picker.localRows.find(
    (row) => row.hostId === targetHostId,
  );
  // A row can also stand for a computer that has only gone silent.
  const local = own.unread && !own.answered ? undefined : localRow;
  const place = useTargetPlacement(
    targetHostId,
    local === undefined && target !== undefined,
    own.unread,
  );
  const refusal = directoryRefusal(targetHostId, target, options);
  const outcome = resolveSettingsHostEntry({
    targetHostId,
    targetMissing: refusal === "missing",
    unread: own.unread,
    local,
    place,
  });
  const queryClient = useQueryClient();
  const reread = async (): Promise<boolean> => {
    if (targetHostId === null) return false;
    if (own.state === "failed") {
      redialHostForRetry(targetHostId);
      void queryClient.refetchQueries({
        queryKey: statusQueryKey(targetHostId),
      });
    } else {
      // Reads the host's status again first: one that went back to its own
      // settings refuses its binding.
      place.retryFailedBinding();
    }
    return rereadAccount(queryClient, targetHostId, place.listEntryHash);
  };
  const retry = (): void => {
    if (refusal !== null) options.retryLists();
    void reread();
  };
  const unplaced = place.member === undefined && !place.awaited;
  return {
    placedOutsidePersonal: (hostId) => {
      // The picker can also give a silent computer a Local row.
      const answer = status.statuses.get(hostId);
      return (
        !!answer &&
        (answer.principal?.kind === "team" ||
          status.picker.localRows.some((row) => row.hostId === hostId))
      );
    },
    retryStatus: own.state === "failed" && unplaced ? retry : null,
    failed: refusal === "failed" || (!own.unread && place.failed),
    retry,
    outcome,
    account: {
      // A host asked again after it failed has still not answered.
      decides:
        (own.state !== "ready" && unplaced) ||
        outcome?.kind === "abandon" ||
        (place.member !== undefined && !place.confirmed),
      listEntryHash: place.listEntryHash,
      reread,
    },
    defaultResolved: status.picker.defaultPick.kind !== "unresolved",
  };
}

interface TargetStatus {
  readonly state: "ready" | "failed" | "retrying";
  /** The host has yet to say where its settings live. */
  readonly unread: boolean;
  /** It has said so at least once, whatever its latest read did. */
  readonly answered: boolean;
}

/** What the named host's own status read says, and how that read stands. */
function useTargetStatus(
  targetHostId: string | null,
  target: HostScopeOption | undefined,
  statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>,
): TargetStatus {
  const statusAbsent = useTargetStatusAbsent(targetHostId);
  const queryClient = useQueryClient();
  const subscribe = useQueryEntrySubscribe(statusQueryKeyOf(targetHostId));
  const readStatusState = useCallback((): TargetStatus["state"] => {
    if (targetHostId === null || target?.connectable !== true || statusAbsent)
      return "ready";
    const state = queryClient.getQueryState(statusQueryKey(targetHostId));
    // A no-data retry clears the error, but retains its failed-attempt count.
    if (
      state?.status === "pending" &&
      state.fetchStatus !== "idle" &&
      state.errorUpdateCount > 0
    )
      return "retrying";
    if (state?.status !== "error") return "ready";
    return state.fetchStatus === "idle" ? "failed" : "retrying";
  }, [queryClient, targetHostId, target, statusAbsent]);
  // The status map exposes only data: an error can leave its null unchanged.
  // Advertised or unnegotiated status methods hold a reachable target.
  // Offline and known-legacy targets keep their existing entry paths.
  const state = useSyncExternalStore(subscribe, readStatusState);
  useRereadLostStatusOnReturn(targetHostId, target);
  return {
    state,
    unread: settingsHostEntryUnread(
      target,
      statuses,
      state !== "ready",
      statusAbsent,
    ),
    answered:
      targetHostId !== null && (statuses.get(targetHostId) ?? null) !== null,
  };
}

interface TargetPlacement {
  readonly candidate: ConfigurationPick;
  /** The host, as the candidate's own host list names it. */
  readonly member: RunningHost | undefined;
  readonly listState: HostsRunningConfiguration["state"];
  /** That list's query entry. */
  readonly listEntryHash: string | null;
  /** The binding stands beside the host's own status, not before it. */
  readonly confirmed: boolean;
  /** The account's binding for the host, or that host list, is still to come. */
  readonly awaited: boolean;
  /** The binding, or the host list a confirmed one names, was not read. */
  readonly failed: boolean;
  readonly retryFailedBinding: () => void;
}

function configurationOf(
  binding: EnvironmentHostBinding | undefined,
): ConfigurationPick {
  return binding?.explicit === true
    ? { kind: "team", environmentId: binding.environment.environmentId }
    : { kind: "personal" };
}

/**
 * The configuration the named host is bound to, and the host in that
 * configuration's own list. `known` is a listed host that has not said it runs
 * its own settings.
 */
function useTargetPlacement(
  targetHostId: string | null,
  known: boolean,
  unread: boolean,
): TargetPlacement {
  // Without a pool only the host can name its configuration, and it is asked
  // once its status has answered.
  const asked = known && (!unread || readsHostBindingsFromPool());
  const bindings = useHostEnvironmentBindings(
    targetHostId === null || !asked ? [] : [targetHostId],
    targetHostId !== null,
  );
  const hostId = targetHostId ?? "";
  const confirmed = unread ? undefined : bindings.byHostId.get(hostId);
  const accountBinding = bindings.accountByHostId.get(hostId);
  const binding = confirmed ?? accountBinding ?? undefined;
  const candidate = configurationOf(binding);
  const placeable = asked && binding !== undefined;
  const { membership, listEntryHash } = useHostsRunningConfigurationRead(
    candidate,
    placeable,
  );
  return {
    candidate,
    member:
      placeable && membership.state === "ready"
        ? membership.hosts.find((host) => host.hostId === targetHostId)
        : undefined,
    listState: membership.state,
    listEntryHash,
    confirmed: confirmed !== undefined,
    awaited:
      accountBinding === null ||
      (accountBinding !== undefined && membership.state === "loading"),
    failed:
      bindings.failedHostIds.includes(hostId) ||
      (confirmed !== undefined && membership.state === "failed"),
    retryFailedBinding: bindings.retryFailed,
  };
}

function statusQueryKeyOf(hostId: string | null) {
  return hostId === null ? null : statusQueryKey(hostId);
}

function statusQueryKey(hostId: string) {
  return queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
    hostId,
    "environment.status",
    {},
  );
}

/**
 * A named computer's status read that the connection lost is read again,
 * once per return of that computer's connection: its "Can't reach" was about
 * a connection that is back. A return is the computer's lease turning ready,
 * its remote session turning ready, or its entry becoming dialable again; a
 * failure that settles after the return (a read the drop left hanging) counts
 * against that return too. A second failure on the same connection, and any
 * refusal, stay for Try again, or until the authority that refused changes.
 *
 * The session is its own signal because a resumable session masks a relay
 * `host_detached`: the lease stays `ready` while reads fail with "Remote host
 * is detached from the relay", and the host re-attaching changes only the
 * session's readiness.
 */
function useRereadLostStatusOnReturn(
  hostId: string | null,
  target: HostScopeOption | undefined,
): void {
  const connectable = target?.connectable === true;
  const ready = useHostLease(hostId)?.status === "ready";
  const sessionReady = useRemoteSessionPollReadiness(hostId ?? "");
  const queryClient = useQueryClient();
  // Which connection of which computer this hook last saw, and whether its
  // lost read was already read again on it.
  const seen = useRef({
    hostId,
    connectable,
    ready,
    sessionReady,
    epoch: 0,
    reread: -1,
  });
  const lostStatusError = useSyncExternalStore(
    useQueryEntrySubscribe(statusQueryKeyOf(hostId)),
    () => {
      if (hostId === null) return 0;
      const state = queryClient.getQueryState(statusQueryKey(hostId));
      if (state?.status !== "error" || state.fetchStatus !== "idle") return 0;
      const { error } = state;
      return error instanceof HostRpcError && isHostTransportFailure(error)
        ? state.errorUpdateCount
        : 0;
    },
  );
  useEffect(() => {
    const previous = seen.current;
    const returned =
      previous.hostId === hostId &&
      ((connectable && !previous.connectable) ||
        (ready && !previous.ready) ||
        (sessionReady && !previous.sessionReady));
    const epoch =
      previous.hostId !== hostId ? 0 : previous.epoch + (returned ? 1 : 0);
    const reread =
      previous.hostId === hostId && epoch === previous.epoch
        ? previous.reread
        : -1;
    seen.current = { hostId, connectable, ready, sessionReady, epoch, reread };
    if (hostId === null || !connectable || epoch === 0) return;
    if (lostStatusError === 0 || reread === epoch) return;
    seen.current = { ...seen.current, reread: epoch };
    void queryClient.refetchQueries(
      { queryKey: statusQueryKey(hostId) },
      { cancelRefetch: false },
    );
  }, [connectable, ready, sessionReady, hostId, lostStatusError, queryClient]);
}

/** Only a completed handshake can release the legacy host from a status wait. */
function useTargetStatusAbsent(hostId: string | null): boolean {
  const versions = useHostNegotiatedMethodVersions(
    hostId === null ? [] : [hostId],
    "environment.status",
  );
  return hostId !== null && versions.get(hostId) === false;
}

/**
 * The host itself has not said where its settings live: it has no row yet, or
 * its status is unread while it can be asked.
 */
function settingsHostEntryUnread(
  target: HostScopeOption | undefined,
  statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>,
  statusFailed: boolean,
  statusAbsent: boolean,
): boolean {
  return (
    statusFailed ||
    target === undefined ||
    (isEnvironmentComputer(target) &&
      target.connectable &&
      !statusAbsent &&
      (statuses.get(target.hostId) ?? null) === null)
  );
}

/**
 * Reads the account's answers again: `hostId`'s binding, and the host list
 * filed under `listEntryHash`, or the account's environments while they name
 * none to list. Whether every one of them answered.
 */
async function rereadAccount(
  client: QueryClient,
  hostId: string,
  listEntryHash: string | null,
): Promise<boolean> {
  const cache = client.getQueryCache();
  const reads = [
    ...cache.findAll({
      queryKey: hostEnvironmentBindingQueryKey(hostId, readCloudChatViewerId()),
      exact: true,
    }),
    ...(listEntryHash === null
      ? cache.findAll({
          queryKey: hostQueryKeys.methodScope(
            ENVIRONMENT_DIRECTORY_QUERY_SCOPE,
            "environment.list",
          ),
          type: "active",
        })
      : cache.findAll({
          predicate: (query) => query.queryHash === listEntryHash,
        })),
  ];
  await Promise.all(
    reads.map(({ queryKey }) =>
      client.refetchQueries({ queryKey, exact: true }),
    ),
  );
  return reads.every((query) => query.state.status === "success");
}

function resolveSettingsHostEntry(input: {
  readonly targetHostId: string | null;
  readonly targetMissing: boolean;
  readonly unread: boolean;
  readonly local: LocalPickerRow | undefined;
  readonly place: TargetPlacement;
}): HostEntryOutcome | null {
  const { place } = input;
  if (input.targetHostId === null) return null;
  if (input.targetMissing) {
    return { kind: "abandon", hostId: input.targetHostId };
  }
  if (place.member !== undefined) {
    return {
      kind: "complete",
      pick: place.candidate,
      host: { hostId: place.member.hostId, name: place.member.name },
    };
  }
  if (input.unread) return null;
  if (input.local !== undefined) {
    return {
      kind: "complete",
      pick: {
        kind: "local",
        hostId: input.local.hostId,
        hostName: input.local.name,
      },
      host: { hostId: input.local.hostId, name: input.local.name },
    };
  }
  return place.confirmed && place.listState === "ready"
    ? { kind: "abandon", hostId: input.targetHostId }
    : null;
}
