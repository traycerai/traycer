import { authorizedHomes } from "@/components/environments/authorized-homes";
import { scopedIdentity } from "@/hooks/environment/scoped-authn";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMemo } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxCreateTeams } from "@/components/hosts/sandbox-create-model";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useTeamEnvironmentIds } from "@/hooks/sandboxes/use-team-environment-query";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { wakeString } from "@/lib/sandboxes/sandbox-strings";

export interface SandboxConfigurations {
  readonly scoped?: boolean;
  /** Personal first, then each team the person belongs to, by name. */
  readonly configurations: readonly SandboxPageConfiguration[];
  /** Every team's environment id read so far. */
  readonly teamEnvironmentIds: ReadonlySet<string>;
  /**
   * The person's teams are known and every team has answered, so Personal's
   * rows can be told apart.
   */
  readonly complete: boolean;
  /**
   * Names Personal's rows before the teams answer; nothing is read for it.
   */
  readonly personalEnvironmentId: string | null;
}

/**
 * The configurations a Sandboxes page can show: Personal and each of the
 * person's teams, each team with the environment id its sandbox rows carry.
 */
export function useSandboxConfigurations(): SandboxConfigurations {
  const metadata = useAuthStore((s) =>
    s.status === "signed-in" ? s.contextMetadata : null,
  );
  const labels = useAuthStore((s) => s.shareableTeams);
  const scoped = !!metadata?.directory;
  const userRead = useAuthUser();
  const user = userRead.data ?? null;
  // A pending or failed read, or data kept from before a failed refetch, says nothing about the
  // teams.
  const teamsKnown = !userRead.isPending && !userRead.isError && user !== null;
  const teams = useMemo(() => sandboxCreateTeams(user), [user]);
  const teamIds = useMemo(
    () => (scoped ? [] : teams.map((team) => team.teamId)),
    [teams, scoped],
  );
  const environments = useTeamEnvironmentIds(teamIds);
  const { byTeamId } = environments;
  const complete = teamsKnown && environments.complete;
  // Only what is already cached, never a read of its own.
  const list = useEnvironmentListQuery(false);
  const personalEnvironmentId = list.isError
    ? null
    : (list.data?.environments.find(
        (environment) => environment.ownerKind === "user",
      )?.environmentId ?? null);
  return useMemo(() => {
    if (scoped) {
      const current = scopedIdentity(metadata);
      const homes = current
        ? authorizedHomes(current.directory, labels, current.userId)
        : [];
      const personal = homes.find((home) => home.personal && home.isDefault);
      const configurations: SandboxPageConfiguration[] = homes.map((scope) =>
        scope.personal
          ? { kind: "personal", scope }
          : {
              kind: "team",
              teamId: scope.ownerId,
              teamName: scope.owner,
              environmentId: scope.id,
              scope,
            },
      );
      // Legacy owner-only callers can resolve a Default, never an arbitrary sibling.
      configurations.sort(
        (a, b) => Number(b.scope?.isDefault) - Number(a.scope?.isDefault),
      );
      if (!personal) configurations.unshift({ kind: "personal" });
      else
        configurations.sort(
          (a, b) => Number(b.scope === personal) - Number(a.scope === personal),
        );
      return {
        scoped: true,
        configurations,
        complete: current !== null,
        personalEnvironmentId: personal?.id ?? null,
        teamEnvironmentIds: new Set(
          homes.filter((home) => !home.personal).map((home) => home.id),
        ),
      };
    }
    const configurations: SandboxPageConfiguration[] = [
      { kind: "personal" },
      ...teams.map((team): SandboxPageConfiguration => ({
        kind: "team",
        teamId: team.teamId,
        teamName: team.name,
        environmentId: byTeamId.get(team.teamId) ?? null,
      })),
    ];
    return {
      configurations,
      teamEnvironmentIds: new Set(byTeamId.values()),
      complete,
      personalEnvironmentId,
    };
  }, [
    teams,
    byTeamId,
    complete,
    personalEnvironmentId,
    scoped,
    metadata,
    labels,
  ]);
}

/**
 * The configuration a sandbox row belongs to: the team whose environment it
 * carries; Personal for a row nobody else started, once that is told apart
 * from a team's (a team's pods and a server before `createdBy` carry no
 * creator either): its environment is the person's own, or every team has
 * answered and none is its. `null` where the app does not know whose sandbox
 * it is: a team row whose team is not (yet) among the person's, a row with
 * no creator while the person's teams are unread or a team is unanswered or
 * failed, or a row with no environment id (a server before environments),
 * whose owner the wire leaves unknown.
 */
export function sandboxConfigurationOf(
  summary: Pick<SandboxSummary, "environmentId" | "createdBy">,
  configurations: SandboxConfigurations,
): SandboxPageConfiguration | null {
  if (configurations.scoped) {
    return (
      configurations.configurations.find(
        (item) => item.scope?.id === summary.environmentId,
      ) ?? null
    );
  }
  const team = configurations.configurations.find(
    (configuration) =>
      configuration.kind === "team" &&
      configuration.environmentId !== null &&
      configuration.environmentId === summary.environmentId,
  );
  if (team !== undefined) return team;
  if (summary.createdBy !== null) return null;
  const ownEnvironment =
    summary.environmentId !== null &&
    summary.environmentId === configurations.personalEnvironmentId;
  const teamsTold =
    summary.environmentId !== null &&
    configurations.complete &&
    !configurations.teamEnvironmentIds.has(summary.environmentId);
  return ownEnvironment || teamsTold ? { kind: "personal" } : null;
}

/** The wake string of the sandbox's shape class, from the catalogue. */
export function useSandboxWakeString(summary: SandboxSummary): string | null {
  const catalogue = useSandboxCatalogue(true).data ?? null;
  const provider =
    catalogue?.providers.find(
      (p) => p.provider === summary.provider && p.os.includes(summary.os),
    ) ?? null;
  return provider === null ? null : wakeString(provider.suspendFidelity);
}
