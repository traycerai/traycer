import { useCallback } from "react";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxCreateAccount } from "@/lib/sandboxes/sandbox-create-account";
import {
  creditsOfAccount,
  sandboxPayerLost,
} from "@/lib/sandboxes/sandbox-payer";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whose credits a sandbox in a configuration runs on; `null` for a team the
 * app cannot name. A team's sandbox is its team's to pay. One of the person's
 * own is the given account's: the one its create names, or its row does.
 * `null` there is the one Settings shows now, which a create not pressed yet
 * takes.
 */
export type AccountCredits = (
  configuration: StageConfiguration,
  account: AccountContext | null,
) => StageConfiguration | null;

export function useAccountCredits(): AccountCredits {
  const chosen = useAccountContextStore((state) => state.accountContext);
  const status = useAuthStore((state) => state.status);
  const teams = useAuthStore((state) => state.shareableTeams);
  return useCallback(
    (configuration, account) =>
      configuration.kind === "team"
        ? configuration
        : creditsOfAccount(
            account ?? sandboxCreateAccount(chosen, status, teams),
            teams,
          ),
    [chosen, status, teams],
  );
}

/** {@link sandboxPayerLost} for the signed-in person. */
export function useSandboxPayerLost(): (
  summary: Pick<SandboxSummary, "payerTeamId">,
) => boolean {
  const status = useAuthStore((state) => state.status);
  const teams = useAuthStore((state) => state.shareableTeams);
  return useCallback(
    (summary) => sandboxPayerLost(summary, status, teams),
    [status, teams],
  );
}
