import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { usePlatformBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useNamesTraycerAccounts } from "@/hooks/traycer-accounts/use-traycer-accounts";
import { resolvePlatformBillingUrl } from "@/lib/auth/platform-base-url";
import type { HostOwnerRead } from "@/lib/host/host-owner";
import { namedTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The Billing page of the account a chat on `hostId` is charged to when nobody
 * sends from the app. `null` while that account is not known, and for a team
 * whose page cannot be named: the Personal page would be another account's.
 */
export function useChatBillingUrl(
  settings: ChatRunSettings | null,
  hostId: string,
): string | null {
  const { signInUrl } = useRunnerHost();
  const teams = useAuthStore((state) => state.shareableTeams);
  const selected = usePlatformBillingUrl();
  const namesAccounts = useNamesTraycerAccounts(hostId);
  const named = namedTraycerAccount(settings);
  const owner = useHostOwner(named === null ? hostId : null);
  if (settings === null) return null;
  if (
    named === null &&
    (settings.harnessId !== "traycer" || namesAccounts === false)
  )
    return selected;
  const payer = named ?? (namesAccounts === null ? null : accountOf(owner));
  if (
    payer === null ||
    (payer.type === "TEAM" &&
      !teams.some((team) => team.teamId === payer.teamId))
  )
    return null;
  return resolvePlatformBillingUrl(signInUrl, payer, teams);
}

/** Who pays on a computer for a Traycer chat that names no account. */
function accountOf(owner: HostOwnerRead | null): AccountContext | null {
  if (owner === null) return null;
  return owner.kind === "team"
    ? { type: "TEAM", teamId: owner.id }
    : { type: "PERSONAL" };
}
