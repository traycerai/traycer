import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import { openHostPage } from "@/stores/settings/hosts-page-store";
import type { MoveDestination } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/** Where Settings follows a computer: a team by its environment, when known. */
type FollowedPlace =
  | { readonly kind: "local" }
  | { readonly kind: "personal" }
  | { readonly kind: "team"; readonly environmentId: string | null };

/**
 * Settings follows a computer whose move committed: the Environment pick
 * names its destination, and the Hosts page opens on it there. The pick is
 * the window's saved one (`SettingsEnvironmentPickPersistLifecycleBridge`),
 * so a reload opens on the destination too. Opening the page carries the
 * computer into Settings by name, and the page selects it once the
 * destination lists it.
 */
export function followMovedComputer(input: {
  readonly hostId: string;
  readonly hostName: string;
  readonly destination: MoveDestination;
  readonly targetEnvironmentId: string | null;
}): void {
  followComputer(
    input.hostId,
    input.hostName,
    input.destination.kind === "team"
      ? { kind: "team", environmentId: input.targetEnvironmentId }
      : input.destination,
  );
}

/**
 * Settings follows a computer whose lost move turned out never to have
 * committed back to where its status puts it: a team's computer to the team
 * it never left (`sourceEnvironmentId`, the environment the move started
 * from; a status names a team only by its name), a computer with a Local row
 * to its Local page, and any other to Personal.
 */
export function followUnmovedComputer(input: {
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV14;
  readonly sourceEnvironmentId: string | null;
}): void {
  const { status } = input;
  followComputer(
    input.hostId,
    input.hostName,
    status.principal?.kind === "team"
      ? { kind: "team", environmentId: input.sourceEnvironmentId }
      : {
          kind: localRowCohort(status).kind === "local" ? "local" : "personal",
        },
  );
}

function followComputer(
  hostId: string,
  hostName: string,
  place: FollowedPlace,
): void {
  const setPick = useSettingsEnvironmentPickStore.getState().setPick;
  if (place.kind === "local") {
    setPick({ kind: "local", hostId, hostName });
  } else if (place.kind === "personal") {
    setPick({ kind: "personal" });
  } else if (place.environmentId !== null) {
    setPick({ kind: "team", environmentId: place.environmentId });
  }
  openHostPage({
    hostId,
    tab: "overview",
    providerId: null,
    segment: null,
    focusKey: null,
    returnTo: null,
    hostFilter: null,
    hostFilterLabel: null,
  });
}
