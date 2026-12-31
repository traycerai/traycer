import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostServiceDeregisterResponse,
  HostServiceRegisterResponse,
  HostServiceStatusResponse,
} from "@traycer/protocol/host/maintenance/index";
import type { HostBusyBreakdown } from "@traycer/protocol/host/status/index";
import type { OsServiceSectionProps } from "@/components/settings/panels/host-overview-os-service-section";
import type { OverviewDegradeReason } from "@/components/settings/panels/host-overview-model";
import {
  isDispatchOutcomeUnknown,
  useHostServiceDeregister,
  useHostServiceRegister,
} from "@/components/settings/panels/host-overview-rpc";
import { serviceRegisterForegroundReason } from "@/components/settings/panels/host-doctor-actions";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  hostServiceWriteLatches,
  useHostServiceWriteLatchStore,
} from "@/components/settings/panels/host-service-write-latch-store";
import { HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/host-service-register-response-timeout";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * How long a probable register-restart holds the page without other release:
 * the request's own response budget plus 15 s for a restart that outlasts a
 * lost settle or an unmounted panel. A settled answer or a scope flip still
 * releases it at once.
 */
const REGISTER_RESTART_LATCH_MS =
  HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS + 15_000;
/** How long an accepted deregister holds it - the detached CLI can fail late. */
const DEREGISTER_ACCEPTED_LATCH_MS = 60_000;

/**
 * RPC adapter for the section shared with recovery's offline CLI bridge.
 */
export function useOverviewOsService(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostName: string;
  readonly status: HostServiceStatusResponse | undefined;
  readonly loading: boolean;
  /** The CURRENT read failed; retained data is history, not the present. */
  readonly statusFailed: boolean;
  readonly statusDegrade: OverviewDegradeReason | null;
  readonly registerDegrade: OverviewDegradeReason | null;
  readonly deregisterDegrade: OverviewDegradeReason | null;
  readonly busy: boolean;
  /**
   * The scoped host is this machine's, and it was started in a terminal:
   * registering is withheld (`serviceRegisterForegroundReason`) and the
   * deregister confirm says the host keeps running.
   */
  readonly foregroundRun: boolean;
  /** The scoped host's id - the latch store's key. `null` disables latching. */
  readonly hostId: string | null;
  /** Whether the scope still has a live route; releases the accepted latch. */
  readonly scopeUsable: boolean;
  /** Refetches `host.service.status`; called when a restart window expires. */
  readonly refetchStatus: () => void;
  /**
   * What the host said is working, `null`/false while it has not settled -
   * the register CONFIRM names it, because re-registering bootouts the very
   * job running that work (macOS) and must not read as a safe repair.
   */
  readonly settledBusy: boolean;
  readonly settledBusySessionCount: number | null;
  readonly settledBusyBreakdown: HostBusyBreakdown | null;
}): OsServiceSectionProps {
  const { hostName } = input;
  const register = useHostServiceRegister(input.client);
  const deregister = useHostServiceDeregister(input.client);
  const {
    deregisterAccepted,
    registerRestartLikely,
    externallyManagedRefusal,
  } = useServiceWriteLatchLifecycle(
    input.hostId,
    input.scopeUsable,
    input.refetchStatus,
  );
  const { status, ok, externallyManaged, cliUnavailable, statusUnresolved } =
    deriveServiceStatusView(input);

  return {
    hostName,
    description: describeServiceState({
      status,
      loading: input.loading,
      hostName,
    }),
    manifestLine: ok === null ? null : serviceManifestLine(ok),
    degrade: input.statusDegrade,
    canRegister:
      input.registerDegrade === null &&
      !externallyManaged &&
      !cliUnavailable &&
      !externallyManagedRefusal,
    registerBlockedReason: serviceRegisterForegroundReason(input.foregroundRun),
    foregroundRun: input.foregroundRun,
    canDeregister:
      input.deregisterDegrade === null &&
      !externallyManaged &&
      !cliUnavailable &&
      !externallyManagedRefusal,
    nothingToDeregister: ok?.state === "not-installed",
    registerPending: register.isPending || registerRestartLikely,
    deregisterPending: deregister.isPending || deregisterAccepted,
    settledBusy: input.settledBusy,
    settledBusySessionCount: input.settledBusySessionCount,
    settledBusyBreakdown: input.settledBusyBreakdown,
    busy: input.busy || statusUnresolved,
    onRegister: () => {
      register.mutate(undefined, {
        onSuccess: (response) => {
          if (response.outcome === "ok") {
            toast.success(`Re-registered ${hostName}'s service`);
            return;
          }
          toast.error(describeServiceRegisterFailure(response, hostName));
        },
        // macOS bootout/bootstrap can replace the answering process on success.
        // Handle ambiguous disconnects before toastFromHostError reports a
        // transport failure and sends a host-error notification.
        onError: (error) => {
          if (isDispatchOutcomeUnknown(error)) {
            // Keep the latch until route usability changes or it expires.
            toast.info(
              `Lost contact with ${hostName} while re-registering — it is probably restarting.`,
            );
            return;
          }
          toastFromHostError(
            error,
            `Couldn't re-register ${hostName}'s service.`,
          );
        },
      });
    },
    onDeregister: () => {
      deregister.mutate(undefined, {
        onSuccess: (response) => {
          if (response.outcome === "accepted") {
            // Acceptance starts the detached operation without confirming completion.
            toast.success(
              input.foregroundRun
                ? `Removing the login registration for ${hostName}`
                : `Stopping ${hostName} and deregistering it`,
            );
            return;
          }
          toast.error(describeServiceDeregisterFailure(response, hostName));
        },
        // Same expected-disconnect split as register above: a deregister that
        // reached the host kills that host, so the dropped connection is the
        // PROBABLE shape of success, not a failure to report as one.
        onError: (error) => {
          if (isDispatchOutcomeUnknown(error)) {
            toast.info(
              `Lost contact with ${hostName} while deregistering — it is probably shutting down.`,
            );
            return;
          }
          toastFromHostError(error, "Couldn't deregister the service.");
        },
      });
    },
  };
}

/**
 * Discard retained data on read failure. Without polling, stale ownership
 * or CLI absence could hide repairs indefinitely. Require positive evidence
 * to hide them. Either Desktop ownership (CLI state) or an external supervisor
 * (host outcome) risks a refused write or a duplicate unit.
 * Disable actions during the initial read to prevent blind deregistration.
 */
function deriveServiceStatusView(input: {
  readonly status: HostServiceStatusResponse | undefined;
  readonly loading: boolean;
  readonly statusFailed: boolean;
}): {
  readonly status: HostServiceStatusResponse | undefined;
  readonly ok: Extract<HostServiceStatusResponse, { outcome: "ok" }> | null;
  readonly externallyManaged: boolean;
  readonly cliUnavailable: boolean;
  readonly statusUnresolved: boolean;
} {
  const status = input.statusFailed ? undefined : input.status;
  const ok = status?.outcome === "ok" ? status : null;
  return {
    status,
    ok,
    externallyManaged:
      ok?.state === "externally-managed" ||
      status?.outcome === "externally-managed",
    cliUnavailable: status?.outcome === "cli-unavailable",
    statusUnresolved: status === undefined && input.loading,
  };
}

/**
 * RPC hooks arm host-keyed latches because panel state and callbacks can
 * disappear mid-request. Mounted panels release them on usability changes or
 * bound the restart and detached shutdown waits with timers. Refetch on
 * expiry because service status never polls and the scope may have stayed
 * usable throughout, with no remount or re-enable to refresh the query.
 */
function useServiceWriteLatchLifecycle(
  hostId: string | null,
  scopeUsable: boolean,
  refetchStatus: () => void,
): {
  readonly deregisterAccepted: boolean;
  readonly registerRestartLikely: boolean;
  readonly externallyManagedRefusal: boolean;
} {
  const byHost = useHostServiceWriteLatchStore((state) => state.byHost);
  const latches = hostServiceWriteLatches(byHost, hostId);
  const refetchRef = useRef(refetchStatus);
  useEffect(() => {
    refetchRef.current = refetchStatus;
  });
  // A disconnect exposes the restart or shutdown. Reconnecting can bring
  // a reconfigured host. Either transition invalidates the latches.
  const prevUsableRef = useRef(scopeUsable);
  useEffect(() => {
    if (prevUsableRef.current === scopeUsable) return;
    prevUsableRef.current = scopeUsable;
    if (hostId !== null) {
      useHostServiceWriteLatchStore.getState().releaseAll(hostId);
    }
  }, [scopeUsable, hostId]);
  // A refusal has no timeout. Also clear it on mount or host change since
  // we may have missed a disconnect. Another refusal can latch it again.
  useEffect(() => {
    if (hostId === null) return;
    useHostServiceWriteLatchStore
      .getState()
      .releaseExternallyManagedRefusal(hostId);
  }, [hostId]);
  const { registerRestartLikelyAt, deregisterAcceptedAt } = latches;
  useEffect(() => {
    if (hostId === null || registerRestartLikelyAt === null) return;
    const remaining = Math.max(
      0,
      registerRestartLikelyAt + REGISTER_RESTART_LATCH_MS - Date.now(),
    );
    const timer = setTimeout(() => {
      useHostServiceWriteLatchStore
        .getState()
        .releaseRegisterRestartLikely(hostId);
      refetchRef.current();
    }, remaining);
    return () => clearTimeout(timer);
  }, [hostId, registerRestartLikelyAt]);
  useEffect(() => {
    if (hostId === null || deregisterAcceptedAt === null) return;
    const remaining = Math.max(
      0,
      deregisterAcceptedAt + DEREGISTER_ACCEPTED_LATCH_MS - Date.now(),
    );
    const timer = setTimeout(() => {
      useHostServiceWriteLatchStore
        .getState()
        .releaseDeregisterAccepted(hostId);
      // The host may still be answering (the detached CLI can fail after
      // `accepted`) - show whatever is actually true now.
      refetchRef.current();
    }, remaining);
    return () => clearTimeout(timer);
  }, [hostId, deregisterAcceptedAt]);
  return {
    deregisterAccepted: latches.deregisterAcceptedAt !== null,
    registerRestartLikely: latches.registerRestartLikelyAt !== null,
    externallyManagedRefusal: latches.externallyManagedRefusal,
  };
}

/** Where the registration is written; its label too, where the path lacks it. */
function serviceManifestLine(
  ok: Extract<HostServiceStatusResponse, { outcome: "ok" }>,
): string {
  return ok.manifestPath.includes(ok.label)
    ? ok.manifestPath
    : `${ok.label} · ${ok.manifestPath}`;
}

/**
 * Calling a failed or refused read unregistered could prompt a needless
 * repair when the CLI is missing.
 */
function describeServiceState(input: {
  readonly status: HostServiceStatusResponse | undefined;
  readonly loading: boolean;
  readonly hostName: string;
}): string {
  if (input.status === undefined) {
    return input.loading ? "Checking…" : "Couldn't be read";
  }
  switch (input.status.outcome) {
    case "ok":
      if (input.status.state === "not-installed") {
        return "Not registered";
      }
      if (input.status.state === "externally-managed") {
        // Desktop owns the visible registration, so withhold CLI writes.
        return "Managed by Traycer Desktop";
      }
      return input.status.state === "running"
        ? "Registered and running"
        : "Registered, not running";
    case "externally-managed":
      // The supervisor's unit is outside the CLI's view. The host skips
      // the CLI, so there is no meaningful label or manifest to show.
      return "Managed by an external supervisor";
    case "cli-unavailable":
      return `Unknown: ${input.hostName} has no Traycer CLI`;
    default:
      return "Couldn't be read";
  }
}

function describeServiceRegisterFailure(
  response: Exclude<HostServiceRegisterResponse, { readonly outcome: "ok" }>,
  hostName: string,
): string {
  if (response.outcome === "externally-managed") {
    // The host refused before running the CLI: an external supervisor owns its
    // service lifecycle. Reachable only when the status read that hides the
    // buttons is stale, so this is a correction rather than an error report.
    return `${hostName}'s service is managed by an external supervisor, so it can't be re-registered from here.`;
  }
  if (response.outcome === "cli-unavailable") {
    return `${hostName} has no Traycer CLI to register its service with.`;
  }
  if (response.outcome === "invalid-output") {
    return `${hostName}'s CLI returned something unreadable while registering.`;
  }
  // The CLI's own message, when it left one. This is the whole reason the
  // response carries a string: the refusal that matters most here — a label
  // owned by Traycer Desktop's SMAppService registration — names its own
  // remedy, and "couldn't register" would throw that away.
  return response.message ?? `${hostName} couldn't register its OS service.`;
}

function describeServiceDeregisterFailure(
  response: Exclude<
    HostServiceDeregisterResponse,
    { readonly outcome: "accepted" }
  >,
  hostName: string,
): string {
  switch (response.outcome) {
    case "externally-managed":
      return `${hostName}'s service is managed by an external supervisor, so it can't be deregistered from here.`;
    case "cli-unavailable":
      return `${hostName} has no Traycer CLI to deregister its service with.`;
    case "cli-failed":
      return `${hostName} couldn't run the deregister command.`;
  }
}
