import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  hostSettingsCardState,
  moveItemCounts,
  type HostSettingsCardState,
} from "@/components/settings/panels/host-overview-settings-card-model";
import { moveAwaitsConsent } from "@/lib/environment/move-in-progress";
import type { SavedMove } from "@/stores/settings/settings-environment-pick-store";
import type { Answer } from "../../hosts/live";
import type { ComputerSide } from "./routes";

export type MoveStatus = Answer<"environment.status">;
export type HostBinding = Answer<"environment.host.read">;

/** A move the progress view follows. */
export interface MoveTarget {
  readonly hostId: string;
  readonly hostName: string;
  readonly destinationKind: ComputerSide;
  readonly destinationLabel: string;
  readonly targetEnvironmentId: string | null;
  /** Null for a move this app did not commit, which the status alone tells. */
  readonly commit: {
    readonly acceptanceId: string;
    readonly generation: number;
    /** False while nobody has said whether the move was committed. */
    readonly known: boolean;
  } | null;
  /** How many settings the plan moved; null when this app did not plan it. */
  readonly movedCount: number | null;
}

/** The computer runs what the move was for. */
export function computerOnDestination(
  data: MoveStatus,
  target: MoveTarget,
): boolean {
  const { destinationKind, commit } = target;
  if (commit === null) return runsDestination(data, target);
  if (data.moveDestination !== null) return false;
  if (destinationKind === "local") return localRowCohort(data).kind === "local";
  if (destinationKind === "personal" && localRowCohort(data).kind !== "none")
    return false;
  return (
    data.sharingGeneration !== null &&
    data.sharingGeneration >= commit.generation &&
    data.principal?.kind === destinationKind
  );
}

function runsDestination(data: MoveStatus, target: MoveTarget): boolean {
  switch (target.destinationKind) {
    case "personal":
      return (
        data.principal?.kind === "personal" &&
        localRowCohort(data).kind === "none"
      );
    case "local":
      return localRowCohort(data).kind === "local";
    case "team":
      return (
        data.principal?.kind === "team" &&
        (target.destinationLabel === "Team" ||
          data.principal.teamName === target.destinationLabel)
      );
  }
}

function setupSettled(data: MoveStatus): boolean {
  if (data.setup === null) return true;
  if (data.setup.stage === "done" && data.setup.state === "done") return true;
  return localRowCohort(data).kind === "local" && moveAwaitsConsent(data);
}

export function moveSettled(
  state: HostSettingsCardState,
  data: MoveStatus,
): boolean {
  if (data.moveDestination !== null) return false;
  if (state.kind === "moving" || state.kind === "move_stopped") return false;
  return setupSettled(data);
}

/** Null while a move is still running on the computer. */
export function settledPlacement(data: MoveStatus): ComputerSide | null {
  if (!moveSettled(hostSettingsCardState(data), data)) return null;
  if (localRowCohort(data).kind === "local") return "local";
  return data.principal?.kind ?? null;
}

export function completedMoveCount(status: MoveStatus): number | null {
  const { move } = status;
  if (move?.state === "done" && move.movedItemCount !== undefined)
    return move.movedItemCount;
  const { applied, total } = moveItemCounts(status);
  return applied === total && total > 0 ? total : null;
}

/** The settled computer may be where the move was going, once confirmed. */
export function mayHaveLanded(
  move: SavedMove,
  actual: ComputerSide,
  generation: number | null,
): boolean {
  const advanced = generation !== null && generation >= move.commitGeneration;
  return (
    actual === move.destinationKind &&
    (advanced || (actual === "local" && generation === null))
  );
}

export type BindingVerdict = "waiting" | "matched" | "displaced";

/** Whether the environment the computer names is the one this move chose. */
export function placementVerdict(
  move: SavedMove,
  statusGeneration: number | null,
  binding: HostBinding,
): BindingVerdict {
  if (binding.hostId !== move.hostId) return "waiting";
  if (
    statusGeneration !== null &&
    binding.sharingGeneration !== null &&
    binding.sharingGeneration !== statusGeneration
  )
    return "waiting";
  return binding.explicit === (move.destinationKind === "team") &&
    binding.environment.environmentId === move.targetEnvironmentId
    ? "matched"
    : "displaced";
}

/**
 * A computer past this move's generation was moved again. The same kind of
 * place needs its binding read, since two teams look alike in the status.
 */
export function laterMove(
  target: MoveTarget,
  data: MoveStatus,
): "none" | "displaced" | { readonly generation: number } {
  const { commit, destinationKind } = target;
  const generation = data.sharingGeneration;
  if (
    commit === null ||
    !commit.known ||
    generation === null ||
    generation <= commit.generation
  )
    return "none";
  const actual = settledPlacement(data);
  if (actual === null) return "none";
  if (actual !== destinationKind) return "displaced";
  return actual === "team" && target.targetEnvironmentId !== null
    ? { generation }
    : "none";
}

export function laterMoveVerdict(
  target: MoveTarget,
  generation: number,
  binding: HostBinding,
): BindingVerdict {
  if (
    binding.hostId !== target.hostId ||
    !binding.explicit ||
    binding.environment.ownerKind !== "organization" ||
    (binding.sharingGeneration !== null &&
      binding.sharingGeneration !== generation)
  )
    return "waiting";
  return binding.environment.environmentId === target.targetEnvironmentId
    ? "matched"
    : "displaced";
}
