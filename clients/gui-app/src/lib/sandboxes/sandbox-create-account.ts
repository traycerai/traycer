import type { AccountContext } from "@traycer/protocol/common/schemas";
import {
  resolveAccountContext,
  useAccountContextStore,
} from "@/stores/auth/account-context-store";
import {
  useAuthStore,
  type AuthStatus,
  type EpicShareableTeam,
} from "@/stores/auth/auth-store";

/**
 * The account a new sandbox of the person's own names as its payer: the one
 * Settings shows. A team they left reads as Personal, as it does there. While
 * their teams are not known the choice goes as it was made, and the server
 * decides whether that team pays.
 */
export function sandboxCreateAccount(
  chosen: AccountContext,
  status: AuthStatus,
  teams: readonly EpicShareableTeam[],
): AccountContext {
  return status === "signed-in"
    ? resolveAccountContext(chosen, new Set(teams.map((team) => team.teamId)))
    : chosen;
}

/** {@link sandboxCreateAccount} at a press, as the key it goes with is minted. */
export function readSandboxCreateAccount(): AccountContext {
  const { status, shareableTeams } = useAuthStore.getState();
  return sandboxCreateAccount(
    useAccountContextStore.getState().accountContext,
    status,
    shareableTeams,
  );
}
