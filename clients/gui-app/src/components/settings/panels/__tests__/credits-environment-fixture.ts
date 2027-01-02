import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import type { CreditsAuthFixture } from "./credits-auth-fixture";

export interface ListedTeam {
  readonly teamId: string;
  readonly environmentId: string;
  readonly label: string;
}

export const ACME: ListedTeam = {
  teamId: "team-1",
  environmentId: "env-acme",
  label: "acme",
};

export const BETA: ListedTeam = {
  teamId: "team-2",
  environmentId: "env-beta",
  label: "beta",
};

/** Answers the environment list with Personal and these teams. */
export function listCreditsEnvironments(
  auth: CreditsAuthFixture,
  teams: readonly ListedTeam[],
): void {
  auth.listEnvironments.mockResolvedValue({
    kind: "ok",
    list: {
      environments: [
        {
          environmentId: "env-personal",
          ownerKind: "user",
          ownerId: "u1",
          roomId: "room-personal",
          label: "Personal",
        },
        ...teams.map((team) => ({
          environmentId: team.environmentId,
          ownerKind: "organization" as const,
          ownerId: team.teamId,
          roomId: `room-${team.environmentId}`,
          label: team.label,
        })),
      ],
    },
  });
  auth.summaryTransport.mockResolvedValue({
    status: 200,
    text: JSON.stringify({
      version: 1,
      summaries: [
        {
          environmentId: "env-personal",
          hostCount: 0,
          effectiveRole: "owner",
          memberCount: null,
        },
        ...teams.map((team) => ({
          environmentId: team.environmentId,
          hostCount: 0,
          effectiveRole: "admin",
          memberCount: 2,
        })),
      ],
    }),
  });
}

/** The person picks Personal in the Environment picker. */
export function pickPersonal(): void {
  useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
}

/** The person picks a team in the Environment picker. */
export function pickTeam(team: ListedTeam): void {
  useSettingsEnvironmentPickStore
    .getState()
    .setPick({ kind: "team", environmentId: team.environmentId });
}

export function resetEnvironmentPick(): void {
  useSettingsEnvironmentPickStore.setState(
    useSettingsEnvironmentPickStore.getInitialState(),
    true,
  );
  pickPersonal();
}
