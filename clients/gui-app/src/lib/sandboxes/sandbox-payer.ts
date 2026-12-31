import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import type { EpicShareableTeam } from "@/stores/auth/auth-store";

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

/** Whose credits an account stands for; `null` for a team the app cannot name. */
export function accountCredits(
  account: AccountContext,
  teams: readonly EpicShareableTeam[],
): StageConfiguration | null {
  if (account.type === "PERSONAL") return { kind: "personal" };
  const team = teams.find((entry) => entry.teamId === account.teamId);
  return team === undefined
    ? null
    : { kind: "team", teamId: team.teamId, teamName: team.slug };
}
