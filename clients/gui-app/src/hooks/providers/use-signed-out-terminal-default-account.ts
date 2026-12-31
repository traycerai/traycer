import { QueryClientContext } from "@tanstack/react-query";
import { computerAccountView } from "@/lib/sandboxes/account-delivery-timing";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type {
  GuiHarnessId,
  GuiHarnessOption,
} from "@traycer/protocol/host/index";
import {
  isProfileEnabled,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  firstUsableNamedProfileId,
  isDefinitiveProviderAuthStatus,
  isHarnessRowSignedOut,
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
  usableNamedProfileId,
} from "@traycer-clients/shared/providers/provider-ambient-auth";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useGuiHarnessesQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useListActivity } from "@/components/home/composer/surface-activity-hooks";
import type { HostRpcRegistry } from "@/lib/host";
import {
  type ProfilePinResolution,
  removedProfilesForProvider,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";
import {
  providerCliIdForHarness,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import type {
  ComposerToolbarStore,
  DefaultAccount,
} from "@/stores/composer/composer-toolbar-store";

export const ACCOUNTS_LOADING_HINT = "Loading accounts";

/** The most a first message waits, in all, for a computer's accounts to arrive. */
export const DEFAULT_ACCOUNT_SETTLE_WAIT_MS = 5_000;

/** Allow for a cold sign-in check (8–10 seconds) and the next provider poll. */
export const ACCOUNT_PROBE_WAIT_MS = 15_000;

type ProviderRow = ProvidersListResponse["providers"][number];

export interface DeferredDefaultProfileInput {
  /** The message, which waits once; `null` while there is none. */
  readonly requestId: string | null;
  readonly active: boolean;
  readonly hostId: string | null;
  readonly harnessId: GuiHarnessId;
  readonly profileId: string | null;
  readonly accountFollowsDefault: boolean;
  readonly providers: ProvidersListResponse | undefined;
  readonly providerUpdatedAt: number;
  readonly harnesses: readonly GuiHarnessOption[] | undefined;
  readonly catalogUpdatedAt: number;
}

export type DefaultAccountDecision =
  | "waiting"
  | "expiry"
  | "account-positive"
  | "other";

export interface DeferredDefaultProfileResult {
  readonly decision: DefaultAccountDecision;
  readonly profileId: string | null;
  readonly waiting: boolean;
}

function keepsExplicitLocalPin(
  provider: ProvidersListResponse["providers"][number],
): boolean {
  const status = provider.localSignIn?.status;
  if (status === undefined) return isProviderAmbientAuthenticated(provider);
  return status !== "disabled";
}

function defaultProfileId(
  source: {
    readonly provider: ProvidersListResponse["providers"][number];
    readonly catalogSignedOut: boolean;
  },
  seededProfileId: string | null,
  local: string | null,
  explicit: string | null | undefined,
): string | null {
  const { provider, catalogSignedOut } = source;
  // Only an account pick updates the persisted default. A null seed or
  // per-computer memory can come from history without an account choice.
  if (explicit === null && keepsExplicitLocalPin(provider)) return null;
  const picked = usableNamedProfileId(provider, explicit ?? null);
  if (picked !== null) return picked;

  // A pick from another computer may be unavailable here.
  const saved = usableNamedProfileId(provider, seededProfileId);
  const remembered =
    explicit === null ? null : usableNamedProfileId(provider, local);
  const signedOut =
    isProviderAmbientSignedOut(provider) ||
    (catalogSignedOut && provider.localSignIn?.status !== "disabled");
  return (
    saved ??
    remembered ??
    (signedOut ? firstUsableNamedProfileId(provider) : null)
  );
}

interface AccountCatalogEvidence {
  readonly harnesses: readonly GuiHarnessOption[] | undefined;
  readonly catalogUpdatedAt: number;
  readonly providerUpdatedAt: number;
}

export function newerCatalogReportsLocalSignOut(
  evidence: AccountCatalogEvidence,
  harnessId: GuiHarnessId,
): boolean {
  return (
    evidence.catalogUpdatedAt > evidence.providerUpdatedAt &&
    evidence.harnesses?.some(
      (harness) =>
        harness.id === harnessId &&
        harness.enabled &&
        isHarnessRowSignedOut(harness),
    ) === true
  );
}

export function useComposerDefaultProfileId(
  hostId: string | null,
  harnessId: GuiHarnessId,
  source: {
    readonly provider: ProvidersListResponse["providers"][number] | undefined;
    readonly evidence: AccountCatalogEvidence;
  },
  seededProfileId: string | null,
): string | null {
  return useComposerHarnessMemoryStore((state) =>
    source.provider === undefined
      ? null
      : defaultProfileId(
          {
            provider: source.provider,
            catalogSignedOut: newerCatalogReportsLocalSignOut(
              source.evidence,
              harnessId,
            ),
          },
          seededProfileId,
          state.resolveLastProfile(hostId, harnessId),
          state.lastExplicitProfileByHarness[harnessId],
        ),
  );
}

/** The palette must read the model cache of the account a provider switch will use. */
export function useOtherComposerProfiles(
  hostId: string | null,
  current: GuiHarnessId,
  source: {
    readonly list: ProvidersListResponse | undefined;
    readonly evidence: AccountCatalogEvidence;
  },
  enabled: boolean,
): Partial<Record<GuiHarnessId, string>> | null {
  return useComposerHarnessMemoryStore(
    useShallow((state) => {
      const { list, evidence } = source;
      const profiles: Partial<Record<GuiHarnessId, string>> = {};
      if (!enabled) return profiles;
      if (hostId === null || list === undefined) return null;
      for (const provider of list.providers) {
        const harnessId = providerIdToGuiHarnessId(provider.providerId);
        if (
          current === harnessId ||
          providerCliIdForHarness(harnessId) === null
        )
          continue;
        const id = defaultProfileId(
          {
            provider,
            catalogSignedOut: newerCatalogReportsLocalSignOut(
              evidence,
              harnessId,
            ),
          },
          null,
          state.resolveLastProfile(hostId, harnessId),
          state.lastExplicitProfileByHarness[harnessId],
        );
        if (id !== null) profiles[harnessId] = id;
      }
      return profiles;
    }),
  );
}

/**
 * Use the target host's last provider list through refreshes and retry errors.
 * The same cached rows supply the picker and the default account.
 */
export function useSignedOutTerminalDefaultAccount(
  toolbarStore: ComposerToolbarStore,
  active: boolean,
  client: HostClient<HostRpcRegistry> | null,
  target: {
    readonly hostId: string | null;
    readonly waitFrom: "first-list" | "placement";
  },
): boolean {
  const { hostId, waitFrom } = target;
  const harnessId = useStore(
    toolbarStore,
    (state) => state.selection.harnessId,
  );
  const seededProfileId = useStore(toolbarStore, (state) =>
    state.values.selection.harnessId === harnessId
      ? state.values.selection.profileId
      : null,
  );
  const followsDefault = useStore(
    toolbarStore,
    (state) =>
      state.catalog.defaultsSignedOutAccount === true && !state.accountChosen,
  );
  const providerId = providerCliIdForHarness(harnessId);
  const shouldResolve =
    followsDefault && client !== null && providerId !== null;
  const enabled = active && shouldResolve;
  const {
    data,
    dataUpdatedAt: providerUpdatedAt,
    entryHash,
  } = useProvidersListForClient(client, useListActivity(enabled));
  // The toolbar already reads this exact client's catalog. Observe that
  // cache entry so a newer sign-in report can supersede older catalog data.
  const catalog = useGuiHarnessesQueryForClient(client, {
    enabled: false,
    subscribed: enabled,
  });
  const provider = shouldResolve
    ? data?.providers.find((entry) => entry.providerId === providerId)
    : undefined;
  const holdSeed = seedIsHeld(seededPin(data, provider, seededProfileId));
  const evidence: AccountCatalogEvidence = {
    harnesses: catalog.data?.harnesses,
    catalogUpdatedAt: catalog.dataUpdatedAt,
    providerUpdatedAt,
  };
  const profileId = useComposerDefaultProfileId(
    hostId,
    harnessId,
    { provider, evidence },
    seededProfileId,
  );
  const explicitLocalPin = useComposerHarnessMemoryStore(
    (state) => state.lastExplicitProfileByHarness[harnessId] === null,
  );
  const defaultAccount = defaultAccountForComposer({
    provider,
    profileId,
    explicitLocalPin,
    holdSeed,
    catalogSignedOut: newerCatalogReportsLocalSignOut(evidence, harnessId),
  });

  const applying = useApplyDefaultAccount(
    toolbarStore,
    hostId,
    harnessId,
    defaultAccount,
  );
  // A cold list can arrive before either login has a verdict. A known
  // default (including Local) can go ahead without waiting for other probes.
  // Only enabled providers with authPending get the fast follow-up polls.
  const probing = defaultAccount === undefined && pendingAuthCheck(provider);
  // Only draft tiles used to send without a list. Bound their whole wait.
  // Other composers still rely on the query retrying an unanswered first list.
  const needsList = shouldResolve && data === undefined;
  const waiting = useAccountWait(
    shouldResolve && (!needsList || waitFrom === "placement")
      ? JSON.stringify([hostId, harnessId])
      : null,
    ACCOUNT_PROBE_WAIT_MS,
    needsList || probing || applying,
    useState<string | null>(null),
  );
  const ready = !waiting && !(needsList && waitFrom === "first-list");
  const queries = useContext(QueryClientContext);
  useLayoutEffect(() => {
    if (waitFrom !== "first-list") return;
    const selection = { hostId, harnessId, profileId: seededProfileId };
    const settled = probing || applying ? "expiry" : "ready";
    let bypass: "explicit" | "no-default" | "no-client" | null = null;
    if (!shouldResolve) {
      if (toolbarStore.getState().accountChosen) bypass = "explicit";
      else bypass = client ? "no-default" : "no-client";
    }
    computerAccountView(toolbarStore, {
      hostId,
      cache: queries?.getQueryCache(),
      hash: entryHash,
      list: data,
      describe: (list) => accountEvidence(selection, list, false, undefined),
      evidence: () =>
        accountEvidence(
          selection,
          data,
          newerCatalogReportsLocalSignOut(evidence, harnessId),
          holdSeed ? seededProfileId : profileId,
        ),
      result: ready ? settled : "waiting",
      bypass,
    });
  });
  return ready;
}

/** A prestart reads this render's selection, even if layout changes it before paint. */
function useApplyDefaultAccount(
  toolbarStore: ComposerToolbarStore,
  hostId: string | null,
  harnessId: GuiHarnessId,
  profileId: string | null | undefined,
): boolean {
  const account = useMemo(
    () =>
      hostId !== null && profileId !== undefined
        ? { hostId, harnessId, profileId }
        : null,
    [hostId, harnessId, profileId],
  );
  const differs = useStore(
    toolbarStore,
    (state) =>
      account !== null &&
      !state.accountChosen &&
      state.selection.profileId !== account.profileId,
  );
  const [refused, setRefused] = useState<DefaultAccount | null>(null);
  useLayoutEffect(() => {
    toolbarStore.getState().setDefaultAccount(account);
    // A pin or a concurrent pick can win. Respect the store's decision.
    if (
      account === null ||
      toolbarStore.getState().selection.profileId === account.profileId
    )
      return;
    let current = true;
    queueMicrotask(() => {
      if (current) setRefused(account);
    });
    return () => {
      current = false;
    };
  }, [account, toolbarStore]);
  return differs && refused !== account;
}

function pendingAuthCheck(provider: ProviderRow | undefined): boolean {
  return provider?.enabled === true && provider.authPending;
}

/** Keep the first edit armed without starting an agent on a provisional login. */
export function accountPrestartHostId(
  hostId: string | null,
  accountReady: boolean,
): string | null {
  return accountReady ? hostId : null;
}

function defaultAccountForComposer(input: {
  readonly provider: ProvidersListResponse["providers"][number] | undefined;
  readonly profileId: string | null;
  readonly explicitLocalPin: boolean;
  readonly holdSeed: boolean;
  readonly catalogSignedOut: boolean;
}): string | null | undefined {
  const { provider, profileId, explicitLocalPin, holdSeed, catalogSignedOut } =
    input;
  if (holdSeed) return undefined;
  if (
    provider !== undefined &&
    explicitLocalPin &&
    keepsExplicitLocalPin(provider)
  )
    return null;
  if (profileId !== null) return profileId;
  return provider !== undefined &&
    !catalogSignedOut &&
    isProviderAmbientAuthenticated(provider)
    ? null
    : undefined;
}

/** The account a box or a message carries, on the target computer's list. */
function seededPin(
  list: ProvidersListResponse | undefined,
  provider: ProviderRow | undefined,
  seededProfileId: string | null,
): ProfilePinResolution | null {
  return seededProfileId !== null && provider !== undefined
    ? resolveProfilePin(
        provider.profiles,
        removedProfilesForProvider(list, provider.providerId),
        seededProfileId,
      )
    : null;
}

/**
 * Removed picks need the existing replacement prompt. A pending probe also
 * gives us no reason to move a named account onto another login.
 */
function seedIsHeld(pin: ProfilePinResolution | null): boolean {
  return (
    pin?.kind === "removed" ||
    (pin?.kind === "row" &&
      !isDefinitiveProviderAuthStatus(pin.profile.auth.status))
  );
}

/**
 * An account whose folder is not on the computer yet, or whose first check is
 * out. `authPending` covers every account of the provider, so a settled one is
 * told apart by its own status, and a check that ended with no verdict is over.
 */
function accountStillArriving(
  provider: ProviderRow,
  profile: ProviderRow["profiles"][number],
): boolean {
  return (
    isProfileEnabled(profile) &&
    (profile.presence?.kind === "no-home" ||
      (provider.authPending &&
        !isDefinitiveProviderAuthStatus(profile.auth.status)))
  );
}

function rememberedStillArriving(
  provider: ProviderRow,
  profileId: string | null | undefined,
): boolean {
  if (profileId === null || profileId === undefined) return false;
  return provider.profiles.some(
    (profile) =>
      profile.kind === "managed" &&
      (profile.profileId === profileId ||
        profile.aliases?.includes(profileId) === true) &&
      accountStillArriving(provider, profile),
  );
}

/**
 * Whether the rule may still choose another account than it does now. Nobody
 * waits while the computer's own login can answer, unless the account the
 * message carries is itself still arriving.
 */
function defaultStillSettling(input: {
  readonly provider: ProviderRow;
  readonly catalogSignedOut: boolean;
  readonly pin: ProfilePinResolution | null;
  readonly resolved: string | null;
  readonly local: string | null;
  readonly explicit: string | null | undefined;
}): boolean {
  const { provider, catalogSignedOut, pin, resolved, local, explicit } = input;
  if (seedIsHeld(pin))
    return pin?.kind === "row" && accountStillArriving(provider, pin.profile);
  if (resolved !== null) return false;
  if (explicit === null && keepsExplicitLocalPin(provider)) return false;
  if (!catalogSignedOut && isProviderAmbientAuthenticated(provider))
    return false;
  return (
    provider.authPending ||
    isProviderAmbientSignedOut(provider) ||
    (catalogSignedOut && provider.localSignIn?.status !== "disabled") ||
    rememberedStillArriving(provider, explicit) ||
    (explicit !== null && rememberedStillArriving(provider, local))
  );
}

/**
 * Applies the composer's default-account rule to a first message that had no
 * account chosen at Send, once the list of the computer it goes to is there.
 * The account the message carries came from another computer's list, so it is
 * only the rule's seed. A message waits {@link DEFAULT_ACCOUNT_SETTLE_WAIT_MS}
 * at most, pauses included; with no list by then it goes out as it was sent.
 */
export function useDeferredDefaultProfileId(
  input: DeferredDefaultProfileInput,
  expiration: AccountWaitExpiration,
): DeferredDefaultProfileResult {
  const {
    requestId,
    active,
    hostId,
    harnessId,
    profileId,
    accountFollowsDefault,
    providers,
    providerUpdatedAt,
    harnesses,
    catalogUpdatedAt,
  } = input;
  const providerId = providerCliIdForHarness(harnessId);
  const needsDefault =
    active && hostId !== null && accountFollowsDefault && providerId !== null;
  const provider = needsDefault
    ? providers?.providers.find((entry) => entry.providerId === providerId)
    : undefined;
  const evidence: AccountCatalogEvidence = {
    harnesses,
    catalogUpdatedAt,
    providerUpdatedAt,
  };
  const pin = seededPin(providers, provider, profileId);
  const resolved = useComposerDefaultProfileId(
    hostId,
    harnessId,
    { provider, evidence },
    profileId,
  );
  const { local, explicit } = useComposerHarnessMemoryStore(
    useShallow((state) => ({
      local: state.resolveLastProfile(hostId, harnessId),
      explicit: state.lastExplicitProfileByHarness[harnessId],
    })),
  );
  const catalogSignedOut = newerCatalogReportsLocalSignOut(evidence, harnessId);
  const settling =
    needsDefault &&
    (providers === undefined ||
      (provider !== undefined &&
        defaultStillSettling({
          provider,
          catalogSignedOut,
          pin,
          resolved,
          local,
          explicit,
        })));
  const waiting = useAccountWait(
    settling ? requestId : null,
    DEFAULT_ACCOUNT_SETTLE_WAIT_MS,
    settling,
    expiration,
  );
  const held = seedIsHeld(pin);
  return {
    profileId: provider === undefined || held ? profileId : resolved,
    waiting,
    decision: accountDecision({
      waiting,
      expired: settling && requestId !== null && expiration[0] === requestId,
      provider,
      held,
      resolved,
      catalogSignedOut,
    }),
  };
}

// A list can settle without confirming any login, for example on removal.
function accountDecision(input: {
  waiting: boolean;
  expired: boolean;
  provider: ProviderRow | undefined;
  held: boolean;
  resolved: string | null;
  catalogSignedOut: boolean;
}): DefaultAccountDecision {
  if (input.waiting) return "waiting";
  if (input.expired) return "expiry";
  if (input.held || !input.provider) return "other";
  if (
    input.resolved !== null ||
    (!input.catalogSignedOut && isProviderAmbientAuthenticated(input.provider))
  )
    return "account-positive";
  return "other";
}

type AccountWaitExpiration = readonly [
  expired: string | null,
  setExpired: (id: string | null) => void,
];

/** Whether `requestId` is still inside its one wait, which a pause does not extend. */
function useAccountWait(
  requestId: string | null,
  budgetMs: number,
  pending: boolean,
  [expired, setExpired]: AccountWaitExpiration,
): boolean {
  const deadline = useRef<{
    readonly requestId: string;
    readonly at: number;
  } | null>(null);
  const settled = requestId !== null && !pending;
  if (settled && expired !== null) setExpired(null);
  const waitingFor = requestId === expired ? null : requestId;
  useEffect(() => {
    // A definite answer ends the probe. A paused box or deferred message
    // passes a null request instead and keeps its original deadline.
    if (settled) {
      deadline.current = null;
      return;
    }
    if (waitingFor === null) return;
    if (deadline.current?.requestId !== waitingFor)
      deadline.current = {
        requestId: waitingFor,
        at: Date.now() + budgetMs,
      };
    const timer = window.setTimeout(
      () => {
        setExpired(waitingFor);
      },
      Math.max(0, deadline.current.at - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [settled, waitingFor, budgetMs, setExpired]);
  return pending && waitingFor !== null;
}

// Project only the account state. A carried login can still be waiting for
// its folder even while another login in the same response is usable.
export function accountEvidence(
  input: Pick<
    DeferredDefaultProfileInput,
    "hostId" | "harnessId" | "profileId"
  >,
  list: ProvidersListResponse | undefined,
  catalogVeto: boolean,
  selected: string | null | undefined,
) {
  const { hostId, harnessId, profileId } = input;
  const row = list?.providers.find(
    (item) => item.providerId === providerCliIdForHarness(harnessId),
  );
  const memory = useComposerHarnessMemoryStore.getState();
  const explicit = memory.lastExplicitProfileByHarness[harnessId];
  const local = memory.resolveLastProfile(hostId, harnessId);
  const held = seedIsHeld(seededPin(list, row, profileId));
  let choice = selected;
  if (choice === undefined) {
    choice =
      !row || held
        ? profileId
        : defaultProfileId(
            { provider: row, catalogSignedOut: catalogVeto },
            profileId,
            local,
            explicit,
          );
  }
  const pendingPick =
    row && !choice && explicit !== null
      ? [explicit, local].find((id) => rememberedStillArriving(row, id))
      : null;
  const target = choice ?? pendingPick;
  return describeTarget(row, target, catalogVeto);
}

function describeTarget(
  row: ProviderRow | undefined,
  target: string | null | undefined,
  catalogVeto: boolean,
) {
  const named = !!target;
  const profile = named
    ? row?.profiles.find(
        (p) => p.profileId === target || p.aliases?.includes(target),
      )
    : undefined;
  const presence =
    profile?.presence?.kind ?? (profile ? "unspecified" : "absent");
  return {
    choice: named ? "named" : "ambient",
    presence: row && !named ? "ambient" : presence,
    auth: named ? (profile?.auth.status ?? "unknown") : ambientStatus(row),
    pending: row?.authPending === true,
    disabled: isTargetDisabled(row, named, profile?.enabled),
    catalogVeto,
  } as const;
}
function ambientStatus(row: ProviderRow | undefined) {
  return row?.localSignIn?.status ?? row?.auth.status ?? "unknown";
}

function isTargetDisabled(
  row: ProviderRow | undefined,
  named: boolean,
  enabled: boolean | undefined,
) {
  return (
    row?.enabled === false ||
    enabled === false ||
    (!named && row?.localSignIn?.status === "disabled")
  );
}
