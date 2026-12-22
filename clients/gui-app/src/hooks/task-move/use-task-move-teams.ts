import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useTaskMoveAvailable } from "@/hooks/task-move/use-task-move-calls";
import type { PermissionRole } from "@/lib/epic-collaborator-roles";

/** Who owns the task now, as the task list row says. */
export interface TaskMoveSource {
  /** The owning team, or `null` for a person's own task. */
  readonly teamId: string | null;
  readonly permissionRole: PermissionRole | null;
}

/** A team a task can move to, as the environment directory names it. */
export interface TaskMoveTeam {
  readonly teamId: string;
  readonly environmentId: string;
  readonly name: string;
}

export interface TaskMoveTeams {
  /** Teams the person holds an Admin or Editor seat in. */
  readonly targets: ReadonlyArray<TaskMoveTeam>;
  /** Teams the person is an Admin of: they may move such a team's task out. */
  readonly adminOf: ReadonlySet<string>;
  /** Whether the directory has answered; both lists are empty until then. */
  readonly known: boolean;
}

const NO_TEAMS: TaskMoveTeams = {
  targets: [],
  adminOf: new Set(),
  known: false,
};

/**
 * The person's seats, from the environment directory the Sharing panel and
 * the environment switcher already read. Empty until it answers.
 */
export function useTaskMoveTeams(enabled: boolean): TaskMoveTeams {
  const environments = useEnvironmentListQuery(enabled).data?.environments;
  if (environments === undefined) return NO_TEAMS;
  const teams = environments.filter(
    (environment) =>
      environment.kind === "team" && environment.ownerKind === "organization",
  );
  return {
    targets: teams
      .filter(
        (environment) =>
          environment.effectiveRole === "admin" ||
          environment.effectiveRole === "editor",
      )
      .map((environment) => ({
        teamId: environment.ownerId,
        environmentId: environment.environmentId,
        name: environment.label,
      })),
    known: true,
    adminOf: new Set(
      teams
        .filter((environment) => environment.effectiveRole === "admin")
        .map((environment) => environment.ownerId),
    ),
  };
}

export function rowAllowsTaskMove(source: TaskMoveSource): boolean {
  return source.teamId === null
    ? source.permissionRole === "owner"
    : source.permissionRole !== null;
}

/**
 * What "Move to…" offers the person: the other teams they hold a seat in
 * and, to an Admin of the team that owns the task, its members
 * (`toPerson`, that team, whose Admin seat makes it one of the targets).
 */
export function taskMoveOfferForSource(
  source: TaskMoveSource,
  teams: TaskMoveTeams,
): {
  readonly targets: ReadonlyArray<TaskMoveTeam>;
  readonly toPerson: TaskMoveTeam | null;
  readonly offered: boolean;
} {
  const targets = teams.targets.filter((team) => team.teamId !== source.teamId);
  if (source.teamId === null) {
    return {
      targets,
      toPerson: null,
      offered: teams.known && targets.length > 0,
    };
  }
  if (!teams.adminOf.has(source.teamId)) {
    return { targets: [], toPerson: null, offered: false };
  }
  const toPerson =
    teams.targets.find((team) => team.teamId === source.teamId) ?? null;
  return {
    targets,
    toPerson,
    offered: teams.known && (targets.length > 0 || toPerson !== null),
  };
}

/**
 * Whether "Move to…" renders an entry in this task's menu. Pass `enabled: false`
 * when another menu section already guarantees the trigger is shown.
 */
export function useTaskMoveMenuVisible(
  taskId: string,
  source: TaskMoveSource,
  enabled: boolean,
): boolean {
  const rowAllows = enabled && rowAllowsTaskMove(source);
  const teams = useTaskMoveTeams(rowAllows);
  const { offered } = taskMoveOfferForSource(source, teams);
  const available = useTaskMoveAvailable(offered ? taskId : null);
  return rowAllows && teams.known && offered && available !== false;
}
