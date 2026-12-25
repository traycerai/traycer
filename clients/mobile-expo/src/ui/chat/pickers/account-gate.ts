import type {
  ProviderCliState,
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { useMemo } from "react";
import { useStore } from "zustand";
import {
  providerPackBlocksExecution,
  providerPackPreparingByHarnessId,
  providerPackSendOffReason,
} from "@/components/providers/provider-pack-readiness";
import {
  PROFILE_DISABLED_HINT,
  removedProfilesForProvider,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";
import {
  guiHarnessIdToProviderId,
  providerCliIdForHarness,
  providerDisplayName,
} from "@/lib/provider-ordering";
import {
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
} from "@/lib/providers/provider-ambient-auth";
import { useProviders, type Run } from "./run";

/** Why the chosen account cannot run, or null. */
export interface AccountGate {
  readonly reason:
    | "disabled"
    /** Removed, or never on this computer. */
    | "missing"
    | "account-signed-out"
    | "provider-signed-out";
  readonly providerId: ProviderId;
  readonly provider: ProviderCliState | null;
  readonly profile: ProviderProfile | null;
  /** The computer's own sign-in can stand in for the account. */
  readonly localOffered: boolean;
}

export function useAccountGate(run: Run): AccountGate | null {
  const list = useProviders(run);
  const authoritative = useStore(run.scope, (scope) => scope.authoritative);
  const unknown = useStore(
    run.scope,
    (scope) => scope.pending || scope.awaitsSandbox,
  );
  const { harnessId, profileId } = useStore(
    run.store,
    (state) => state.selection,
  );
  return useMemo(() => {
    const providerId = providerCliIdForHarness(harnessId);
    if (unknown || list === undefined || providerId === null) return null;
    const provider =
      list.providers.find((entry) => entry.providerId === providerId) ?? null;
    const pin = resolveProfilePin(
      provider?.profiles ?? [],
      removedProfilesForProvider(list, providerId),
      profileId,
    );
    const profile = pin.kind === "row" ? pin.profile : null;
    const gate = (reason: AccountGate["reason"]): AccountGate => ({
      reason,
      providerId,
      provider,
      profile,
      localOffered:
        profileId !== null &&
        provider !== null &&
        isProviderAmbientAuthenticated(provider),
    });
    if (profile?.enabled === false) return gate("disabled");
    if (profileId === null)
      return provider !== null && isProviderAmbientSignedOut(provider)
        ? gate("provider-signed-out")
        : null;
    // A default can name an account from another computer. Only the chat's own
    // settings, or a removal this computer knows of, make it missing.
    if (profile === null)
      return authoritative || pin.kind === "removed" ? gate("missing") : null;
    return profile.auth.status === "unauthenticated" ||
      profile.personNotice === "needs-sign-in"
      ? gate("account-signed-out")
      : null;
  }, [list, authoritative, unknown, harnessId, profileId]);
}

/** Why a send must wait, in the words to show beside the button. */
export function useSendBlock(run: Run): { readonly reason: string } | null {
  const gate = useAccountGate(run);
  const list = useProviders(run);
  const { harnessId } = useStore(run.store, (state) => state.selection);
  const accountChosen = useStore(run.store, (state) => state.accountChosen);
  const target = useStore(run.scope, (scope) => scope.target.kind);
  const remote = useStore(run.scope, (scope) => scope.remote);
  const line = useStore(run.scope, (scope) => scope.models.line);
  const awaitsSandbox = useStore(run.scope, (scope) => scope.awaitsSandbox);
  const reason = (() => {
    // The sandbox's own check says whether its agent can run.
    if (awaitsSandbox) return null;
    if (gate?.reason === "disabled") return PROFILE_DISABLED_HINT;
    if (gate?.reason === "missing")
      return "That profile no longer exists. Choose a profile.";
    const preparing = providerPackPreparingByHarnessId(
      list?.providers ?? [],
      line,
    ).get(harnessId);
    if (preparing !== undefined && providerPackBlocksExecution(preparing)) {
      const providerId = guiHarnessIdToProviderId(harnessId);
      return providerPackSendOffReason(
        preparing,
        providerId === null ? harnessId : providerDisplayName(providerId),
      );
    }
    // A running chat's sign-in is the computer's to judge when it runs.
    if (target === "chat") return null;
    if (gate !== null)
      return "Signed out of the provider — sign in to send messages";
    return remote !== null &&
      list === undefined &&
      !accountChosen &&
      providerCliIdForHarness(harnessId) !== null
      ? "Loading accounts"
      : null;
  })();
  return useMemo(() => (reason === null ? null : { reason }), [reason]);
}
