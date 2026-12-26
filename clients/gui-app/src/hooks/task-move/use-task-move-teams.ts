import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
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
  const environments = useEnvironmentListQuery(enabled ? "while-open" : false)
    .data?.environments;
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

export function taskMoveOfferForSource(
  source: TaskMoveSource,
  teams: TaskMoveTeams,
): {
  readonly targets: ReadonlyArray<TaskMoveTeam>;
  readonly offered: boolean;
} {
  if (source.teamId !== null && !teams.adminOf.has(source.teamId)) {
    return { targets: [], offered: false };
  }
  const targets = teams.targets.filter((team) => team.teamId !== source.teamId);
  return { targets, offered: teams.known && targets.length > 0 };
}
