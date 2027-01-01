import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { accountForTraycerProfileId } from "@traycer/protocol/host/traycer-account-profile";
import {
  profileCommitId,
  resolveProfilePin,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";

/**
 * Validates a seeded/committed `profileId` against a harness's LIVE
 * `profiles[]` before a fork or composer seed carries it forward. This is the
 * seed-time counterpart to `useProviderReauthGate`'s send-time block: a fork
 * dialog seeded fresh from a tombstoned (or never-supported) source has no
 * such gate, so the correction happens here.
 *
 * - `profileId: null` (already ambient) always passes through untouched.
 * - `settled: false` (the `providers.list` query for this provider hasn't
 *   loaded yet) holds the input verbatim - never resets a valid selection
 *   mid-load.
 * - `settled: true` resolves the id through `resolveProfilePin`, an absent list reading as no rows: - a listed id passes, and an alias becomes the id of the row it folded into (the same account); - an id whose account a person removed (`removedProfiles`) is kept as it is, even when the provider has no row left: the picker shows "Was removed" on it and nothing starts on the Terminal login without the person choosing it; - an id found in no row, alias or removed account resolves to ambient (`null`).
 *     A settled-empty list (an old host, or a
 *     host without multi-profile support for this provider) is judged
 *     "unsupported here" the same way: preserving such an id silently ran
 *     the account on ambient while the UI kept claiming the managed profile.
 */
export function resolveSeededProfileId(
  profileId: string | null,
  profiles: ReadonlyArray<ProviderProfile> | undefined,
  removedProfiles: readonly RemovedProviderProfile[],
  settled: boolean,
): string | null {
  const account = accountOnList(profileId, profiles, removedProfiles, settled);
  if (account.kind === "unanswered") return profileId;
  return account.kind === "kept" ? account.profileId : null;
}

/**
 * What a computer's answered list says about an account, by the rule above:
 * `kept` as the id to carry (the Terminal login, a listed row's id, or a
 * removed account as given), or `unlisted`. A shared account's id is the same
 * on every computer of its environment, so another computer can list it too.
 */
export type AccountOnList =
  | { readonly kind: "unanswered" }
  | { readonly kind: "kept"; readonly profileId: string | null }
  | { readonly kind: "unlisted" };

export function accountOnList(
  profileId: string | null,
  profiles: ReadonlyArray<ProviderProfile> | undefined,
  removedProfiles: readonly RemovedProviderProfile[],
  settled: boolean,
): AccountOnList {
  // Who pays for a Traycer chat is the person's account, not a login the list
  // could hold.
  if (profileId === null || accountForTraycerProfileId(profileId) !== null)
    return { kind: "kept", profileId };
  if (!settled) return { kind: "unanswered" };
  const pin = resolveProfilePin(profiles ?? [], removedProfiles, profileId);
  if (pin.kind === "row")
    return { kind: "kept", profileId: profileCommitId(pin.profile) };
  if (pin.kind === "removed") return { kind: "kept", profileId };
  return { kind: "unlisted" };
}
