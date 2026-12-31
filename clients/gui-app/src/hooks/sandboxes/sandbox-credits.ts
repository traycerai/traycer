import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxConfigurationOf,
  type SandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";

type SandboxCreditsRow = Pick<
  SandboxSummary,
  "environmentId" | "createdBy" | "payerTeamId"
>;

/**
 * Whose credits a listed sandbox runs on, where `sandboxConfigurationOf` says
 * whose sandbox it is: they differ for a person's own sandbox that a team pays
 * for. `null` where the app does not know, or cannot name that team.
 */
export function sandboxCreditsOf(
  summary: SandboxCreditsRow,
  configurations: SandboxConfigurations,
): SandboxPageConfiguration | null {
  const payerTeamId = summary.payerTeamId ?? null;
  if (payerTeamId === null)
    return sandboxConfigurationOf(summary, configurations);
  return (
    configurations.configurations.find(
      (configuration) =>
        configuration.kind === "team" && configuration.teamId === payerTeamId,
    ) ?? null
  );
}
