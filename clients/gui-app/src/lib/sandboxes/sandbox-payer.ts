import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import type { AuthStatus, EpicShareableTeam } from "@/stores/auth/auth-store";

/**
 * The account a listed sandbox of a person's own is paid from. A row without
 * the field is from a server that has every such sandbox paid by its owner.
 */
export function sandboxPayerAccount(
  summary: Pick<SandboxSummary, "payerTeamId">,
): AccountContext {
  const { payerTeamId } = summary;
  return payerTeamId === undefined || payerTeamId === null
    ? { type: "PERSONAL" }
    : { type: "TEAM", teamId: payerTeamId };
}

/** The person's teams; `null` while they are not known. */
export function signedInTeams(state: {
  readonly status: AuthStatus;
  readonly shareableTeams: readonly EpicShareableTeam[];
}): readonly EpicShareableTeam[] | null {
  return state.status === "signed-in" ? state.shareableTeams : null;
}

/**
 * Whether the team a sandbox names as its payer is no longer one of the
 * person's, so it no longer pays: the sandbox stays asleep until its owner
 * changes who does. Never said while the person's teams are not known.
 */
export function sandboxPayerLost(
  summary: Pick<SandboxSummary, "payerTeamId">,
  status: AuthStatus,
  teams: readonly EpicShareableTeam[],
): boolean {
  const payerTeamId = summary.payerTeamId ?? null;
  return (
    payerTeamId !== null &&
    status === "signed-in" &&
    !teams.some((team) => team.teamId === payerTeamId)
  );
}

/** Whose credits an account stands for; `null` for a team the app cannot name. */
export function creditsOfAccount(
  account: AccountContext,
  teams: readonly EpicShareableTeam[],
): StageConfiguration | null {
  if (account.type === "PERSONAL") return { kind: "personal" };
  const team = teams.find((entry) => entry.teamId === account.teamId);
  return team === undefined
    ? null
    : {
        kind: "team",
        teamId: team.teamId,
        teamName: team.slug,
        paysForOwn: true,
      };
}

/** A choice's value for the person's own account; a team's is its id. */
const OWN_ACCOUNT = "own";

/** An account as the value of a control that chooses who pays. */
export function payerChoiceValue(account: AccountContext): string {
  return account.type === "PERSONAL" ? OWN_ACCOUNT : account.teamId;
}

/** {@link payerChoiceValue} read back. */
export function payerOfChoice(value: string): AccountContext {
  return value === OWN_ACCOUNT
    ? { type: "PERSONAL" }
    : { type: "TEAM", teamId: value };
}
