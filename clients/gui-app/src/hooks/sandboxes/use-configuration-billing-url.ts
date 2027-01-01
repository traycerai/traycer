import { useCallback } from "react";
import { sandboxAddCreditsUrl } from "@/lib/sandboxes/sandbox-row-lines";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The billing page where credits for this configuration are added: the
 * team's billing page for a team sandbox, the person's own for Personal.
 * Unlike `usePlatformBillingUrl`, it follows the staged configuration, not
 * the account context the app has selected, so a team remedy never sends
 * anyone to a Personal top-up: a team missing from the shareable teams is
 * named by the configuration's own team name instead of falling back to it.
 */
export function useConfigurationBillingUrl(
  configuration: StageConfiguration,
): string {
  return useBillingUrlOf()(configuration);
}

/** Asks only once the configuration is known; never builds a page for a guessed one. */
export function useBillingUrlOf(): (
  configuration: StageConfiguration,
) => string {
  const runnerHost = useRunnerHost();
  const teams = useAuthStore((s) => s.shareableTeams);
  return useCallback(
    (configuration: StageConfiguration): string => {
      if (configuration.kind === "personal") {
        return sandboxAddCreditsUrl(runnerHost.signInUrl, configuration);
      }
      const team = teams.find(
        (entry) =>
          entry.teamId === configuration.teamId && entry.slug.length > 0,
      );
      return sandboxAddCreditsUrl(
        runnerHost.signInUrl,
        team ? { ...configuration, teamName: team.slug } : configuration,
      );
    },
    [runnerHost.signInUrl, teams],
  );
}
