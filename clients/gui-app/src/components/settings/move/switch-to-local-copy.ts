import type { HostLocalRefusal } from "@traycer-clients/shared/environment/host-local-intent";
import type { EnvironmentLocalSwitch } from "@traycer/protocol/host/environment-schemas";
import type {
  StopChoiceAction,
  StopChoiceOrigin,
} from "@/components/settings/move/stop-sharing-copy";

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

/** The sandbox could not reach Traycer for the switch or its preview. */
export const SWITCH_NEEDS_CONNECTION =
  "This sandbox couldn't reach Traycer. Try again.";

export const LOCAL_SWITCH_STALE_LINE =
  "This sandbox's sharing changed since you opened this. Review it and try again.";

export const SWITCH_NEEDS_CHOICE = "Choose what stays on this sandbox";
export const SWITCH_REMOVED = "Removed from this sandbox when it switches";
export const SWITCH_REMOVED_LINE =
  "These came from Personal. Switching removes them from this sandbox only; they stay in Personal.";
export const SWITCH_MANAGED_EMPTY = "Nothing from Personal is on this sandbox.";

export const SWITCH_CHOICES: readonly StopChoiceAction[] = [
  { choice: "keep_locally", label: "Keep on this sandbox" },
  { choice: "remove_from_this_computer", label: "Remove from this sandbox" },
];

const CHOOSE_WHEN_IT_SWITCHES =
  "Choose what happens to it here when it switches.";

/** Why a row needs a choice before the switch; `usedBy` names what depends on it. */
export function switchChoiceReasonLine(
  origin: StopChoiceOrigin,
  usedBy: readonly string[],
): string {
  switch (origin) {
    case "from_this_computer":
      return `Came from this sandbox. ${CHOOSE_WHEN_IT_SWITCHES}`;
    case "changed_here":
      return `Changed on this sandbox. ${CHOOSE_WHEN_IT_SWITCHES}`;
    case "depended_on":
      return usedBy.length === 0
        ? `Other settings use it. ${CHOOSE_WHEN_IT_SWITCHES}`
        : `Used by ${usedBy.join(", ")}. ${CHOOSE_WHEN_IT_SWITCHES}`;
  }
}

/**
 * The sandbox refused the switch because what it touches changed after the
 * sheet read it; `labels` are the rows that need a choice now.
 */
export function switchPreviewChangedLine(labels: readonly string[]): string {
  const changed =
    "What switching to Local touches changed since you opened it.";
  return labels.length === 0
    ? changed
    : `${changed} Now needs a choice: ${labels.join(", ")}.`;
}

type LocalSwitchFailure = NonNullable<EnvironmentLocalSwitch["failure"]>;

/** Why a switch stopped, as the sandbox reports it; null when it names none. */
export function localSwitchStoppedLine(
  failure: LocalSwitchFailure | null,
): string {
  switch (failure) {
    case "operation_stale":
    case "sharing_generation_stale":
      return "Switching to Local stopped: this sandbox's sharing changed.";
    case "cleanup_unconfirmed":
      return "Switching to Local stopped: shared access could not be confirmed removed.";
    case null:
      return "Switching to Local stopped.";
  }
}

/**
 * Why authn did not take the switch, in the person's terms. `operation_open`
 * has no line: the sheet closes and the card follows the open switch.
 */
export function localIntentRefusalLine(
  code: Exclude<HostLocalRefusal, "operation_open">,
): string {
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
    case "sharing_generation_stale":
    case "operation_not_found":
    case "operation_stale":
      return LOCAL_SWITCH_STALE_LINE;
    case "cleanup_unconfirmed":
      return "Shared access could not be confirmed removed. Try again.";
  }
}
