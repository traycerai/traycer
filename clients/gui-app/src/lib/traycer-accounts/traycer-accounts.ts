import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import {
  accountForTraycerProfileId,
  traycerProfileIdForAccount,
} from "@traycer/protocol/host/traycer-account-profile";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ShownPayer } from "@/lib/traycer-accounts/shown-payer";
import {
  accountContextsEqual,
  resolveAccountContext,
  useAccountContextStore,
} from "@/stores/auth/account-context-store";
import {
  useAuthStore,
  type AuthStatus,
  type EpicShareableTeam,
} from "@/stores/auth/auth-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";

/**
 * The accounts that can pay for a Traycer chat on a computer.
 *
 * - `older`: the computer reads no account from a chat, so the account chosen
 *   in Settings pays.
 * - `pending`: not known yet. Nothing is sent on a guess.
 * - `listed`: one row per account, in the shape of a provider's login, and the
 *   one a chat that names none is paid by.
 *
 * `sentPayer` pays for a message that already went out and may be sent again
 * as it was, whoever would pay for a new one.
 */
export type TraycerAccounts =
  | { readonly kind: "older"; readonly sentPayer?: undefined }
  | { readonly kind: "pending"; readonly sentPayer?: string }
  | {
      readonly kind: "listed";
      readonly rows: readonly ProviderProfile[];
      readonly defaultId: string;
      readonly sentPayer?: string;
    };

export const OLDER_TRAYCER_ACCOUNTS: TraycerAccounts = { kind: "older" };
export const PENDING_TRAYCER_ACCOUNTS: TraycerAccounts = { kind: "pending" };

/** Who can pay on a computer: the person's accounts, or the team that owns it. */
export type TraycerPayers =
  | { readonly kind: "personal-and-seats" }
  | { readonly kind: "owner-team"; readonly teamId: string };

/** The host's refusal of an action that names another account than its chat's. */
export const TRAYCER_ACCOUNT_MISMATCH_CODE = "TRAYCER_ACCOUNT_MISMATCH";

/** `null` while the computer has answered no handshake. */
export function namesTraycerAccounts(
  providersListVersion: SchemaVersion | null,
): boolean | null {
  if (providersListVersion === null) return null;
  const { major, minor } = providersListVersion;
  return major > 10 || (major === 10 && minor >= 26);
}

/**
 * The account a new Traycer chat starts on: the chosen one, a team the person
 * left reading as Personal. While their teams are not known the choice goes as
 * it was made, and the server decides whether that team pays.
 */
export function defaultTraycerAccount(
  chosen: AccountContext,
  status: AuthStatus,
  teams: readonly EpicShareableTeam[],
): AccountContext {
  return status === "signed-in"
    ? resolveAccountContext(chosen, new Set(teams.map((team) => team.teamId)))
    : chosen;
}

/**
 * The last account picked for a Traycer chat. While none was, the one set in
 * Settings: it is what paid until now.
 */
export function chosenTraycerAccount(
  picked: string | null | undefined,
  settings: AccountContext,
): AccountContext {
  const account =
    typeof picked === "string" ? accountForTraycerProfileId(picked) : null;
  return account ?? settings;
}

type NamedTeam = Pick<EpicShareableTeam, "teamId" | "slug">;

export function traycerAccountRow(
  account: AccountContext,
  teams: readonly NamedTeam[],
): ProviderProfile {
  return {
    profileId: traycerProfileIdForAccount(account),
    label: traycerAccountLabel(account, teams),
    kind: "managed",
    authType: "oauth",
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
    enabled: true,
  };
}

/** A team the app cannot name reads "Team", never its id. */
export function traycerAccountLabel(
  account: AccountContext,
  teams: readonly NamedTeam[],
): string {
  if (account.type === "PERSONAL") return "Personal";
  return teams.find((team) => team.teamId === account.teamId)?.slug ?? "Team";
}

export function listTraycerAccounts(input: {
  readonly payers: TraycerPayers;
  readonly chosen: AccountContext;
  readonly teams: readonly EpicShareableTeam[] | null;
}): TraycerAccounts {
  const { payers, teams } = input;
  if (teams === null) return PENDING_TRAYCER_ACCOUNTS;
  if (payers.kind === "owner-team") {
    const row = traycerAccountRow(
      { type: "TEAM", teamId: payers.teamId },
      teams,
    );
    return { kind: "listed", rows: [row], defaultId: row.profileId };
  }
  return {
    kind: "listed",
    rows: [
      traycerAccountRow({ type: "PERSONAL" }, teams),
      ...teams.map(({ teamId }) =>
        traycerAccountRow({ type: "TEAM", teamId }, teams),
      ),
    ],
    defaultId: traycerProfileIdForAccount(
      resolveAccountContext(
        input.chosen,
        new Set(teams.map((team) => team.teamId)),
      ),
    ),
  };
}

/** The account a Traycer chat's settings name; `null` when they name none. */
export function namedTraycerAccount(
  settings: {
    readonly harnessId: GuiHarnessId;
    readonly profileId?: string | null;
  } | null,
): AccountContext | null {
  const profileId = settings?.profileId ?? null;
  return settings?.harnessId === "traycer" && profileId !== null
    ? accountForTraycerProfileId(profileId)
    : null;
}

/**
 * `settings` as a change that stores them must send them: on the account
 * `accounts` shows for a chat that names none. `null` while it is not known.
 */
export function settingsOnShownAccount(
  settings: ChatRunSettings,
  accounts: TraycerAccounts,
): ChatRunSettings | null {
  if (settings.harnessId !== "traycer" || settings.profileId !== null)
    return settings;
  switch (accounts.kind) {
    case "older":
      return settings;
    case "pending":
      return null;
    case "listed":
      return { ...settings, profileId: accounts.defaultId };
  }
}

/** `settings` of a message for a chat on `chat`: the account the chat names pays. */
export function settingsOnChatAccount(
  settings: ChatRunSettings,
  chat: ChatRunSettings | null,
): ChatRunSettings {
  return settings.harnessId === "traycer" &&
    chat !== null &&
    namedTraycerAccount(chat) !== null &&
    settings.profileId !== chat.profileId
    ? { ...settings, profileId: chat.profileId }
    : settings;
}

/**
 * `settings` of a message kept unsent, on the account that pays for its chat
 * (on `chat`) as it stands, whoever paid when it was written; `null` while
 * that is not known.
 */
export function settingsPaidNow(
  settings: ChatRunSettings,
  chat: ChatRunSettings | null,
  { onShownAccount }: Pick<ShownPayer, "onShownAccount">,
): ChatRunSettings | null {
  if (settings.harnessId !== "traycer" || namedTraycerAccount(chat) !== null)
    return settingsOnChatAccount(settings, chat);
  const shown = onShownAccount({ ...settings, profileId: null });
  // An older computer knows no account by name.
  return shown?.profileId === null ? settings : shown;
}

/** Whether a message on `settings` is paid by the account `chat` is on, or by none. */
export function chatPaysFor(
  chat: ChatRunSettings | null,
  settings: ChatRunSettings,
): boolean {
  return (
    namedTraycerAccount(settings) === null ||
    (chat?.harnessId === "traycer" && chat.profileId === settings.profileId)
  );
}

/** Whether `next` takes a chat on `held` off the account that pays for it. */
export function leavesAccount(
  held: ChatRunSettings | null,
  next: ChatRunSettings,
): boolean {
  return namedTraycerAccount(held) !== null && !chatPaysFor(held, next);
}

/** `accounts` where a chat cannot leave the one `settings` name. */
export function onlyNamedAccount(
  accounts: TraycerAccounts,
  settings: ChatRunSettings,
): TraycerAccounts {
  const { profileId } = settings;
  if (
    accounts.kind !== "listed" ||
    profileId === null ||
    namedTraycerAccount(settings) === null
  )
    return accounts;
  return {
    kind: "listed",
    rows: accounts.rows.filter((row) => row.profileId === profileId),
    defaultId: profileId,
  };
}

/** `accounts` for a message that already went out on `sentPayer`, if it did. */
export function accountsOfSent(
  accounts: TraycerAccounts,
  sentPayer: string | null,
): TraycerAccounts {
  return sentPayer === null || accounts.kind === "older"
    ? accounts
    : { ...accounts, sentPayer };
}

/** {@link namesTraycerAccounts} of a computer, by what it last answered. */
export function readNamesTraycerAccounts(
  hostId: string | null,
): boolean | null {
  return namesTraycerAccounts(
    hostId === null
      ? null
      : getNegotiatedHostMethodVersion(hostId, "providers.list"),
  );
}

/** {@link defaultTraycerAccount} at a press. */
export function readDefaultTraycerAccount(): AccountContext {
  const { status, shareableTeams } = useAuthStore.getState();
  return defaultTraycerAccount(
    chosenTraycerAccount(
      useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness
        .traycer,
      useAccountContextStore.getState().accountContext,
    ),
    status,
    shareableTeams,
  );
}

/**
 * Picks the account whose credit Settings and the header show. That one pays
 * for Traycer chats on an older computer alone. Anywhere else the account that
 * paid until now goes on paying for new ones: it becomes the pick, where none
 * was made.
 */
export function showTraycerAccount(
  account: AccountContext,
  hostId: string | null,
): void {
  const { accountContext, setAccountContext } =
    useAccountContextStore.getState();
  const { lastExplicitProfileByHarness, recordExplicitProfilePick } =
    useComposerHarnessMemoryStore.getState();
  if (
    readNamesTraycerAccounts(hostId) !== false &&
    !accountContextsEqual(accountContext, account) &&
    typeof lastExplicitProfileByHarness.traycer !== "string"
  )
    recordExplicitProfilePick(
      "traycer",
      traycerProfileIdForAccount(accountContext),
    );
  setAccountContext(account);
}

/**
 * The account a message on `hostId` is stamped with: the one its chat names,
 * else the default. An older computer is stamped with the Settings account.
 */
export function readMessageAccount(
  settings: {
    readonly harnessId: GuiHarnessId;
    readonly profileId?: string | null;
  } | null,
  hostId: string | null,
): AccountContext {
  const named = namedTraycerAccount(settings);
  if (named !== null) return named;
  return readNamesTraycerAccounts(hostId) === false
    ? useAccountContextStore.getState().accountContext
    : readDefaultTraycerAccount();
}

/**
 * Whether work on `settings` would leave the account they name on `hostId`: an
 * older computer keeps no name, and charges what comes next to the account in
 * Settings.
 */
export function olderComputerLeavesAccount(
  settings: ChatRunSettings,
  hostId: string,
): boolean {
  const named = namedTraycerAccount(settings);
  return (
    named !== null &&
    readNamesTraycerAccounts(hostId) === false &&
    !accountContextsEqual(
      named,
      useAccountContextStore.getState().accountContext,
    )
  );
}

/**
 * `settings` as `hostId` can read them. An older computer knows no account by
 * name: there the message's stamp alone says who pays.
 */
export function settingsForComputer(
  settings: ChatRunSettings,
  hostId: string,
): ChatRunSettings {
  return namedTraycerAccount(settings) !== null &&
    readNamesTraycerAccounts(hostId) === false
    ? { ...settings, profileId: null }
    : settings;
}
