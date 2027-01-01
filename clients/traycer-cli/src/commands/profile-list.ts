import {
  isProfileEnabled,
  type ProviderId,
  type ProviderProfile,
  type ProviderProfilePersonNotice,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { traycerProfileIdForAccount } from "@traycer/protocol/host/traycer-account-profile";
import {
  LOCAL_SIGN_IN_LABEL,
  localSignInLabel,
  localSignInOnComputer,
} from "@traycer/protocol/host/agent/gui/profile-label";
import { profileStatusText } from "@traycer-clients/shared/providers/profile-status";
import { GUI_HARNESS_BY_PROVIDER_ID } from "../../../shared/providers/provider-harness-ids";
import {
  describeProvider,
  parseProviderArgument,
  printable,
  readProvidersList,
  type ProviderListState,
} from "../internal/profile-target";
import { readTraycerAccounts } from "../internal/traycer-accounts";
import type { CommandFn } from "../runner/runner";

/**
 * The last three keys are present only when the computer says something
 * through them, so a computer that predates them answers the row without them.
 */
export interface ProfileListRow {
  readonly profileId: string;
  readonly label: string;
  readonly kind: ProviderProfile["kind"];
  readonly email: string | null;
  readonly enabled: boolean;
  readonly authStatus: ProviderProfile["auth"]["status"];
  readonly rateLimitStatus: ProviderProfile["rateLimitStatus"];
  readonly personNotice?: ProviderProfilePersonNotice;
  /** Never on the local sign-in row. */
  readonly terminalOnThisComputer?: true;
  /** The names the account had before it became one row; never empty. */
  readonly otherNames?: readonly string[];
}

export interface ProfileListProvider {
  readonly providerId: ProviderId;
  readonly harnessId: string;
  readonly needsLocalSignIn?: true;
  readonly profiles: readonly ProfileListRow[];
}

/**
 * `traycer profile list [provider]` - the profiles this host holds, as the
 * GUI's provider settings show them: the provider's own CLI login (`ambient`)
 * and each managed profile.
 *
 * With no provider, only providers with an account or a sign-in action are
 * listed. Limit status comes from the host's usage cache. Asked for Traycer
 * alone, it lists who can pay for a chat there, by the ids `--profile` takes.
 */
export function buildProfileListCommand(opts: {
  readonly provider: string | null;
}): CommandFn {
  return async () => {
    const only =
      opts.provider === null ? null : parseProviderArgument(opts.provider);
    const listed = await readProvidersList();
    const list = only === "traycer" ? await withPayers(listed) : listed;
    const states = list.providers.filter((state) =>
      only === null
        ? state.profiles.length > 0 || state.localSignIn?.needsSignIn === true
        : state.providerId === only,
    );
    return {
      data: { providers: states.map(summarizeProvider) },
      human: formatProfileList(states, only, list.offersSignIns === true),
      exitCode: 0,
    };
  };
}

/**
 * Every account runs on the computer's one Traycer sign-in, so each row has
 * that sign-in's state. An older computer says nothing of who can pay.
 */
async function withPayers(
  list: ProvidersListResponse,
): Promise<ProvidersListResponse> {
  const { traycerProfileScope: scope } = list;
  const signIn = list.providers
    .find((state) => state.providerId === "traycer")
    ?.profiles.find((profile) => profile.kind === "ambient");
  if (scope === undefined || signIn === undefined) return list;
  const accounts = await readTraycerAccounts(scope);
  if (accounts === null) return list;
  const profiles = accounts.map(({ account, label }): ProviderProfile => ({
    profileId: traycerProfileIdForAccount(account),
    label,
    kind: "managed",
    authType: signIn.authType,
    auth: signIn.auth,
    identity: null,
    usageUpdatedAt: signIn.usageUpdatedAt,
    rateLimitStatus: signIn.rateLimitStatus,
    rateLimitLimitedScopes: signIn.rateLimitLimitedScopes,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
    enabled: signIn.enabled,
  }));
  return {
    ...list,
    providers: list.providers.map((state) =>
      state.providerId === "traycer" ? { ...state, profiles } : state,
    ),
  };
}

function summarizeProvider(state: ProviderListState): ProfileListProvider {
  return {
    providerId: state.providerId,
    harnessId: GUI_HARNESS_BY_PROVIDER_ID[state.providerId],
    profiles: state.profiles.map(summarizeProfile),
    ...(state.localSignIn?.needsSignIn === true
      ? { needsLocalSignIn: true }
      : {}),
  };
}

/**
 * The fields a row is built from. Structural, because a `providers.list` row
 * and the profile a mutation response echoes are different types that share
 * these; the echo predates `enabled`, which reads as enabled when absent, and
 * carries none of the list's own keys, which read as nothing to say.
 */
type ProfileSummarySource = Pick<
  ProviderProfile,
  "profileId" | "label" | "kind" | "identity" | "auth" | "rateLimitStatus"
> & {
  readonly enabled?: boolean;
  readonly personNotice?: ProviderProfile["personNotice"];
  readonly terminalOnThisComputer?: boolean;
  readonly otherNames?: readonly string[];
};

export function summarizeProfile(
  profile: ProfileSummarySource,
): ProfileListRow {
  return {
    profileId: profile.profileId,
    label:
      profile.kind === "ambient"
        ? localSignInLabel(profile.label)
        : profile.label,
    kind: profile.kind,
    email: profile.identity?.email ?? null,
    enabled: isProfileEnabled(profile),
    authStatus: profile.auth.status,
    rateLimitStatus: profile.rateLimitStatus,
    ...(profile.personNotice === null || profile.personNotice === undefined
      ? {}
      : { personNotice: profile.personNotice }),
    ...(profile.terminalOnThisComputer === true && profile.kind !== "ambient"
      ? { terminalOnThisComputer: true }
      : {}),
    ...(profile.otherNames === undefined || profile.otherNames.length === 0
      ? {}
      : { otherNames: profile.otherNames }),
  };
}

const COLUMNS = ["PROFILE", "LABEL", "ACCOUNT", "STATE", "SIGN-IN", "LIMIT"];

/** `offersSignIns` is the list's own flag, which names where a row with no home is missing. */
function formatProfileList(
  states: readonly ProviderListState[],
  only: ProviderId | null,
  offersSignIns: boolean,
): string {
  if (
    only !== null &&
    states.every(
      (state) =>
        state.profiles.length === 0 && state.localSignIn?.needsSignIn !== true,
    )
  ) {
    return `No profiles for ${describeProvider(only)} on this host.`;
  }
  if (states.length === 0) return "No profiles on this host.";
  return states
    .map((state) =>
      [
        describeProvider(state.providerId),
        ...(state.profiles.length === 0
          ? []
          : formatRows(state.profiles, offersSignIns)),
        ...(state.localSignIn?.needsSignIn === true
          ? ["Not signed in on this computer."]
          : []),
      ].join("\n"),
    )
    .join("\n\n");
}

/** `status` is the app's word for the account, printed in place of the raw sign-in word. */
function cellsOf(row: ProfileListRow, status: string | null): string[] {
  const label =
    row.kind === "ambient" && row.label === LOCAL_SIGN_IN_LABEL
      ? localSignInOnComputer(null)
      : row.label;
  return [
    printable(row.profileId),
    printable(label),
    row.email === null ? "-" : printable(row.email),
    row.enabled ? "enabled" : "disabled",
    status ?? row.authStatus,
    row.rateLimitStatus,
  ];
}

/**
 * What the app draws as a second line under the name: each under the row, at
 * the LABEL column, outside the columns' widths.
 */
function detailLinesOf(row: ProfileListRow): string[] {
  return [
    ...(row.terminalOnThisComputer === true ||
    (row.kind === "ambient" && row.label !== LOCAL_SIGN_IN_LABEL)
      ? [localSignInOnComputer(null)]
      : []),
    ...(row.otherNames === undefined
      ? []
      : [`Also named: ${row.otherNames.map(printable).join(", ")}`]),
  ];
}

function formatRows(
  profiles: readonly ProviderProfile[],
  offersSignIns: boolean,
): string[] {
  const rows = profiles.map(summarizeProfile);
  const cells = profiles.map((profile, index) =>
    cellsOf(rows[index], profileStatusText(profile, offersSignIns)),
  );
  const widths = COLUMNS.map((_, column) =>
    Math.max(...[COLUMNS, ...cells].map((row) => row[column].length)),
  );
  const line = (row: readonly string[]): string =>
    `  ${row.map((cell, column) => cell.padEnd(widths[column])).join("  ")}`.trimEnd();
  const detailIndent = " ".repeat(2 + widths[0] + 2);
  return [
    line(COLUMNS),
    ...rows.flatMap((row, index) => [
      line(cells[index]),
      ...detailLinesOf(row).map((detail) => `${detailIndent}${detail}`),
    ]),
  ];
}
