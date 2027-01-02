import type { MoveDirection } from "@traycer/protocol/environment/move-plan";

/** The move dialog's plan read (`move-plan`) and its Confirm. */
export const onePlanMoveKeys = {
  placements: (
    session: string,
    opening: number,
    id: string,
    revision: unknown,
  ) =>
    [
      "environment",
      "move",
      "placements",
      session,
      opening,
      id,
      revision,
    ] as const,
  /** One per dialog opening: every opening reads the plan afresh. */
  plan: (input: {
    readonly viewerId: string;
    readonly hostId: string;
    readonly direction: MoveDirection;
    readonly targetTeamId: string | null;
    readonly source: "live" | "stored";
    readonly isThisHost: boolean;
    readonly opening: number;
  }) =>
    [
      "environment",
      "move",
      "one-plan",
      input.viewerId,
      input.hostId,
      input.direction,
      input.targetTeamId,
      input.source,
      input.isThisHost,
      input.opening,
    ] as const,
  verdict: (viewerId: string, hostId: string, acceptanceId: string) =>
    ["environment", "move", "verdict", viewerId, hostId, acceptanceId] as const,
  confirm: () => ["environment.move.onePlan.confirm"] as const,
};
