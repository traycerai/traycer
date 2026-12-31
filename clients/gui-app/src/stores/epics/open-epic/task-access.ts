import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

export function actingPermissionRole(
  state: Pick<OpenEpicState, "permissionRole" | "confirmedPermissionRole">,
): PermissionRole | null {
  return state.permissionRole ?? state.confirmedPermissionRole;
}

/**
 * Whether the task itself has answered that this person has no access. False
 * before its first answer.
 */
export function taskRefusesAccess(
  state: Pick<
    OpenEpicState,
    | "accessLost"
    | "snapshotLoaded"
    | "permissionRole"
    | "confirmedPermissionRole"
  >,
): boolean {
  return (
    state.accessLost ||
    (state.snapshotLoaded && actingPermissionRole(state) === null)
  );
}

export function isTaskRefusal(code: string): boolean {
  return code === "FORBIDDEN" || code === "EPIC_ACCESS_DENIED";
}
