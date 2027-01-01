import { ACCOUNTS_LOADING_HINT } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { namedTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";
import type { ComposerToolbarState } from "@/stores/composer/composer-toolbar-store";

export const CHOOSE_ANOTHER_ACCOUNT_HINT =
  "Choose another account to continue.";

export const OLDER_COMPUTER_ACCOUNT_HINT =
  "That computer cannot use the account this chat pays with. Update Traycer on it, or choose another computer.";

export const ACCOUNT_NOT_CHANGED = "Couldn't change the account.";

/** What picking an account in Settings does: it pays for nothing. */
export const SHOW_CREDIT_FOR = "Show credit for";

/**
 * Why Send waits on the account a Traycer message is paid from; `null` when it
 * does not. Nothing is sent before the account shown is known to be the one
 * charged. A chat that names its account does not wait for the list: the
 * computer checks the name.
 */
export function traycerAccountHint(
  state: Pick<
    ComposerToolbarState,
    "values" | "selection" | "catalog" | "accountChosen"
  >,
): string | null {
  const { selection, catalog } = state;
  const accounts = catalog.traycerAccounts;
  if (selection.harnessId !== "traycer" || accounts === undefined) return null;
  const { profileId } = selection;
  switch (accounts.kind) {
    case "older":
      return profileId === null ? null : OLDER_COMPUTER_ACCOUNT_HINT;
    case "pending":
      return namedTraycerAccount(state.values.selection) === null ||
        (catalog.defaultsSignedOutAccount === true && !state.accountChosen)
        ? ACCOUNTS_LOADING_HINT
        : null;
    case "listed":
      return accounts.rows.some((row) => row.profileId === profileId)
        ? null
        : CHOOSE_ANOTHER_ACCOUNT_HINT;
  }
}
