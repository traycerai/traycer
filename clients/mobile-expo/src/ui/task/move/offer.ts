import {
  rowAllowsTaskMove,
  taskMoveOfferForSource,
  type TaskMoveTeam,
  type TaskMoveTeams,
} from "@/hooks/task-move/use-task-move-teams";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type { ComputerClient } from "../../../client";
import { useCell } from "../../settings/machine/cell";
import { fleetOf } from "../../settings/machine/fleet";
import type { TaskLive } from "../live";
import { moveIn, peopleCell, useMove } from "./calls";

export type { TaskMoveTeam };

export interface MoveOffer {
  /** Teams the person may move the task to. */
  readonly targets: readonly TaskMoveTeam[];
  /** The owning team, when its members may be asked to take the task. */
  readonly toPerson: TaskMoveTeam | null;
  /** Null while something that decides it is still being read. */
  readonly offered: boolean | null;
  readonly failed: boolean;
  readonly retry: () => void;
}

function teamsOf(
  environments: readonly SettingsEnvironment[] | null,
): TaskMoveTeams {
  const teams = (environments ?? []).filter(
    (environment) =>
      environment.kind === "team" && environment.ownerKind === "organization",
  );
  return {
    known: environments !== null,
    targets: teams
      .filter(
        ({ effectiveRole }) =>
          effectiveRole === "admin" || effectiveRole === "editor",
      )
      .map(({ ownerId, environmentId, label }) => ({
        teamId: ownerId,
        environmentId,
        name: label,
      })),
    adminOf: new Set(
      teams
        .filter(({ effectiveRole }) => effectiveRole === "admin")
        .map(({ ownerId }) => ownerId),
    ),
  };
}

/**
 * Where the person may move the task: their other teams and, for an Admin of
 * the team that owns it, its members. Nothing while a move is under way or
 * while the server starts none.
 */
export function useMoveOffer(
  computer: ComputerClient,
  taskId: string,
  live: TaskLive,
): MoveOffer {
  const signedIn = computer.accountReads !== undefined;
  const environments = useCell(
    signedIn ? fleetOf(computer).environments : null,
  );
  const people = useCell(signedIn ? peopleCell(computer, taskId) : null);
  const current = useMove(computer, taskId, false);
  const owner = people.data?.ownerTeam ?? null;
  const source = {
    teamId: owner?.role === "owner" ? owner.teamId : null,
    permissionRole: grantedRole(live.role),
  };
  const offer = taskMoveOfferForSource(source, teamsOf(environments.data));
  const state = moveIn(current.data)?.state ?? null;
  const starts =
    current.data?.kind === "move" &&
    current.data.startsAllowed &&
    (state === null || state === "done" || state === "cancelled");
  const reads = [environments, people, current];
  const failed = reads.some((read) => read.failed && read.data === null);
  const waiting =
    signedIn &&
    (live.status === "loading" || reads.some((read) => read.data === null));
  const offered =
    waiting || failed
      ? null
      : signedIn && rowAllowsTaskMove(source) && starts && offer.offered;
  return {
    targets: offered === true ? offer.targets : [],
    toPerson: offered === true ? offer.toPerson : null,
    offered,
    failed,
    retry: () => {
      for (const read of reads) void read.refresh();
    },
  };
}
