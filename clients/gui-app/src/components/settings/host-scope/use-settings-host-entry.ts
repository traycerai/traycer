import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { useQueryClient } from "@tanstack/react-query";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import { useEnvironmentStatusModel } from "@/components/settings/environment/use-environment-status-model";
import { useHostsRunningConfigurationRead } from "@/components/settings/environment/use-hosts-running-configuration";
import type { HostsRunningConfiguration } from "@/components/settings/environment/hosts-running-configuration-model";
import type { LocalPickerRow } from "@/components/settings/environment/environment-picker-model";
import { isEnvironmentComputer } from "@/components/settings/environment/environment-picker-model";
import {
  awaitsOwnerPersonalSandboxFacts,
  isOwnerPersonalSandbox,
} from "@/components/settings/host-scope/host-choice-consequence";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  useHostOptions,
  type HostOptions,
} from "@/components/settings/host-scope/use-host-options";
import {
  useHostEnvironmentBindings,
  type HostEnvironmentBindings,
} from "@/hooks/environment/use-host-environment-bindings-query";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useRemoteSessionPollReadiness } from "@/hooks/agent/use-host-reachability";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/** Refusal identity while the named entry is blocked on account host/sandbox lists. */
export const HOST_LISTS_BLOCKER_IDENTITY = "host-lists";

/** Resolves a named entry before letting any Settings host panel read. */
export function useSettingsHostEntry(): {
  readonly failed: boolean;
  readonly listsErrorCount: number;
  readonly refusalCount: number;
  readonly refusalIdentity: string | null;
  readonly retryLists: (() => void) | null;
  readonly retryStatus: (() => void) | null;
  readonly retry: () => void;
  /**
   * This render computed no outcome (complete or abandon) for the entry:
   * a pending one keeps waiting. Also true when none is pending.
   */
  readonly undecided: boolean;
  /** The window's default environment is known in this render. */
  readonly defaultResolved: boolean;
} {
  const targetHostId = useSettingsHostScopeStore((s) => s.pendingHostId);
  // The request this render resolves: a reopen of the same computer is a new
  // request, and an answer read for the old one never acts on it.
  const targetAct = useSettingsHostScopeStore((s) => s.pendingAct);
  const statusAbsent = useTargetStatusAbsent(targetHostId);
  const options = useHostOptions();
  const viewerId = useAuthStore(signedInUserId);
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const status = useEnvironmentStatusModel(scope);
  const local = status.picker.localRows.find(
    (row) => row.hostId === targetHostId,
  );
  const target = scope.hosts.find((host) => host.hostId === targetHostId);
  const queryClient = useQueryClient();
  const subscribe = useQueryEntrySubscribe(statusQueryKeyOf(targetHostId));
  const readStatusState = useCallback((): "ready" | "failed" | "retrying" => {
    if (targetHostId === null || target?.connectable !== true || statusAbsent)
      return "ready";
    const state = queryClient.getQueryState(
      queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
        targetHostId,
        "environment.status",
        {},
      ),
    );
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
  const statusState = useSyncExternalStore(subscribe, readStatusState);
  useRereadLostStatusOnReturn(targetHostId, target);
  const statusFailed = statusState !== "ready";
  const unread = settingsHostEntryUnread(
    target,
    status.statuses,
    statusFailed,
    statusAbsent,
  );
  const bindings = useHostEnvironmentBindings(
    targetHostId === null || local !== undefined || unread
      ? []
      : [targetHostId],
    targetHostId !== null,
  );
  const listsLoading =
    !options.listsResolved || options.isLoading || options.listsRetrying;
  const listsSettled =
    options.listsResolved && !options.listsFailed && !listsLoading;
  const placement = resolveHostBindingPlacement({
    targetHostId,
    target,
    local,
    unread,
    listsSettled,
    registryFetching: options.registryFetching,
    sandboxListFetching: options.sandboxListFetching,
    bindings,
    viewerId,
  });
  const { membership, refusalCount, refusalIdentity } =
    useHostsRunningConfigurationRead(
      placement.candidate,
      placement.readsMembership,
    );
  const targetMissing = target === undefined && listsSettled;
  const resolved = resolveSettingsHostEntry({
    targetHostId,
    targetMissing,
    unread,
    local,
    placement,
    membership,
  });
  const missingTargetBlocked =
    targetHostId !== null && target === undefined && !listsSettled;
  const sandboxSummaryBlocked = isBlockedOnSandboxSummary({
    targetHostId,
    targetMissing,
    unread,
    local,
    placement,
    membership,
  });
  const listsBlocked = missingTargetBlocked || sandboxSummaryBlocked;
  // Host status, binding and membership arrive independently. The target
  // stays pending until they identify its environment or prove it cannot be
  // placed; an older answer must never complete or abandon a newer request.
  useLayoutEffect(() => {
    if (resolved === null) return;
    const store = useSettingsHostScopeStore.getState();
    if (store.pendingAct !== targetAct) return;
    if (resolved.kind === "abandon") {
      store.abandonHostEntry(resolved.hostId);
      return;
    }
    if (store.pendingHostId !== resolved.host.hostId) return;
    // The entry's request was the person's act. A later act keeps its pick
    // and its page: the entry writes neither, and ends.
    const picks = useSettingsEnvironmentPickStore.getState();
    if (picks.acts !== targetAct) {
      store.abandonHostEntry(resolved.host.hostId);
      return;
    }
    picks.followPick(targetAct, resolved.pick);
    store.completeHostEntry(resolved.host, resolved.pick);
  }, [resolved, targetAct]);
  const retryStatus = (): void => {
    if (targetHostId === null) return;
    redialHostForRetry(targetHostId);
    void queryClient.refetchQueries({
      queryKey: queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
        targetHostId,
        "environment.status",
        {},
      ),
    });
  };
  const failure = buildEntryFailureReading({
    targetHostId,
    bindings,
    placement,
    membership,
    options,
    listsLoading,
    listsBlocked,
    refusalCount,
    refusalIdentity,
  });
  return {
    retryStatus: statusState === "failed" ? retryStatus : null,
    ...failure,
    undecided: resolved === null,
    defaultResolved: status.picker.defaultPick.kind !== "unresolved",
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

/** Wait for a target row, and for its status only while the computer can answer. */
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

type SettingsHostEntryResolution =
  | {
      readonly kind: "complete";
      readonly pick: EnvironmentPick;
      readonly host: { readonly hostId: string; readonly name: string };
    }
  | { readonly kind: "abandon"; readonly hostId: string }
  | null;

interface HostBindingPlacement {
  readonly candidate:
    | { readonly kind: "personal" }
    | { readonly kind: "team"; readonly environmentId: string };
  readonly bindingResolved: boolean;
  readonly ownSettings: boolean;
  readonly awaitsSandboxFacts: boolean;
  readonly ownerPersonalSandbox: {
    readonly hostId: string;
    readonly name: string;
  } | null;
  readonly readsMembership: boolean;
}

function ownerPersonalSandboxEntry(
  target: HostScopeOption | undefined,
  candidate: EnvironmentPick,
  viewerId: string | null,
): { readonly hostId: string; readonly name: string } | null {
  if (
    target === undefined ||
    target.sandbox === null ||
    target.sandbox.summary === null ||
    candidate.kind !== "personal" ||
    !isOwnerPersonalSandbox(target, viewerId)
  ) {
    return null;
  }
  return { hostId: target.hostId, name: target.name };
}

function resolveHostBindingPlacement(input: {
  readonly targetHostId: string | null;
  readonly target: HostScopeOption | undefined;
  readonly local: LocalPickerRow | undefined;
  readonly unread: boolean;
  readonly listsSettled: boolean;
  readonly registryFetching: boolean;
  readonly sandboxListFetching: boolean;
  readonly bindings: HostEnvironmentBindings;
  readonly viewerId: string | null;
}): HostBindingPlacement {
  const { targetHostId, target, bindings, viewerId } = input;
  const binding =
    targetHostId === null ? undefined : bindings.byHostId.get(targetHostId);
  const ownSettings =
    targetHostId !== null && bindings.ownSettingsHostIds.includes(targetHostId);
  const candidate: HostBindingPlacement["candidate"] =
    binding?.explicit === true
      ? { kind: "team", environmentId: binding.environment.environmentId }
      : { kind: "personal" };
  const awaitsSandboxFacts =
    candidate.kind === "personal" &&
    awaitsOwnerPersonalSandboxFacts(target, viewerId, {
      listsSettled: input.listsSettled,
      registryFetching: input.registryFetching,
      sandboxListFetching: input.sandboxListFetching,
    });
  const ownerPersonalSandbox = ownerPersonalSandboxEntry(
    target,
    candidate,
    viewerId,
  );
  const bindingResolved = binding !== undefined;
  const settlesViaMembership =
    bindingResolved ||
    (ownSettings && !awaitsSandboxFacts && ownerPersonalSandbox !== null);
  return {
    candidate,
    bindingResolved,
    ownSettings,
    awaitsSandboxFacts,
    ownerPersonalSandbox,
    readsMembership:
      targetHostId !== null &&
      input.local === undefined &&
      !input.unread &&
      settlesViaMembership,
  };
}

function isBlockedOnSandboxSummary(input: {
  readonly targetHostId: string | null;
  readonly targetMissing: boolean;
  readonly unread: boolean;
  readonly local: LocalPickerRow | undefined;
  readonly placement: HostBindingPlacement;
  readonly membership: HostsRunningConfiguration;
}): boolean {
  const { targetHostId, placement } = input;
  if (
    targetHostId === null ||
    input.targetMissing ||
    input.unread ||
    input.local !== undefined ||
    !placement.awaitsSandboxFacts
  ) {
    return false;
  }
  if (placement.ownSettings) return true;
  return (
    placement.bindingResolved &&
    placement.candidate.kind === "personal" &&
    input.membership.state === "ready" &&
    !input.membership.hosts.some((host) => host.hostId === targetHostId)
  );
}

function buildEntryFailureReading(input: {
  readonly targetHostId: string | null;
  readonly bindings: HostEnvironmentBindings;
  readonly placement: HostBindingPlacement;
  readonly membership: HostsRunningConfiguration & {
    readonly retry: () => void;
  };
  readonly options: Pick<
    HostOptions,
    "listsResolved" | "listsFailed" | "listsErrorCount" | "retryLists"
  >;
  readonly listsLoading: boolean;
  readonly listsBlocked: boolean;
  readonly refusalCount: number;
  readonly refusalIdentity: string | null;
}): {
  readonly failed: boolean;
  readonly listsErrorCount: number;
  readonly refusalCount: number;
  readonly refusalIdentity: string | null;
  readonly retryLists: (() => void) | null;
  readonly retry: () => void;
} {
  const {
    targetHostId,
    bindings,
    placement,
    membership,
    options,
    listsBlocked,
  } = input;
  const bindingFailed =
    targetHostId !== null && bindings.failedHostIds.includes(targetHostId);
  const membershipFailed =
    placement.readsMembership && membership.state === "failed";
  const listsEntryFailed =
    listsBlocked &&
    options.listsResolved &&
    options.listsFailed &&
    !input.listsLoading;
  return {
    failed:
      targetHostId !== null &&
      (bindingFailed || membershipFailed || listsEntryFailed),
    listsErrorCount: options.listsErrorCount,
    refusalCount: listsBlocked ? options.listsErrorCount : input.refusalCount,
    refusalIdentity:
      listsBlocked && targetHostId !== null
        ? HOST_LISTS_BLOCKER_IDENTITY
        : input.refusalIdentity,
    retryLists: listsEntryFailed ? options.retryLists : null,
    retry: () => {
      if (bindingFailed) bindings.retryFailed();
      if (membershipFailed) membership.retry();
    },
  };
}

function resolveOwnSettingsEntry(
  targetHostId: string,
  placement: HostBindingPlacement,
  membership: HostsRunningConfiguration,
): SettingsHostEntryResolution {
  if (placement.awaitsSandboxFacts) return null;
  if (placement.ownerPersonalSandbox === null) {
    return { kind: "abandon", hostId: targetHostId };
  }
  return membership.state === "ready"
    ? {
        kind: "complete",
        pick: placement.candidate,
        host: placement.ownerPersonalSandbox,
      }
    : null;
}

function resolveSettingsHostEntry(input: {
  readonly targetHostId: string | null;
  readonly targetMissing: boolean;
  readonly unread: boolean;
  readonly local: LocalPickerRow | undefined;
  readonly placement: HostBindingPlacement;
  readonly membership: HostsRunningConfiguration;
}): SettingsHostEntryResolution {
  if (input.targetHostId === null) return null;
  if (input.targetMissing) {
    return { kind: "abandon", hostId: input.targetHostId };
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
  const { placement } = input;
  if (placement.ownSettings) {
    return resolveOwnSettingsEntry(
      input.targetHostId,
      placement,
      input.membership,
    );
  }
  if (!placement.bindingResolved || input.membership.state !== "ready") {
    return null;
  }
  const listedMember = input.membership.hosts.find(
    (host) => host.hostId === input.targetHostId,
  );
  if (listedMember !== undefined) {
    return {
      kind: "complete",
      pick: placement.candidate,
      host: { hostId: listedMember.hostId, name: listedMember.name },
    };
  }
  if (placement.candidate.kind === "personal" && placement.awaitsSandboxFacts) {
    return null;
  }
  return placement.ownerPersonalSandbox === null
    ? { kind: "abandon", hostId: input.targetHostId }
    : {
        kind: "complete",
        pick: placement.candidate,
        host: placement.ownerPersonalSandbox,
      };
}
