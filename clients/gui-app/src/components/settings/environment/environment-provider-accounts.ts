import type {
  ProviderId,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentProviderComputer } from "./use-environment-provider-computers";

export type ComputerProviderState = ProvidersListResponse["providers"][number];

/** What an environment's profile list says about its computers' own sign-ins. */
export interface EnvironmentAccounts {
  /** By profile row: the computers whose local sign-in is that same account. */
  readonly accountDetails: ReadonlyMap<string, string>;
  /** Where to manage a computer's own sign-in, for a list with no profiles. */
  readonly noProfilesHint: string | null;
}

const computerNames = new Intl.ListFormat("en", { type: "conjunction" });

export function computerProviderState(
  computer: Pick<EnvironmentProviderComputer, "list"> | undefined | null,
  providerId: ProviderId,
): ComputerProviderState | undefined {
  return computer?.list?.providers.find((row) => row.providerId === providerId);
}

export function environmentProviderAccounts(
  computers: readonly EnvironmentProviderComputer[],
  providerId: ProviderId,
  profileRowsById: ReadonlyMap<string, string>,
): EnvironmentAccounts {
  const computersByProfile = new Map<string, string[]>();
  for (const computer of computers) {
    const state = computerProviderState(computer, providerId);
    if (state?.localSignIn === undefined || !hasLocalSignIn(state)) continue;
    const folded = state.profiles.find(
      (profile) => profile.terminalOnThisComputer === true,
    );
    const rowId =
      folded === undefined ? undefined : foldedRowId(folded, profileRowsById);
    if (rowId === undefined) continue;
    const name = computer.offline
      ? `${computer.name} (offline)`
      : computer.name;
    const names = computersByProfile.get(rowId) ?? [];
    names.push(name);
    computersByProfile.set(rowId, names);
  }
  return {
    accountDetails: new Map(
      [...computersByProfile].map(([id, names]) => [
        id,
        `Also the local sign-in on ${computerNames.format(names)}`,
      ]),
    ),
    noProfilesHint:
      environmentLocalSignInStatus(computers, providerId) === null
        ? null
        : "To manage a computer's own sign-in, use Choose host.",
  };
}

/** A computer also lists a row for a sign-in it could not check, such as an API key. */
function hasLocalSignIn(state: ComputerProviderState): boolean {
  return (
    state.localSignIn?.status === "signed-in" ||
    state.profiles.some((profile) => profile.kind === "ambient")
  );
}

export function matchedHostProfileForRow(
  state: ComputerProviderState | undefined,
  rowKey: string,
  rows: ReadonlyMap<string, string>,
): ProviderProfile | null {
  if (state === undefined) return null;
  for (const profile of state.profiles) {
    if (profile.kind !== "managed") continue;
    if (foldedRowId(profile, rows) === rowKey) return profile;
  }
  return null;
}

function foldedRowId(
  profile: ProviderProfile,
  rows: ReadonlyMap<string, string>,
): string | undefined {
  for (const id of [
    profile.environmentProfileId,
    profile.profileId,
    ...(profile.aliases ?? []),
  ]) {
    if (id === null || id === undefined) continue;
    const row = rows.get(id);
    if (row !== undefined) return row;
  }
  return undefined;
}

export function environmentLocalSignInStatus(
  computers: readonly EnvironmentProviderComputer[],
  providerId: ProviderId,
): "local sign-in" | "not signed in" | null {
  const statesOf = (some: readonly EnvironmentProviderComputer[]) =>
    some.flatMap(
      (computer) => computerProviderState(computer, providerId) ?? [],
    );
  if (statesOf(computers).some(hasLocalSignIn)) return "local sign-in";
  // An offline computer's last answer, or one with the provider off, cannot say
  // that nobody is signed in now.
  const checked = statesOf(
    computers.filter((computer) => !computer.offline),
  ).filter((state) => state.enabled);
  if (
    checked.length > 0 &&
    checked.every((state) => state.localSignIn?.status === "signed-out")
  )
    return "not signed in";
  return null;
}
