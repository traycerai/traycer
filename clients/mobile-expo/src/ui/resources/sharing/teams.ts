import type {
  EpicCollaboratorsView,
  EpicTeamCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import type { PermissionRole } from "@/lib/epic-collaborator-roles";
import { useEffect, useState } from "react";
import type { ComputerClient } from "../../../client";
import type { AccountReads } from "../../settings/accountReads";

/** A team of the person's, from their sign-in. */
export interface ShareableTeam {
  readonly teamId: string;
  readonly slug: string;
  readonly avatarUrl: string | null;
}

export interface TeamRow {
  readonly key: string;
  readonly teamId: string;
  readonly name: string;
  readonly avatarUrl: string | null;
  /** Null while the task is not shared with the team. */
  readonly shared: {
    readonly role: PermissionRole;
    readonly members: number;
  } | null;
}

const NO_TEAMS: readonly ShareableTeam[] = [];
const answered = new WeakMap<AccountReads, readonly ShareableTeam[]>();

/** Empty until the account answers. The last answer is shown meanwhile. */
export function useShareableTeams(
  computer: ComputerClient,
  wanted: boolean,
): readonly ShareableTeam[] {
  const account = computer.remote === null ? undefined : computer.accountReads;
  const [teams, setTeams] = useState(
    () => (account && answered.get(account)) ?? NO_TEAMS,
  );
  useEffect(() => {
    if (account === undefined || !wanted) return;
    let current = true;
    account.user().then(
      ({ teamSubscriptions }) => {
        const next = teamSubscriptions.map(({ team }) => ({
          teamId: team.id,
          slug: team.slug,
          avatarUrl: team.avatarUrl,
        }));
        answered.set(account, next);
        if (current) setTeams(next);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [account, wanted]);
  return teams;
}

/**
 * Teams with access, then the person's other teams that can be added. A team
 * the task can't be shared with is listed when the task can move to it.
 */
export function teamRows(
  view: Pick<EpicCollaboratorsView, "teams" | "ownerTeam">,
  own: readonly ShareableTeam[],
  canShare: boolean,
  movable: ReadonlySet<string>,
): readonly TeamRow[] {
  const byId = new Map(own.map((team) => [team.teamId, team]));
  const listed = new Set(view.teams.map(({ teamId }) => teamId));
  if (view.ownerTeam !== null) listed.add(view.ownerTeam.teamId);
  return [
    ...view.teams.map((team: EpicTeamCollaboratorView): TeamRow => ({
      key: team.key,
      teamId: team.teamId,
      name: team.teamName,
      avatarUrl: byId.get(team.teamId)?.avatarUrl ?? null,
      shared: { role: team.role, members: team.members.length },
    })),
    ...own
      .filter(
        ({ teamId }) =>
          !listed.has(teamId) && (canShare || movable.has(teamId)),
      )
      .map((team): TeamRow => ({
        key: `unshared-${team.teamId}`,
        teamId: team.teamId,
        name: team.slug,
        avatarUrl: team.avatarUrl,
        shared: null,
      })),
  ];
}

export function teamHint(
  shared: number,
  canShare: boolean,
  canMove: boolean,
): string {
  if (shared === 0) {
    if (!canShare) return "Move the task to one of your teams.";
    return canMove
      ? "Share with one of your teams, or move the task to it."
      : "Share with one of your teams.";
  }
  return `${shared} ${shared === 1 ? "team has" : "teams have"} access.`;
}

export function memberLabel(count: number): string {
  if (count === 0) return "No active members listed";
  return count === 1 ? "1 active member" : `${count} active members`;
}
