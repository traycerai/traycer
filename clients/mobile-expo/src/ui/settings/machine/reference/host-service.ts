import type {
  HostServiceDeregisterResponse,
  HostServiceRegisterResponse,
  HostServiceStatusResponse,
} from "@traycer/protocol/host/maintenance/index";
import type { HostBusyBreakdown } from "@traycer/protocol/host/status/index";
import { describeHostBusy } from "@/components/host/host-restart-copy";

// The words of the reference's `host-overview-os-service.ts` and its section.

export const REGISTER_RESTART_LATCH_MS = 45000;

export const DEREGISTER_ACCEPTED_LATCH_MS = 60000;

export function describeServiceState(input: {
  readonly status: HostServiceStatusResponse | undefined;
  readonly loading: boolean;
  readonly hostName: string;
}): string {
  if (input.status === undefined) {
    return input.loading
      ? "Checking service registration…"
      : `Couldn't read ${input.hostName}'s service registration.`;
  }
  switch (input.status.outcome) {
    case "ok":
      if (input.status.state === "not-installed") {
        return "Not registered. The OS service manifest is required for the host to survive logout.";
      }
      if (input.status.state === "externally-managed") {
        return "Registered and managed by Traycer Desktop, which owns this host's service registration.";
      }
      return input.status.state === "running"
        ? "Registered and running. The OS service manifest starts the host at user login."
        : "Registered but not running. The OS service manifest starts the host at user login.";
    case "externally-managed":
      return `${input.hostName}'s service is managed by an external supervisor, which owns its registration.`;
    case "cli-unavailable":
      return `${input.hostName} has no Traycer CLI, so its service registration can't be read from here.`;
    default:
      return `${input.hostName} couldn't read its own service registration.`;
  }
}

export function describeServiceRegisterFailure(
  response: Exclude<
    HostServiceRegisterResponse,
    {
      readonly outcome: "ok";
    }
  >,
  hostName: string,
): string {
  if (response.outcome === "externally-managed") {
    return `${hostName}'s service is managed by an external supervisor, so it can't be re-registered from here.`;
  }
  if (response.outcome === "cli-unavailable") {
    return `${hostName} has no Traycer CLI to register its service with.`;
  }
  if (response.outcome === "invalid-output") {
    return `${hostName}'s CLI returned something unreadable while registering.`;
  }
  return response.message ?? `${hostName} couldn't register its OS service.`;
}

export function describeServiceDeregisterFailure(
  response: Exclude<
    HostServiceDeregisterResponse,
    {
      readonly outcome: "accepted";
    }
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

export function describeDeregisterConfirm(
  hostName: string,
  foregroundRun: boolean,
): string {
  const tail =
    "Nothing is uninstalled and no data is deleted — but Traycer cannot start this host again from here, so bringing it back means running 'traycer host service install' on the computer itself.";
  return foregroundRun
    ? `This removes the registration that starts ${hostName} at login. The host you started in a terminal keeps running until you stop it there. ${tail}`
    : `This stops ${hostName} and removes the registration that starts it again at login. ${tail}`;
}

export function describeRegisterConfirm(input: {
  readonly hostName: string;
  readonly settledBusy: boolean;
  readonly settledBusySessionCount: number | null;
  readonly settledBusyBreakdown: HostBusyBreakdown | null;
}): string {
  const restart = `Re-registering restarts ${input.hostName}: its OS service is booted out and registered again.`;
  const copy = describeHostBusy({
    breakdown: input.settledBusyBreakdown,
    busySessionCount: input.settledBusySessionCount,
    busy: input.settledBusy,
  });
  if (copy.sentence === null) {
    return `${restart} Any work running on it right now will be interrupted.`;
  }
  return `${restart} ${copy.sentence}`;
}
