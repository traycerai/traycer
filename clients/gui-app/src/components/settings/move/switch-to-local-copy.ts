import type { HostLocalRefusal } from "@traycer-clients/shared/environment/host-local-intent";
import type { EnvironmentLocalSwitch } from "@traycer/protocol/host/environment-schemas";

/** The owner's ruling on Local, said wherever the switch is offered or done. */
export const SWITCH_TO_LOCAL_EFFECT =
  "Shared settings and access are withdrawn and stay withdrawn across restarts. The same owner pays.";

export const SWITCH_TO_LOCAL_OPTION_DETAIL =
  "Local: shared settings and access withdrawn";

export const SWITCH_TO_LOCAL_CONFIRM = "Switch to Local";

export function switchToLocalTitle(hostName: string): string {
  return `Switch ${hostName} to Local`;
}

export const LOCAL_SANDBOX_LINE = `Runs its own settings. ${SWITCH_TO_LOCAL_EFFECT}`;

export const SWITCHING_TO_LOCAL_LINE =
  "Switching to Local: withdrawing shared settings and access";

export const LOCAL_CLEANUP_PENDING_LINE =
  "Switching to Local: waiting until shared access is removed";

export const SWITCH_TO_LOCAL_FAILED = "Couldn't switch to Local.";

export const LOCAL_SWITCH_STALE_LINE =
  "This sandbox's sharing changed since you opened this. Review it and try again.";

type LocalSwitchFailure = NonNullable<EnvironmentLocalSwitch["failure"]>;

/** Why a switch stopped, as the sandbox reports it; null when it names none. */
export function localSwitchStoppedLine(
  failure: LocalSwitchFailure | null,
): string {
  switch (failure) {
    case "operation_stale":
    case "sharing_generation_stale":
      return "Switching to Local stopped: this sandbox's sharing changed. Nothing was withdrawn.";
    case "cleanup_unconfirmed":
      return "Switching to Local stopped: shared access could not be confirmed removed.";
    case null:
      return "Switching to Local stopped.";
  }
}

/** Why authn did not take the switch, in the person's terms. */
export function localIntentRefusalLine(code: HostLocalRefusal): string {
  switch (code) {
    case "not_owner":
      return "Only this sandbox's owner can switch it to Local.";
    case "team_owned":
      return "A team's sandbox can't switch to Local. Return it first.";
    case "not_personal_environment":
      return "Only a sandbox in your Personal settings can switch to Local.";
    case "already_local":
      return "This sandbox already runs Local.";
    case "host_not_capable":
      return "This sandbox needs an update before it can switch to Local.";
    case "operation_open":
      return "A switch to Local is already under way for this sandbox.";
    case "sharing_generation_stale":
    case "operation_not_found":
    case "operation_stale":
      return LOCAL_SWITCH_STALE_LINE;
    case "cleanup_unconfirmed":
      return "Shared access could not be confirmed removed. Try again.";
  }
}
