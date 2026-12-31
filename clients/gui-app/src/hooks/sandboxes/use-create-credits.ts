import { useCallback } from "react";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { sandboxCreateAccount } from "@/lib/sandboxes/sandbox-create-account";
import { accountCredits } from "@/lib/sandboxes/sandbox-payer";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whose credits a create in a configuration draws on; `null` for a team the
 * app cannot name. A team's sandbox is its team's to pay. One of the person's
 * own is the account's its create names; `null` there is the one Settings
 * shows now, which a create not pressed yet takes.
 */
export type CreateCredits = (
  configuration: StageConfiguration,
  account: AccountContext | null,
) => StageConfiguration | null;

export function useCreateCredits(): CreateCredits {
  const chosen = useAccountContextStore((state) => state.accountContext);
  const status = useAuthStore((state) => state.status);
  const teams = useAuthStore((state) => state.shareableTeams);
  return useCallback(
    (configuration, account) =>
      configuration.kind === "team"
        ? configuration
        : accountCredits(
            account ?? sandboxCreateAccount(chosen, status, teams),
            teams,
          ),
    [chosen, status, teams],
  );
}
