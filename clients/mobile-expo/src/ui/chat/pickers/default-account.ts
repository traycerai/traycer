import type {
  GuiHarnessId,
  GuiHarnessOption,
} from "@traycer/protocol/host/index";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import {
  firstUsableNamedProfileId,
  isDefinitiveProviderAuthStatus,
  isHarnessRowSignedOut,
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
  usableNamedProfileId,
} from "@traycer-clients/shared/providers/provider-ambient-auth";
import {
  removedProfilesForProvider,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";

type Provider = ProvidersListResponse["providers"][number];

/** What one computer has answered so far, and when. */
export interface Lists {
  readonly hostId: string | null;
  readonly providers: ProvidersListResponse | undefined;
  readonly providersAt: number;
  readonly harnesses: readonly GuiHarnessOption[] | undefined;
  readonly harnessesAt: number;
}

/**
 * The account a new chat starts on while the person has not picked one: their
 * last pick, else the last used here, else a named account when the computer's
 * own sign-in is out. `undefined` leaves the seeded account alone.
 */
export function defaultAccount(
  lists: Lists,
  harnessId: GuiHarnessId,
  seeded: string | null,
): string | null | undefined {
  const providerId = providerCliIdForHarness(harnessId);
  const provider = lists.providers?.providers.find(
    (entry) => entry.providerId === providerId,
  );
  if (provider === undefined) return undefined;
  if (seeded !== null) {
    const pin = resolveProfilePin(
      provider.profiles,
      removedProfilesForProvider(lists.providers, providerId),
      seeded,
    );
    // A removed account asks for a replacement, and one still being checked
    // may turn out fine. Neither moves by itself.
    if (
      pin.kind === "removed" ||
      (pin.kind === "row" &&
        !isDefinitiveProviderAuthStatus(pin.profile.auth.status))
    )
      return undefined;
  }
  const picked = pickOf(harnessId);
  if (picked === null && keepsLocalPick(provider)) return null;
  const named = namedAccount(lists, provider, harnessId, seeded);
  if (named !== null) return named;
  return !newerSignOut(lists, harnessId) &&
    isProviderAmbientAuthenticated(provider)
    ? null
    : undefined;
}

/** The account a switch to this provider starts on. */
export function accountForSwitch(
  lists: Lists,
  harnessId: GuiHarnessId,
): string | null {
  const providerId = providerCliIdForHarness(harnessId);
  const provider = lists.providers?.providers.find(
    (entry) => entry.providerId === providerId,
  );
  return provider === undefined
    ? null
    : namedAccount(lists, provider, harnessId, null);
}

function pickOf(harnessId: GuiHarnessId): string | null | undefined {
  return useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness[
    harnessId
  ];
}

function namedAccount(
  lists: Lists,
  provider: Provider,
  harnessId: GuiHarnessId,
  seeded: string | null,
): string | null {
  const picked = pickOf(harnessId);
  if (picked === null && keepsLocalPick(provider)) return null;
  const usablePick = usableNamedProfileId(provider, picked ?? null);
  if (usablePick !== null) return usablePick;
  const remembered =
    picked === null
      ? null
      : useComposerHarnessMemoryStore
          .getState()
          .resolveLastProfile(lists.hostId, harnessId);
  const signedOut =
    isProviderAmbientSignedOut(provider) ||
    (newerSignOut(lists, harnessId) &&
      provider.localSignIn?.status !== "disabled");
  return (
    usableNamedProfileId(provider, seeded) ??
    usableNamedProfileId(provider, remembered) ??
    (signedOut ? firstUsableNamedProfileId(provider) : null)
  );
}

function keepsLocalPick(provider: Provider): boolean {
  const status = provider.localSignIn?.status;
  return status === undefined
    ? isProviderAmbientAuthenticated(provider)
    : status !== "disabled";
}

/** The harness list, read after the provider list, says the sign-in is out. */
function newerSignOut(lists: Lists, harnessId: GuiHarnessId): boolean {
  return (
    lists.harnessesAt > lists.providersAt &&
    lists.harnesses?.some(
      (harness) =>
        harness.id === harnessId &&
        harness.enabled &&
        isHarnessRowSignedOut(harness),
    ) === true
  );
}
