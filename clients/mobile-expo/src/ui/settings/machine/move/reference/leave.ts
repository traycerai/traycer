import {
  personalLeaveAddress,
  type PersonalLeaveAccountState,
  type PersonalLeaveAccountStates,
} from "@/components/settings/move/personal-leave-model";
import { personalLeaveSignInNotKept } from "@/components/settings/move/personal-leave-copy";
import { resolveProfilePin } from "@/components/providers/provider-profile-model";
import { providerDisplayName } from "@/lib/provider-ordering";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { EnvironmentMovePersonalProfile } from "@traycer/protocol/host/environment/move-contracts";
import type { Remote } from "../../../controls";
import type { Answer } from "../../hosts/live";
import type { ProfileResults, ProfileSignIns } from "./confirm";

export type LeaveRow = EnvironmentMovePersonalProfile;
export type LeaveStates = PersonalLeaveAccountStates;
export type LeaveState = PersonalLeaveAccountState;
export type LeaveProviders = Answer<"providers.list">["providers"];
export { personalLeaveAddress as leaveAddress };

/** The versions that keep Personal's sign-ins on a computer leaving it. */
const FLOORS = [
  {
    method: "environment.move.stopPreview",
    version: { major: 1, minor: 3 },
  },
  { method: "environment.move.stop", version: { major: 1, minor: 2 } },
  { method: "providers.startLogin", version: { major: 1, minor: 5 } },
  { method: "providers.awaitLogin", version: { major: 2, minor: 4 } },
] as const;

export function supportsLeave(remote: Remote): boolean {
  return FLOORS.every((floor) =>
    negotiatedVersionMeetsRequirement(
      remote.unaryVersion(floor.method) ?? undefined,
      floor,
    ),
  );
}

export function leaveSignIns(
  rows: readonly LeaveRow[],
  states: LeaveStates,
): ProfileSignIns {
  return rows
    .filter((row) => row.signIn === "offered")
    .map((row) => ({
      providerId: row.providerId,
      profileId: row.profileId,
      signIn: signInChoiceOf(states.get(personalLeaveAddress(row))),
    }));
}

function signInChoiceOf(
  state: LeaveState | undefined,
): ProfileSignIns[number]["signIn"] {
  if (state?.kind === "signed-in")
    return { kind: "signed-in", admissionId: state.admissionId };
  if (state?.kind === "skip") return { kind: "skip" };
  return { kind: "untouched" };
}

export function signedInRows(
  rows: readonly LeaveRow[],
  states: LeaveStates,
): readonly LeaveRow[] {
  return rows.filter(
    (row) => states.get(personalLeaveAddress(row))?.kind === "signed-in",
  );
}

/** What to say about each fresh sign-in the computer did not keep. */
export function unkeptSignInLines(
  results: ProfileResults,
  signedIn: readonly LeaveRow[],
): readonly string[] {
  const byAddress = new Map(
    signedIn.map((row) => [personalLeaveAddress(row), row]),
  );
  return results.flatMap((result) => {
    if (
      result.signIn !== "sign-in-unavailable" &&
      result.signIn !== "installation-failed" &&
      result.signIn !== "skipped"
    )
      return [];
    const row = byAddress.get(personalLeaveAddress(result));
    return row === undefined
      ? []
      : [
          personalLeaveSignInNotKept(
            row.label,
            providerDisplayName(row.providerId),
            row.shared,
          ),
        ];
  });
}

/** The label of the row each repeated account was first listed under. */
export function sameAccounts(
  rows: readonly LeaveRow[],
  providers: LeaveProviders,
): ReadonlyMap<string, string> {
  const profiles = new Map(
    providers.map((provider) => [provider.providerId, provider.profiles]),
  );
  const first = new Map<string, string>();
  const same = new Map<string, string>();
  for (const row of rows) {
    const pin = resolveProfilePin(
      profiles.get(row.providerId) ?? [],
      [],
      row.profileId,
    );
    if (pin.kind !== "row") continue;
    const account = personalLeaveAddress({
      providerId: row.providerId,
      profileId: pin.profile.profileId,
    });
    const label = first.get(account);
    if (label === undefined) first.set(account, row.label);
    else same.set(personalLeaveAddress(row), label);
  }
  return same;
}
