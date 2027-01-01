import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { ACCOUNTS_LOADING_HINT } from "@/hooks/providers/use-signed-out-terminal-default-account";
import {
  namedTraycerAccount,
  settingsOnShownAccount,
  type TraycerAccounts,
} from "@/lib/traycer-accounts/traycer-accounts";
import type { ComposerToolbarState } from "@/stores/composer/composer-toolbar-store";

export const CHOOSE_ANOTHER_ACCOUNT_HINT =
  "Choose another account to continue.";

/** What a computer says when it refuses a request for its Traycer account. */
const ACCOUNT_REFUSALS: ReadonlySet<string> = new Set([
  CHOOSE_ANOTHER_ACCOUNT_HINT,
  "Another account pays for this chat. Check the account, then try again.",
]);

/** Whether `error` is that refusal, under the code an older or a newer app reads. */
export function isTraycerAccountRefusal(error: unknown): error is HostRpcError {
  return (
    error instanceof HostRpcError &&
    (error.code === "PROFILE_NOT_FOUND" || error.code === "RPC_ERROR") &&
    ACCOUNT_REFUSALS.has(error.message)
  );
}

export const OLDER_COMPUTER_ACCOUNT_HINT =
  "That computer cannot use the account this chat pays with. Update Traycer on it, or choose another computer.";

export const ACCOUNT_OF_CHAT_UNKNOWN =
  "Can't tell which account pays for this chat. Try again when its computer is on, or start a new chat.";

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
  if (accounts.kind !== "pending") return unusableHint(profileId, accounts);
  return namedTraycerAccount(state.values.selection) === null ||
    (catalog.defaultsSignedOutAccount === true && !state.accountChosen)
    ? ACCOUNTS_LOADING_HINT
    : null;
}

/**
 * Why the account `selection` names cannot be picked again; `null` where it can,
 * or where none is named.
 */
export function namedAccountRefusal(
  selection: ComposerToolbarState["selection"],
  accounts: TraycerAccounts | undefined,
): string | null {
  if (accounts === undefined || namedTraycerAccount(selection) === null)
    return null;
  return accounts.kind === "pending"
    ? ACCOUNTS_LOADING_HINT
    : unusableHint(selection.profileId, accounts);
}

/** {@link traycerAccountHint} for a message sent past the message box. */
export function messageAccountHint(
  settings: ChatRunSettings,
  accounts: TraycerAccounts,
): string | null {
  if (settings.harnessId !== "traycer") return null;
  const shown = settingsOnShownAccount(settings, accounts);
  if (shown === null) return ACCOUNTS_LOADING_HINT;
  return accounts.kind === "pending"
    ? null
    : unusableHint(shown.profileId, accounts);
}

function unusableHint(
  profileId: string | null,
  accounts: Exclude<TraycerAccounts, { readonly kind: "pending" }>,
): string | null {
  if (accounts.kind === "older")
    return profileId === null ? null : OLDER_COMPUTER_ACCOUNT_HINT;
  return accounts.rows.some((row) => row.profileId === profileId)
    ? null
    : CHOOSE_ANOTHER_ACCOUNT_HINT;
}
