import { use, useMemo } from "react";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import {
  useDefaultTraycerAccount,
  useNamesTraycerAccounts,
} from "@/hooks/traycer-accounts/use-traycer-accounts";
import { namedTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { accountContextsEqual } from "@/stores/auth/account-context-store";

/**
 * Who pays for a waiting message that names no account, where that is not who
 * pays for its chat (`chat`): the account `recorded` with it, or the team that
 * owns the computer. `null` where it is the same one, while the owner is not
 * known, and on an older computer.
 */
export function useOtherRecordedPayer(
  chat: ChatRunSettings,
  recorded: AccountContext,
): AccountContext | null {
  const hostId = use(TabHostContext);
  const owner = useHostOwner(
    useNamesTraycerAccounts(hostId) === true ? hostId : null,
  );
  const byDefault = useDefaultTraycerAccount();
  return useMemo(() => {
    if (owner === null) return null;
    const ownerTeam: AccountContext | null =
      owner.kind === "team" ? { type: "TEAM", teamId: owner.id } : null;
    const payer = ownerTeam ?? recorded;
    const chatPayer =
      chat.harnessId === "traycer"
        ? (namedTraycerAccount(chat) ?? ownerTeam ?? byDefault)
        : null;
    return chatPayer !== null && accountContextsEqual(chatPayer, payer)
      ? null
      : payer;
  }, [byDefault, chat, owner, recorded]);
}
