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
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import type { HostsRunningConfiguration } from "@/components/settings/environment/hosts-running-configuration-model";
import type { LocalPickerRow } from "@/components/settings/environment/environment-picker-model";
import { isEnvironmentComputer } from "@/components/settings/environment/environment-picker-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useHostEnvironmentBindings } from "@/hooks/bots/use-host-environment-bindings-query";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/** Resolves a named entry before letting any Settings host panel read. */
export function useSettingsHostEntry(): {
  readonly failed: boolean;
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
  const statusAbsent = useTargetStatusAbsent(targetHostId);
  const options = useHostOptions();
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const status = useEnvironmentStatusModel(scope);
  const local = status.picker.localRows.find(
    (row) => row.hostId === targetHostId,
  );
  const target = scope.hosts.find((host) => host.hostId === targetHostId);
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) => queryClient.getQueryCache().subscribe(onChange),
    [queryClient],
  );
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
  const binding =
    targetHostId === null ? undefined : bindings.byHostId.get(targetHostId);
  const candidate: Exclude<EnvironmentPick, { readonly kind: "local" }> =
    binding?.explicit === true
      ? { kind: "team", environmentId: binding.environment.environmentId }
      : { kind: "personal" };
  const membership = useHostsRunningConfiguration(
    candidate,
    targetHostId !== null &&
      local === undefined &&
      !unread &&
      binding !== undefined,
  );
  const resolved = resolveSettingsHostEntry({
    targetHostId,
    targetMissing:
      target === undefined && options.listsResolved && !options.listsFailed,
    unread,
    local,
    candidate,
    bindingResolved: binding !== undefined,
    membership,
  });
  // Host status, binding and membership arrive independently. The target
  // stays pending until they identify its environment or prove it cannot be
  // placed; an older answer must never complete or abandon a newer request.
  useLayoutEffect(() => {
    if (resolved === null) return;
    const store = useSettingsHostScopeStore.getState();
    if (resolved.kind === "abandon") {
      store.abandonHostEntry(resolved.hostId);
      return;
    }
    if (store.pendingHostId !== resolved.host.hostId) return;
    // The entry's request was the person's act. A later act keeps its pick
    // and its page: the entry writes neither, and ends.
    const picks = useSettingsEnvironmentPickStore.getState();
    if (picks.acts !== store.pendingAct) {
      store.abandonHostEntry(resolved.host.hostId);
      return;
    }
    picks.followPick(store.pendingAct, resolved.pick);
    store.completeHostEntry(resolved.host, resolved.pick);
  }, [resolved]);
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
  return {
    retryStatus: statusState === "failed" ? retryStatus : null,
    failed:
      targetHostId !== null &&
      (bindings.failedHostIds.includes(targetHostId) ||
        (binding !== undefined && membership.state === "failed")),
    retry: () => {
      bindings.retryFailed();
      membership.retry();
    },
    undecided: resolved === null,
    defaultResolved: status.picker.defaultPick.kind !== "unresolved",
  };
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
 * once, when the entry sees that computer become dialable again: its "Can't
 * reach" was about a connection that is back. A failure on the connection it
 * has, and a refusal, stay for Try again, or until the authority that refused
 * changes.
 */
function useRereadLostStatusOnReturn(
  hostId: string | null,
  target: HostScopeOption | undefined,
): void {
  const connectable = target?.connectable === true;
  const queryClient = useQueryClient();
  const seen = useRef({ hostId, connectable });
  useEffect(() => {
    const previous = seen.current;
    seen.current = { hostId, connectable };
    if (hostId === null || !connectable) return;
    if (previous.hostId !== hostId || previous.connectable) return;
    const state = queryClient.getQueryState(statusQueryKey(hostId));
    if (state?.status !== "error" || state.fetchStatus !== "idle") return;
    const { error } = state;
    if (!(error instanceof HostRpcError) || !isHostTransportFailure(error))
      return;
    void queryClient.refetchQueries(
      { queryKey: statusQueryKey(hostId) },
      { cancelRefetch: false },
    );
  }, [connectable, hostId, queryClient]);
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

function resolveSettingsHostEntry(input: {
  readonly targetHostId: string | null;
  readonly targetMissing: boolean;
  readonly unread: boolean;
  readonly local: LocalPickerRow | undefined;
  readonly candidate: EnvironmentPick;
  readonly bindingResolved: boolean;
  readonly membership: HostsRunningConfiguration;
}):
  | {
      readonly kind: "complete";
      readonly pick: EnvironmentPick;
      readonly host: { readonly hostId: string; readonly name: string };
    }
  | { readonly kind: "abandon"; readonly hostId: string }
  | null {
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
  if (!input.bindingResolved || input.membership.state !== "ready") return null;
  const member = input.membership.hosts.find(
    (host) => host.hostId === input.targetHostId,
  );
  return member === undefined
    ? { kind: "abandon", hostId: input.targetHostId }
    : {
        kind: "complete",
        pick: input.candidate,
        host: { hostId: member.hostId, name: member.name },
      };
}
