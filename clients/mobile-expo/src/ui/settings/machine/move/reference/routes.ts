import type { MoveDirection } from "@traycer/protocol/environment/move-plan";
import type { ComputerSide } from "@/components/settings/move/one-plan/move-placement";
import type { MoveDestination } from "@/stores/settings/one-plan-move-store";

export type { ComputerSide, MoveDestination, MoveDirection };

/** Null where the computer is already on that side. */
export function moveDirectionOf(
  from: ComputerSide,
  to: MoveDestination,
): MoveDirection | null {
  switch (from) {
    case "local":
      if (to.kind === "personal") return "local_to_personal";
      return to.kind === "team" ? "local_to_team" : null;
    case "personal":
      if (to.kind === "local") return "personal_to_local";
      return to.kind === "team" ? "personal_to_team" : null;
    case "team":
      if (to.kind === "local") return "team_to_local";
      return to.kind === "team" ? "team_to_team" : "team_to_personal";
  }
}

export function isIntoTeam(direction: MoveDirection): boolean {
  return (
    direction === "local_to_team" ||
    direction === "personal_to_team" ||
    direction === "team_to_team"
  );
}

export type MoveMode =
  /** The computer reads its own settings and runs the move. */
  | "live"
  /** The account's stored settings move without the computer. */
  | "stored"
  | "legacy"
  | "needs_update"
  | "waiting"
  | "unreachable";

export function moveMode(input: {
  readonly direction: MoveDirection;
  /** Null until the computer has said what it serves. */
  readonly readsSnapshot: boolean | null;
  readonly executes: boolean | null;
  readonly away: boolean;
}): MoveMode {
  const { direction, readsSnapshot, executes, away } = input;
  if (away && direction === "team_to_local") return "stored";
  if (readsSnapshot === true && executes === true)
    return away ? "unreachable" : "live";
  const known = readsSnapshot !== null && executes !== null;
  if (direction === "team_to_local") return known ? "stored" : "waiting";
  if (known)
    return direction === "local_to_personal" ||
      direction === "personal_to_local"
      ? "legacy"
      : "needs_update";
  return away ? "unreachable" : "waiting";
}
