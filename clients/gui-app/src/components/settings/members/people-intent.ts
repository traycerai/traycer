import {
  sameOwner,
  type EnvironmentVersion,
} from "@traycer/protocol/environment/directory";
import type {
  EnvironmentInvitation,
  EnvironmentInviteOptions,
  RosterChange,
  RosterConfirmation,
  RosterPreview,
} from "@traycer/protocol/environment/environment-operations";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentRole } from "./environment-members";
import type { TeamRole } from "./types";

export function invitationChoices(
  options: EnvironmentInviteOptions,
  teamRole: TeamRole,
  chosen: ReadonlyMap<string, EnvironmentRole>,
  defaultId: string | null,
): EnvironmentInvitation["choices"] {
  const implied = teamRole === "viewer" ? "Viewer" : "Editor";
  return options.options.flatMap(
    ({
      destination,
      editable,
      automatic,
    }): EnvironmentInvitation["choices"] => {
      // The service supplies automatic choices outside the inviter's authority.
      if (!editable) return [];
      const selection = chosen.get(destination.environmentId);
      if (!automatic && !selection) return [];
      return [
        {
          destination,
          role: (selection ?? implied).toLowerCase(),
          lockedDefault: automatic && destination.environmentId === defaultId,
          intent:
            automatic && (!selection || selection === implied)
              ? "automatic"
              : "explicit",
        },
      ];
    },
  );
}

function matchesTarget(a: EnvironmentVersion, b: EnvironmentVersion): boolean {
  return (
    sameOwner(a.owner, b.owner) &&
    a.environmentId === b.environmentId &&
    a.generation === b.generation &&
    a.accessRevision === b.accessRevision &&
    a.directoryRevision === b.directoryRevision &&
    a.audienceRevision === b.audienceRevision &&
    a.rosterRevision === b.rosterRevision
  );
}

export function validateRosterPreview(
  change: RosterChange,
  preview: RosterPreview,
): void {
  const { operation, previewRef, lastEditorConfirmationRequired } = preview;
  if (
    !previewRef ||
    operation.operationId !== change.operationId ||
    operation.fingerprint !== change.fingerprint ||
    operation.actor.personId !== change.actor.personId ||
    operation.actor.seatId !== change.actor.seatId ||
    operation.actor.actingAs !== change.actor.actingAs ||
    !matchesTarget(operation.target, change.target)
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  if (
    change.kind !== "leave" &&
    !preview.capabilities.includes(
      change.kind === "audience" ? "changeAudience" : "managePeople",
    )
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  const self =
    change.kind === "leave" ||
    (change.kind === "role" &&
      change.seatId === change.actor.seatId &&
      change.role === "viewer");
  if (lastEditorConfirmationRequired && !self)
    throw new Error(SETTINGS_REFUSED_MESSAGE);
}

export function rosterConfirmation(
  change: RosterChange,
  preview: RosterPreview,
  confirmed: boolean,
): RosterConfirmation {
  validateRosterPreview(change, preview);
  const { previewRef, lastEditorConfirmationRequired } = preview;
  if (lastEditorConfirmationRequired && !confirmed)
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  return {
    change,
    previewRef,
    lastEditorConfirmed: lastEditorConfirmationRequired,
  };
}
