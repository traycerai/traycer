import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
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

// A pane may first mount after the serving stream has closed. Keep the
// receipt with that exact close, without changing transport or sign-in codes.
const chatCloses = new WeakMap<
  FatalErrorDetails,
  {
    attemptId: string | undefined;
    rejectedAfterAdmission: boolean;
  }
>();

export function recordChatClose(
  details: FatalErrorDetails,
  attemptId: string | undefined,
  admitted: boolean,
) {
  const rejectedAfterAdmission =
    admitted &&
    !details.retryable &&
    details.code === "UNAUTHORIZED" &&
    details.reason !== "Host access was revoked";
  if (attemptId || rejectedAfterAdmission)
    chatCloses.set(details, { attemptId, rejectedAfterAdmission });
}

export function chatCloseEvidence(details: FatalErrorDetails) {
  return chatCloses.get(details);
}
