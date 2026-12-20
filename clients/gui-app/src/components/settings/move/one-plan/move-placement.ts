import type { MoveDestination } from "@/stores/settings/one-plan-move-store";

export type ComputerSide = "local" | "personal" | "team";

/** Where a computer is, from the account's environment host lists. */
export type ComputerPlacement =
  | { readonly kind: "pending" }
  | { readonly kind: "unknown" }
  | {
      readonly kind: "placed";
      readonly side: ComputerSide;
      /** The environment the computer is on. Null is Local. */
      readonly environmentId: string | null;
      readonly teamId: string | null;
    };

interface PlacementEnvironment {
  readonly environmentId: string;
  readonly kind: "personal" | "team";
  readonly ownerId: string;
}

/**
 * The computer's side from lists that have answered. A failed or unanswered
 * list is not Local: absence from every answered list is.
 */
export function computerPlacement(input: {
  readonly hostId: string;
  readonly environmentsAnswered: boolean;
  readonly environmentsFailed: boolean;
  readonly environments: readonly PlacementEnvironment[];
  readonly hostsByEnvironmentId: ReadonlyMap<
    string,
    readonly { readonly hostId: string }[]
  >;
  readonly failedEnvironmentIds: ReadonlySet<string>;
}): ComputerPlacement {
  if (!input.environmentsAnswered) {
    return input.environmentsFailed ? { kind: "unknown" } : { kind: "pending" };
  }
  let pending = false;
  for (const env of input.environments) {
    if (input.failedEnvironmentIds.has(env.environmentId)) {
      return { kind: "unknown" };
    }
    if (!input.hostsByEnvironmentId.has(env.environmentId)) pending = true;
  }
  if (pending) return { kind: "pending" };
  const onTeam = input.environments.find(
    (env) =>
      env.kind === "team" &&
      hostsContain(
        input.hostsByEnvironmentId.get(env.environmentId),
        input.hostId,
      ),
  );
  if (onTeam !== undefined) {
    return {
      kind: "placed",
      side: "team",
      environmentId: onTeam.environmentId,
      teamId: onTeam.ownerId,
    };
  }
  const onPersonal = input.environments.find(
    (env) =>
      env.kind === "personal" &&
      hostsContain(
        input.hostsByEnvironmentId.get(env.environmentId),
        input.hostId,
      ),
  );
  if (onPersonal !== undefined) {
    return {
      kind: "placed",
      side: "personal",
      environmentId: onPersonal.environmentId,
      teamId: null,
    };
  }
  return { kind: "placed", side: "local", environmentId: null, teamId: null };
}

function hostsContain(
  hosts: readonly { readonly hostId: string }[] | undefined,
  hostId: string,
): boolean {
  return hosts?.some((host) => host.hostId === hostId) ?? false;
}

/** The computer is already at the destination the review was opened for. */
export function placementMatchesDestination(
  placement: {
    readonly side: ComputerSide;
    readonly teamId: string | null;
  },
  destination: MoveDestination,
): boolean {
  if (placement.side === "local") return destination.kind === "local";
  if (placement.side === "personal") return destination.kind === "personal";
  return (
    destination.kind === "team" &&
    placement.teamId !== null &&
    destination.teamId === placement.teamId
  );
}

/**
 * What a refusal that the computer is not where the review started does next.
 * The environment decides it: two teams are the same side and still different
 * places. Unknown start (no snapshot environment, and not Local) cannot be
 * told apart from the place just read, so another read of that side cannot help.
 */
export function placementAfterRefusal(input: {
  readonly placement: {
    readonly side: ComputerSide;
    readonly environmentId: string | null;
    readonly teamId: string | null;
  };
  readonly startedOn: {
    readonly side: ComputerSide;
    readonly environmentId: string | null;
  };
  readonly destination: MoveDestination;
}): "picker" | "reload" | "refuse" {
  if (placementMatchesDestination(input.placement, input.destination)) {
    return "picker";
  }
  if (input.placement.side !== input.startedOn.side) return "reload";
  if (
    input.startedOn.environmentId !== null &&
    input.placement.environmentId !== input.startedOn.environmentId
  ) {
    return "reload";
  }
  return "refuse";
}
