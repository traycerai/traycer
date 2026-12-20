import { unresolvedSetupText } from "@/components/settings/environment/environment-picker-model";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentStatusResponseV11,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import { planesOfferStopSharing } from "@/components/settings/move/status-planes";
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
export function moveProgressText(
  applied: number,
  total: number,
  destination: string,
): string {
  return total === 0
    ? `Moving this computer's settings to ${destination}`
    : `Moving this computer's settings to ${destination} · ${String(applied)} of ${String(total)} items applied`;
}

/** `Moving stopped: it timed out. 3 items left.`, with no count when no item is left. */
export function moveStoppedText(reason: string, left: number): string {
  if (left <= 0) return `Moving stopped: ${reason}.`;
  return `Moving stopped: ${reason}. ${left === 1 ? "1 item" : `${String(left)} items`} left.`;
}

/**
 * Where a move that is still owing steps is taking the computer, as the
 * computer's status names it (`moveDestination`, set while a one-plan move
 * asked has no verdict yet or a committed one still owes steps): Personal, or
 * a team's name. A move to Local, an empty
 * team name, and a status that names none (an older computer's) have no
 * destination to name.
 */
export function statusDestination(
  status: Pick<EnvironmentStatusResponseV14, "moveDestination">,
): string | null {
  const destination = status.moveDestination;
  if (destination === null) return null;
  switch (destination.kind) {
    case "personal":
      return "Personal";
    case "local":
      return null;
    case "team":
      return destination.teamName === "" ? null : destination.teamName;
  }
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
  const reported = new Set(items.map((item) => `${item.kind}:${item.key}`));
  // A staged operation is a row until authn has it, then an accepted one; one
  // the reader already lists as an item counts once, as that item.
  const rows = status.pendingUploads.filter(
    (row) => !reported.has(`${row.kind}:${row.key}`),
  );
  const applied =
    items.filter((item) => item.status === "applied").length +
    rows.filter((row) => row.receipt === "accepted").length;
  return { applied, total: items.length + rows.length };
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
  readonly action: "move" | "stop_sharing" | "none";
}

const RUNS_PERSONAL = "Runs Personal";
const RUNS_OWN_SETTINGS = "Runs its own settings, not in Personal yet";

function hostSettingsOptions(
  hostName: string,
): readonly HostSettingsRowOption[] {
  return [
    {
      value: "personal",
      label: "Personal",
      detail: RUNS_PERSONAL,
      action: "move",
    },
    {
      value: "local",
      label: hostName,
      detail: "its own settings, not in Personal yet",
      action: "stop_sharing",
    },
  ];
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
      readonly kind: "select";
      readonly value: "personal" | "local";
      readonly description: string;
      readonly options: readonly HostSettingsRowOption[];
    };

/**
 * Settings place comes from status; the binding answers only which team. A
 * computer that runs its own settings is in no team, and no binding is read
 * for it (`useEnvironmentHostReadQuery`), so its row does not wait for one.
 */
export function hostSettingsRowModel(
  status: EnvironmentStatusResponseV11 | null,
  binding: EnvironmentHostBinding | null,
  hostName: string,
): HostSettingsRowModel {
  if (status === null) return { kind: "loading" };
  if (localRowCohort(status).kind !== "local") {
    if (binding === null) return { kind: "loading" };
    if (binding.explicit && binding.environment.ownerKind === "organization") {
      return {
        kind: "team",
        environmentId: binding.environment.environmentId,
        label: binding.environment.label,
        description: `Runs ${binding.environment.label}`,
      };
    }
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
    };
  }
  const state = hostSettingsCardState(status);
  if (state.kind === "moving" || state.kind === "move_stopped")
    return { kind: "progress", progress: state };
  const value = state.kind === "local" ? "local" : "personal";
  const offerStop = planesOfferStopSharing(status.planes);
  return {
    kind: "select",
    value,
    description: value === "local" ? RUNS_OWN_SETTINGS : RUNS_PERSONAL,
    options: hostSettingsOptions(hostName).filter(
      (option) =>
        option.value === value || option.action === "move" || offerStop,
    ),
  };
}
