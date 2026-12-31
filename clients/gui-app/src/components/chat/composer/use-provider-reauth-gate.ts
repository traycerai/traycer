import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useContext, useEffect, useRef } from "react";
import {
  QueryClientContext,
  type Query,
  type QueryCache,
} from "@tanstack/react-query";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import { useListActivity } from "@/components/home/composer/surface-activity-hooks";
import { toast } from "sonner";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderId,
  type ProviderProfile,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useTabProvidersList } from "@/hooks/providers/use-tab-providers-list-query";
import type { ComposerSeedSourceKind } from "@/lib/composer/composer-seed-source";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import {
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
} from "@/lib/providers/provider-ambient-auth";
import {
  removedProfilesForProvider,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";

/**
 * - `provider_unauthenticated`: the ambient/host login itself is signed out
 *   (today's original, single-reason gate) - `profileId` is `null`.
 * - `profile_missing`: the chat's committed `profileId` isn't among this
 *   provider's active profiles - removed/tombstoned, OR the provider's
 *   `providers.list` has SETTLED on no profile support at all for this host
 *   (old host, flag off, or an unsupported provider: a
 *   persisted/memory/default non-null `profileId` must not silently reach the
 *   wire against a no-support host). Never silently falls back to ambient -
 *   blocks send and offers the confirm-first "Continue with local sign-in"
 *   affordance instead, while the Terminal login is signed in.
 * - `profile_unauthenticated`: the profile still exists but its OWN auth
 *   probe is signed out (distinct from the provider-level probe above, which
 *   only reflects the ambient login and must not gate a healthy managed
 *   profile just because ambient happens to be signed out).
 */
export type ProviderReauthReason =
  | "provider_unauthenticated"
  | "profile_missing"
  | "profile_unauthenticated";

export interface ProviderReauthGate {
  readonly providerId: ProviderId | null;
  readonly profileId: string | null;
  readonly state: ProviderCliState | null;
  readonly signedOut: boolean;
  readonly reason: ProviderReauthReason | null;
  /** The matched profile's own label, when one was found (missing has none). */
  readonly profileLabel: string | null;
}

/**
 * Only while the Terminal login is itself signed in: a signed-out Terminal
 * account leaves "Sign in" alone, and the button returns once it is signed in.
 */
export function continueOnTerminalOffered(gate: ProviderReauthGate): boolean {
  return (
    gate.profileId !== null &&
    gate.state !== null &&
    isProviderAmbientAuthenticated(gate.state)
  );
}

/**
 * Connection-level auth gate for the composer's currently-selected provider,
 * scoped to the tab's host. This replaces the per-message re-auth card: auth
 * is a property of `(tabHost, provider)`, not of any one turn, so the live
 * affordance lives here (above the composer) and derives purely from current
 * provider state - no `isLatestTurn`, no per-segment resolution store, no latch.
 *
 * `signedOut` is a pure predicate: a *definitive* probe `unauthenticated`. A
 * transient `unknown` does not flip it (no flicker on the host probe's race);
 * the host poison (`markProviderUnauthenticated`, written the instant it
 * detects a credential failure) guarantees a definitive `unauthenticated` after
 * a real failure, so there is no renderer-side "last turn failed" flag to carry
 * - the `code: "auth"` stream frame drives a plain `providers.list` invalidate
 * and the refetch reads the poison.
 *
 * The gate intentionally does NOT auto-force-refresh on activate: a bare
 * force-refresh bypasses the host poison and re-runs the flaky standalone
 * probe, which on a pure subscription reports `authenticated` while the run
 * 401s - flipping `signedOut` off and flickering the banner. The local Claude
 * banner asks for an ordinary list on return. Only the button forces a probe.
 */
// `settled` distinguishes "the tab-scoped `providers.list` query hasn't
// resolved yet" (a stray non-null `profileId` can't be judged against
// nothing - stays inert) from "it HAS resolved, with no profiles for this
// provider" (a flag-on, capable host always synthesizes at least the ambient
// row - see `resolveProfileWireEntries`/`synthesizeAmbientProfile` on the
// host - so a settled-empty `profiles[]` is a real "no support here" verdict,
// not an unknown one). Once settled, `matchedProfile` naturally resolves to
// `null` whether the provider entry itself is missing or its `profiles[]` is
// merely empty - both cases fall through to `profile_missing` below, exactly
// mirroring `resolveSeededProfileId`'s round-1 fix for the fork-dialog seed
// path.
//
// `authoritative` is the banner-flash fix, and it gates ONLY the
// `profile_missing` conclusion - NOT `profile_unauthenticated`. A fallback
// seed (composer-run-settings-store's epic/global last-run, a landing
// draft's frozen snapshot, a settings-store default, ...) is a PICKER
// DEFAULT, not a chat pin - it can legitimately carry a profileId minted on
// a different host/session that simply doesn't exist here, and accusing a
// non-existent row of being "missing" is always a false alarm that self-
// corrects the instant the chat's own authoritative settings hydrate
// (exactly what painted the "This chat's Codex profile is no longer
// available" flash on a tab switch / fresh chat).
//
// A signed-out profile can still be selected in an existing chat. Its
// banner offers sign-in while the host decides what to do with a send.
//
// `provider_unauthenticated` (the ambient/host-wide probe, keyed on
// `profileId === null`, never a per-chat pin) is unaffected by
// `authoritative` either way.
function deriveReauthReason(input: {
  readonly enabled: boolean;
  readonly authoritative: boolean;
  readonly settled: boolean;
  readonly profileId: string | null;
  readonly state: ProviderCliState | null;
  readonly matchedProfile: ProviderProfile | null;
  readonly pinRemoved: boolean;
}): ProviderReauthReason | null {
  if (!input.enabled) return null;
  if (input.profileId === null) {
    // Ambient/terminal account: reconcile the provider-level probe with the
    // ambient profile row so a definitive logout on either source blocks send,
    // matching the model picker's degraded state (see
    // `isProviderAmbientSignedOut`). Reading only `state.auth` here is what let
    // a doomed turn launch in the convergence window (summary `unavailable`,
    // ambient row already `unauthenticated`).
    return input.state !== null && isProviderAmbientSignedOut(input.state)
      ? "provider_unauthenticated"
      : null;
  }
  if (!input.settled) return null;
  if (input.matchedProfile === null) {
    // A removed account is this computer's own evidence, so it holds a fallback seed
    // too: nothing moves to the Terminal login unasked.
    return input.authoritative || input.pinRemoved ? "profile_missing" : null;
  }
  return profileRowNeedsSignIn(input.matchedProfile)
    ? "profile_unauthenticated"
    : null;
}

/** "Not ready yet" resolves by itself and never blocks a send. */
function profileRowNeedsSignIn(profile: ProviderProfile): boolean {
  return (
    profile.auth.status === "unauthenticated" ||
    profile.personNotice === "needs-sign-in"
  );
}

/** The send button's hint while either composer's gate refuses a send for a sign-in. */
export const SIGNED_OUT_SEND_HINT =
  "Signed out of the provider — sign in to send messages";

/**
 * The gate's verdict over one `providers.list` answer (`undefined` while it
 * has not arrived). The chat composer reads the tab's host; the landing
 * composer reads its placement's.
 */
function resolveProviderReauthGate(input: {
  readonly list: ProvidersListResponse | undefined;
  readonly providerId: ProviderId | null;
  readonly profileId: string | null;
  readonly enabled: boolean;
  readonly authoritative: boolean;
}): ProviderReauthGate {
  const { list, providerId, profileId } = input;
  const providers = list?.providers;
  // `providers.list` always returns every configured provider in one atomic
  // response, so `data !== undefined` is a trustworthy "this provider's entry
  // (or lack of one) is final" signal - mirrors
  // `useResolvedSeededProfileId`'s `settled` derivation.
  const settled = providers !== undefined;
  const state = providers?.find((p) => p.providerId === providerId) ?? null;
  const pin =
    state === null || profileId === null
      ? null
      : resolveProfilePin(
          state.profiles,
          removedProfilesForProvider(list, state.providerId),
          profileId,
        );
  const matchedProfile = pin?.kind === "row" ? pin.profile : null;
  const reason = deriveReauthReason({
    enabled: input.enabled,
    authoritative: input.authoritative,
    settled,
    profileId,
    state,
    matchedProfile,
    pinRemoved: pin?.kind === "removed",
  });
  return {
    providerId,
    profileId,
    state,
    signedOut: reason !== null,
    reason,
    profileLabel: matchedProfile?.label ?? null,
  };
}

/**
 * The landing composer's gate, read through its placement's client: the same
 * verdict, so a signed-out provider is refused before the task is created
 * rather than after its first turn fails. Never authoritative - the landing
 * seed is a picker default (see `deriveReauthReason`) - and without the
 * sign-out toast, which narrates a running chat's connection.
 */
export function useLandingProviderReauthGate(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  profileId: string | null,
  active: boolean,
): ProviderReauthGate {
  const providerId = providerCliIdForHarness(harnessId);
  const enabled = active && providerId !== null;
  const query = useProvidersListForClient(client, {
    enabled,
    subscribed: enabled,
  });
  return resolveProviderReauthGate({
    list: query.data,
    providerId,
    profileId,
    enabled,
    authoritative: false,
  });
}

/** The failed account can need sign-in or have been removed altogether. */
export function useRunReauthGate(
  client: HostClient<HostRpcRegistry> | null,
  run: Pick<ChatRunSettings, "harnessId" | "profileId"> | null,
): ProviderReauthGate {
  const providerId =
    run === null ? null : providerCliIdForHarness(run.harnessId);
  const enabled = providerId !== null;
  const query = useProvidersListForClient(client, {
    enabled,
    subscribed: enabled,
  });
  return resolveProviderReauthGate({
    list: query.data,
    providerId,
    profileId: run?.profileId ?? null,
    enabled,
    authoritative: false,
  });
}

// The live list owns the sign-out, even when the only reader is the
// landing composer or a chat on Work. Only chats that saw it may toast.
type AccountList = Query<ProvidersListResponse>;
interface ClaudeNotice {
  recovered: boolean;
  announced: boolean;
}
const claudeSignOuts = new WeakMap<AccountList, ClaudeNotice>();

function observeSignOut(cache: QueryCache, entry: AccountList): ClaudeNotice {
  const notice = { recovered: false, announced: false };
  claudeSignOuts.set(entry, notice);
  const unsubscribe = cache.subscribe((event) => {
    if (event.query !== entry) return;
    if (event.type === "removed") {
      unsubscribe();
      claudeSignOuts.delete(entry);
    } else if (event.type === "updated" && event.action.type === "success") {
      const claude = entry.state.data?.providers.find(
        (row) => row.providerId === "claude-code",
      );
      if (claude && isProviderAmbientAuthenticated(claude)) {
        notice.recovered = true;
        unsubscribe();
      }
    }
  });
  return notice;
}

function announceSignOut(providerId: ProviderId) {
  reportableErrorToast(
    `${PROVIDER_DISPLAY_NAMES[providerId]} is signed out`,
    undefined,
    {
      title: "Provider signed out",
      message: null,
      code: null,
      source: "Agent",
    },
  );
}

export function useProviderReauthGate(
  harnessId: GuiHarnessId,
  profileId: string | null,
  active: boolean,
  /**
   * The SAME `ComposerSeedSource.kind` the caller's `useComposerToolbarStore`
   * call is fed - `"authoritative"` when `profileId` came from the chat's own
   * authoritative settings (a real pin), anything else when it came from a
   * fallback/picker-default seed. Consuming the identical discriminant (not a
   * separately re-derived `settingsSeed !== null` boolean) keeps this in
   * lockstep with the toolbar store's own seed-validation decision - see the
   * `deriveReauthReason` comment above for why that distinction matters.
   */
  seedKind: ComposerSeedSourceKind,
): ProviderReauthGate {
  const providerId = providerCliIdForHarness(harnessId);
  const enabled = active && providerId !== null;
  const activity = useListActivity(enabled);
  const query = useTabProvidersList(activity);
  const presence = useSurfacePresence(active);
  const gate = resolveProviderReauthGate({
    list: query.data,
    providerId,
    profileId,
    enabled,
    authoritative: seedKind === "authoritative",
  });
  const { state, reason } = gate;

  const cache = useContext(QueryClientContext)?.getQueryCache();
  const { entryHash, data } = query;
  const localClaude = providerId === "claude-code" && profileId === null;
  const signedOut = reason === "provider_unauthenticated";
  const signedIn = state !== null && isProviderAmbientAuthenticated(state);
  const seen = useRef<ClaudeNotice | null>(null);
  const pending = useRef<ProviderId | null>(null);
  const available =
    !query.computerNeeded && (!activity.enabled || query.isEnabled);
  const fetching = localClaude && query.isFetching;
  const failed = localClaude && query.isError;
  useEffect(() => {
    const entry = data && cache?.get<ProvidersListResponse>(entryHash);
    // Losing focus in a split is not a change of computer or account.
    if (
      !localClaude ||
      !entry ||
      seen.current !== claudeSignOuts.get(entry) ||
      !available
    ) {
      seen.current = null;
    }
    if (!active || providerId === null) return;
    if (providerId !== "claude-code") {
      return presence.during(() => {
        if (signedOut && pending.current !== providerId) {
          pending.current = providerId;
          announceSignOut(providerId);
        } else if (signedIn && pending.current === providerId) {
          pending.current = null;
          toast.success(`${PROVIDER_DISPLAY_NAMES[providerId]} reconnected`);
        }
        return undefined;
      });
    }
    if (!localClaude || !available || failed || !cache || !entry) return;
    return presence.during(() => {
      // A kept chat can re-enter before its observer has caught up.
      if (
        cache.get<ProvidersListResponse>(entryHash) !== entry ||
        entry.state.data !== data
      )
        return;
      const notice = claudeSignOuts.get(entry);
      // Switching back during an old read must not arm from stale data.
      if (signedOut && !fetching) {
        pending.current = null;
        if (!notice || notice.recovered) {
          seen.current = observeSignOut(cache, entry);
          announceSignOut(providerId);
        } else {
          seen.current = notice;
        }
      } else if (
        signedIn &&
        notice?.recovered &&
        !notice.announced &&
        seen.current === notice
      ) {
        notice.announced = true;
        toast.success(`${PROVIDER_DISPLAY_NAMES[providerId]} reconnected`);
        seen.current = null;
      }
      return undefined;
    });
  }, [
    active,
    presence,
    cache,
    entryHash,
    data,
    localClaude,
    available,
    failed,
    fetching,
    signedOut,
    signedIn,
    providerId,
  ]);

  return gate;
}
