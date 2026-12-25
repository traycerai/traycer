import type {
  ProviderId,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { providerDisplayName } from "@/lib/provider-ordering";
import { hasUsableCredential } from "@/lib/rate-limit-providers";
import type { EnvironmentProviderComputer } from "./use-environment-provider-computers";

export type ComputerProviderState = ProvidersListResponse["providers"][number];

export interface LocalSignInRow {
  readonly computer: EnvironmentProviderComputer;
  readonly state: ComputerProviderState;
  readonly profile: ProviderProfile | null;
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
): {
  readonly profileDetails: ReadonlyMap<string, string>;
  readonly localSignIns: readonly LocalSignInRow[];
} {
  const computersByProfile = new Map<string, string[]>();
  const localSignIns: LocalSignInRow[] = [];
  for (const computer of computers) {
    const state = computerProviderState(computer, providerId);
    if (state?.localSignIn === undefined) continue;
    const signIn = state.localSignIn;
    const ambient = listedLocalSignIn(state);
    if (signIn.status === "signed-in" || ambient !== undefined) {
      const folded = state.profiles.find(
        (profile) => profile.terminalOnThisComputer === true,
      );
      const rowId =
        folded === undefined ? undefined : foldedRowId(folded, profileRowsById);
      if (rowId !== undefined) {
        const name = computer.offline
          ? `${computer.name} (offline)`
          : computer.name;
        const names = computersByProfile.get(rowId) ?? [];
        names.push(name);
        computersByProfile.set(rowId, names);
      } else {
        const profile = ambient ?? folded;
        if (profile !== undefined)
          localSignIns.push({ computer, state, profile });
      }
    } else if (
      signIn.disabledProfile !== undefined &&
      hasUsableCredential(signIn.disabledProfile.auth.status)
    ) {
      // The computer's own page keeps the switch of an Off sign-in with nobody
      // signed in behind it.
      localSignIns.push({ computer, state, profile: signIn.disabledProfile });
    } else if (signIn.needsSignIn) {
      localSignIns.push({ computer, state, profile: null });
    }
  }
  return {
    profileDetails: new Map(
      [...computersByProfile].map(([id, names]) => [
        id,
        `Also the local sign-in on ${computerNames.format(names)}`,
      ]),
    ),
    localSignIns,
  };
}

/** The local sign-in's own row, which a computer also lists for one it could not check, such as an API key. */
function listedLocalSignIn(
  state: ComputerProviderState,
): ProviderProfile | undefined {
  return state.profiles.find((profile) => profile.kind === "ambient");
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

export function localSignInName(row: LocalSignInRow): string {
  if (row.profile === null) return "Not signed in";
  const identity = row.profile.identity;
  return (
    identity?.email ??
    identity?.tier ??
    (row.profile.kind === "ambient"
      ? row.profile.label
      : providerDisplayName(row.state.providerId))
  );
}

export function environmentLocalSignInStatus(
  computers: readonly EnvironmentProviderComputer[],
  providerId: ProviderId,
): "local sign-in" | "not signed in" | null {
  const statesOf = (some: readonly EnvironmentProviderComputer[]) =>
    some.flatMap(
      (computer) => computerProviderState(computer, providerId) ?? [],
    );
  if (
    statesOf(computers).some(
      (state) =>
        state.localSignIn?.status === "signed-in" ||
        listedLocalSignIn(state) !== undefined,
    )
  )
    return "local sign-in";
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
