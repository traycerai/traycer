import { unresolvedSetupText } from "@/components/settings/environment/environment-picker-model";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentStatusResponseV11,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import { planesOfferStopSharing } from "@/components/settings/move/status-planes";
import {
  LOCAL_SANDBOX_LINE,
  localSwitchStoppedLine,
  SWITCH_TO_LOCAL_OPTION_DETAIL,
} from "@/components/settings/move/switch-to-local-copy";
import {
  localRowCohort,
  type LocalRowVerb,
} from "@/components/settings/environment/local-row-cohort";
import {
  moveIsPastTheAccept,
  moveStoppedReason,
} from "@/lib/environment/move-in-progress";

/**
 * Where this computer's settings stand against Personal, from its status:
 *
 * - `local`: the computer has a Local row (not moved, partly moved, or
 *   stopped on some plane, the picker's own rule), with the row's verb.
 * - `moving`: the person accepted the move and the upload has not finished.
 * - `move_stopped`: the move stalled or failed before it finished, with why
 *   and how many items it has left (`Moving stopped: …`).
 * - `moved`: the person accepted the move on this computer and it finished
 *   (the accepted date is from `status.consent`).
 * - `other`: none of these (shared by an earlier version on every plane).
 */
export type HostSettingsCardState =
  | { readonly kind: "local"; readonly verb: LocalRowVerb }
  | {
      readonly kind: "moving";
      readonly applied: number;
      readonly total: number;
    }
  | {
      readonly kind: "move_stopped";
      readonly reason: string;
      readonly left: number;
    }
  | { readonly kind: "moved"; readonly acceptedAt: number }
  | { readonly kind: "other" };

/** Never `0 of 0`: no count until the move has registered an item. */
export function moveProgressText(applied: number, total: number): string {
  return total === 0
    ? "Moving this computer's settings to Personal"
    : `Moving this computer's settings to Personal · ${String(applied)} of ${String(total)} items applied`;
}

/** `Moving stopped: it timed out. 3 items left.` */
export function moveStoppedText(reason: string, left: number): string {
  return `Moving stopped: ${reason}. ${left === 1 ? "1 item" : `${String(left)} items`} left.`;
}

/**
 * Kinds no count reports: a configuration's sandbox defaults, storage policy
 * and snapshot policy change nothing on a host (every host answers them
 * applied).
 */
const UNREPORTED_ITEM_KINDS: ReadonlySet<string> = new Set([
  "sandbox_defaults",
  "storage_policy",
  "snapshot_policy",
]);

export function moveItemCounts(status: EnvironmentStatusResponseV11): {
  readonly applied: number;
  readonly total: number;
} {
  const items = status.items.filter(
    (item) => !UNREPORTED_ITEM_KINDS.has(item.kind),
  );
  const applied = items.filter((item) => item.status === "applied").length;
  return { applied, total: items.length + status.pendingUploads.length };
}

export function hostSettingsCardState(
  status: EnvironmentStatusResponseV11,
): HostSettingsCardState {
  const setup = status.setup;
  if (setup !== null && moveIsPastTheAccept(status)) {
    const { applied, total } = moveItemCounts(status);
    const reason = moveStoppedReason(setup.state);
    if (reason !== null) {
      return { kind: "move_stopped", reason, left: total - applied };
    }
    return { kind: "moving", applied, total };
  }
  const cohort = localRowCohort(status);
  if (cohort.kind === "local") {
    return { kind: "local", verb: cohort.verb ?? "move_to_personal" };
  }
  return status.consent === null
    ? { kind: "other" }
    : { kind: "moved", acceptedAt: status.consent.acceptedAt };
}

export interface HostSettingsRowOption {
  readonly value: "personal" | "local";
  readonly label: string;
  /** The sentence under the name in the menu. Hidden in the closed trigger. */
  readonly detail: string;
  readonly action: "move" | "stop_sharing" | "switch_to_local" | "none";
}

const RUNS_PERSONAL = "Runs Personal";
const RUNS_OWN_SETTINGS = "Runs its own settings, not in Personal yet";

const PERSONAL_OPTION: HostSettingsRowOption = {
  value: "personal",
  label: "Personal",
  detail: RUNS_PERSONAL,
  action: "move",
};

function hostSettingsOptions(
  hostName: string,
  localAction: HostSettingsRowOption["action"],
): readonly HostSettingsRowOption[] {
  return [
    PERSONAL_OPTION,
    {
      value: "local",
      label: hostName,
      detail: "its own settings, not in Personal yet",
      action: localAction,
    },
  ];
}

/**
 * A sandbox's own answer (`environment.host.read@1.2`) to whether its owner,
 * the caller, may switch it to Local now, and the arrangement a switch ends.
 */
export interface LocalSwitchOffer {
  readonly canSwitchToLocal: boolean;
  readonly sharingGeneration: number | null;
}

/** The sharing arrangement a switch would end, while the sandbox offers one. */
export function offeredSharingGeneration(
  offer: LocalSwitchOffer | null,
): number | null {
  return offer === null || !offer.canSwitchToLocal
    ? null
    : offer.sharingGeneration;
}

function sandboxLocalOption(
  hostName: string,
  action: HostSettingsRowOption["action"],
): HostSettingsRowOption {
  return {
    value: "local",
    label: hostName,
    detail: SWITCH_TO_LOCAL_OPTION_DETAIL,
    action,
  };
}

/** The host the row is for: its name, and whether it is a sandbox. */
export interface HostSettingsRowHost {
  readonly name: string;
  readonly isSandbox: boolean;
}

export type HostSettingsRowModel =
  | { readonly kind: "loading" }
  | {
      readonly kind: "team";
      readonly environmentId: string;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly kind: "progress";
      readonly progress: Extract<
        HostSettingsCardState,
        { kind: "moving" | "move_stopped" }
      >;
    }
  | {
      /** A switch to Local the sandbox has not finished: shown, never assumed done. */
      readonly kind: "local_switch";
      readonly state: "fencing" | "cleanup_pending";
    }
  | {
      readonly kind: "select";
      readonly value: "personal" | "local";
      readonly description: string;
      readonly options: readonly HostSettingsRowOption[];
      /** A switch to Local that stopped, in the sandbox's words; null otherwise. */
      readonly notice: string | null;
    };

/**
 * Settings place comes from status; the binding answers only which team. A
 * computer that runs its own settings is in no team, and no binding is read
 * for it (`useEnvironmentHostReadQuery`), so its row does not wait for one.
 *
 * A sandbox's switch to Local is the sandbox's status alone: under way while
 * it says `fencing` or `cleanup_pending`, and Local only once it says
 * `local`, which it answers after authn committed the switch. Local is
 * offered only where the sandbox answers `canSwitchToLocal`; a sandbox is
 * never offered a computer's Stop sharing.
 */
export function hostSettingsRowModel(
  status: EnvironmentStatusResponseV14 | null,
  binding: EnvironmentHostBinding | null,
  host: HostSettingsRowHost,
  offer: LocalSwitchOffer | null,
): HostSettingsRowModel {
  const hostName = host.name;
  if (status === null) return { kind: "loading" };
  const underWay = localSwitchUnderWay(status);
  if (underWay !== null) return { kind: "local_switch", state: underWay };
  if (localRowCohort(status).kind !== "local") {
    const team = teamRowModel(binding);
    if (team !== null) return team;
  }
  const setup = unresolvedSetupText(status);
  if (setup !== null) {
    return {
      kind: "select",
      value: "local",
      description: setup,
      options: [
        { value: "local", label: hostName, detail: setup, action: "none" },
      ],
      notice: null,
    };
  }
  if (status.localSwitch?.state === "local") {
    return {
      kind: "select",
      value: "local",
      description: LOCAL_SANDBOX_LINE,
      options: [PERSONAL_OPTION, sandboxLocalOption(hostName, "none")],
      notice: null,
    };
  }
  const state = hostSettingsCardState(status);
  if (state.kind === "moving" || state.kind === "move_stopped")
    return { kind: "progress", progress: state };
  const value = state.kind === "local" ? "local" : "personal";
  return {
    kind: "select",
    value,
    description: value === "local" ? RUNS_OWN_SETTINGS : RUNS_PERSONAL,
    options: sourceOptions(status, host, value, offer),
    notice: localSwitchNotice(status),
  };
}

function localSwitchUnderWay(
  status: EnvironmentStatusResponseV14,
): "fencing" | "cleanup_pending" | null {
  const state = status.localSwitch?.state;
  return state === "fencing" || state === "cleanup_pending" ? state : null;
}

/** Loading until the binding answers; a team's when it names one. */
function teamRowModel(
  binding: EnvironmentHostBinding | null,
): Extract<HostSettingsRowModel, { kind: "loading" | "team" }> | null {
  if (binding === null) return { kind: "loading" };
  if (!binding.explicit || binding.environment.ownerKind !== "organization")
    return null;
  return {
    kind: "team",
    environmentId: binding.environment.environmentId,
    label: binding.environment.label,
    description: `Runs ${binding.environment.label}`,
  };
}

function localSwitchNotice(
  status: EnvironmentStatusResponseV14,
): string | null {
  const localSwitch = status.localSwitch;
  return localSwitch?.state === "failed"
    ? localSwitchStoppedLine(localSwitch.failure)
    : null;
}

/**
 * A sandbox that offers the switch shows Local as its switch, and one that
 * does not offers no way to Local: the host refuses a computer's Stop on a
 * sandbox. A computer keeps its choices.
 */
function sourceOptions(
  status: EnvironmentStatusResponseV11,
  host: HostSettingsRowHost,
  value: HostSettingsRowOption["value"],
  offer: LocalSwitchOffer | null,
): readonly HostSettingsRowOption[] {
  if (offeredSharingGeneration(offer) !== null)
    return [PERSONAL_OPTION, sandboxLocalOption(host.name, "switch_to_local")];
  const offerStop = !host.isSandbox && planesOfferStopSharing(status.planes);
  return hostSettingsOptions(
    host.name,
    host.isSandbox ? "none" : "stop_sharing",
  ).filter(
    (option) => option.value === value || option.action === "move" || offerStop,
  );
}
