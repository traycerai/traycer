import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useAuthStore, type AuthStatus } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

interface SettingsPageHost {
  readonly hostId: string | null;
  readonly followsServing?: true;
}

export interface SettingsEnvironmentDefaultHost {
  readonly hostId: string | null;
  readonly isOwnComputer: boolean;
  readonly followsOwnTarget?: boolean;
}

export interface SettingsEnvironmentHostOption {
  readonly hostId: string;
  readonly isLocalMachine: boolean;
  readonly registered: boolean;
  readonly sandbox: HostScopeOption["sandbox"];
  readonly entry?: HostScopeOption["entry"];
}

export interface SettingsEnvironmentHostList {
  readonly hosts: readonly SettingsEnvironmentHostOption[];
  readonly isLoading: boolean;
  readonly listsFailed: boolean;
  readonly localHost?: {
    readonly takingDown: boolean;
  };
}

export const SettingsDefaultHost = createContext<SettingsPageHost | null>(null);

/**
 * The page's host is the computer that serves the app, for as long as
 * Settings is open: when the app moves to another computer, or to Traycer
 * cloud, the page stays and reads the one that serves now.
 */
export function useOpenSettingsHost(): SettingsPageHost {
  const hostId = useEffectiveHostId();
  const parent = useContext(SettingsDefaultHost);
  const local = useMemo(
    (): SettingsPageHost => ({ hostId, followsServing: true }),
    [hostId],
  );
  return parent ?? local;
}

export function useSettingsDefaultHostId(
  effectiveHostId: string | null,
): string | null {
  const page = useContext(SettingsDefaultHost);
  return page === null ? effectiveHostId : page.hostId;
}

function isListedTargetOwn(
  target: SettingsEnvironmentHostOption,
  lease: HostLeaseSnapshot | null,
  knownOwn: boolean,
): boolean {
  if (target.sandbox !== null) return false;
  if (target.isLocalMachine || knownOwn) return true;
  return target.entry === null && lease !== null;
}

function isUnlistedTargetOwn(input: {
  readonly list: SettingsEnvironmentHostList;
  readonly targetHostId: string;
  readonly lease: HostLeaseSnapshot | null;
  readonly departedHostIds: readonly string[];
  readonly knownOwn: boolean;
  readonly wasRegistered: boolean;
}): boolean {
  if (input.list.isLoading || input.list.listsFailed) return true;
  if (input.lease === null) return false;
  if (input.lease.status !== "dead") return true;
  if (input.wasRegistered) return false;
  return input.knownOwn || input.departedHostIds.includes(input.targetHostId);
}

/**
 * Settings holds `targetHostId` as this window's own computer whenever a
 * non-sandbox row still lists it (as local, previously observed own, or
 * registry-only with a lease), whenever either host list is loading or failed,
 * or whenever its lease is not `dead` (`ready`, `degraded`,
 * `restarting-expected`, or `connecting`), releasing it only on sign-out,
 * viewer or target change, local teardown, an explicit `removed` lease, or a
 * `dead` lease once both settled lists omit it (or a `dead` foreign target with
 * no prior local evidence).
 */
export function isOwnEnvironmentTarget(input: {
  readonly list: SettingsEnvironmentHostList;
  readonly targetHostId: string | null;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly departedHostIds: readonly string[];
  readonly ownTargetHostId: string | null;
  readonly registeredTargetHostId: string | null;
  readonly localHostTakingDown: boolean;
}): boolean {
  const { list, targetHostId } = input;
  if (targetHostId === null || input.localHostTakingDown) return false;
  const lease =
    input.leases.find((entry) => entry.hostId === targetHostId) ?? null;
  if (lease?.dead?.reason === "removed") return false;
  const knownOwn = input.ownTargetHostId === targetHostId;
  const target =
    list.hosts.find((host) => host.hostId === targetHostId) ?? null;
  if (target !== null) {
    return isListedTargetOwn(target, lease, knownOwn);
  }
  return isUnlistedTargetOwn({
    list,
    targetHostId,
    lease,
    departedHostIds: input.departedHostIds,
    knownOwn,
    wasRegistered: input.registeredTargetHostId === targetHostId,
  });
}

function readViewerObservationKey(
  status: AuthStatus,
  userId: string | null,
  viewerGeneration: number,
): string {
  const gate =
    status === "signed-out" || status === "signing-in" ? status : "admitted";
  return `${String(viewerGeneration)}:${gate}:${userId ?? ""}`;
}

function findObservedOwnTarget(
  list: SettingsEnvironmentHostList,
  targetHostId: string | null,
  isOwn: boolean,
): {
  readonly observedOwnHostId: string | null;
  readonly observedRegistered: boolean;
} {
  if (targetHostId === null) {
    return {
      observedOwnHostId: null,
      observedRegistered: false,
    };
  }
  const target =
    list.hosts.find((host) => host.hostId === targetHostId) ?? null;
  const isLocalRow =
    isOwn &&
    target !== null &&
    target.sandbox === null &&
    (target.isLocalMachine || target.entry === null);
  return {
    observedOwnHostId: isLocalRow ? targetHostId : null,
    observedRegistered: target?.registered === true,
  };
}

function useSyncOwnTargetObservation(input: {
  readonly viewerKey: string;
  readonly viewerChanged: boolean;
  readonly signedOut: boolean;
  readonly localHostTakingDown: boolean;
  readonly observedOwnHostId: string | null;
  readonly observedRegistered: boolean;
}): void {
  const {
    viewerKey,
    viewerChanged,
    signedOut,
    localHostTakingDown,
    observedOwnHostId,
    observedRegistered,
  } = input;
  useEffect(() => {
    if (viewerChanged || signedOut) {
      useSelectionAuthorityStore.getState().clearTargetHostObservations();
      return;
    }
    if (localHostTakingDown) {
      useSelectionAuthorityStore.getState().dropOwnTargetHost();
      return;
    }
    if (observedOwnHostId !== null) {
      useSelectionAuthorityStore
        .getState()
        .noteOwnTargetHost(observedOwnHostId, viewerKey, observedRegistered);
    }
  }, [
    localHostTakingDown,
    observedOwnHostId,
    observedRegistered,
    signedOut,
    viewerChanged,
    viewerKey,
  ]);
}

interface OwnEnvironmentTargetSnapshot {
  readonly list: SettingsEnvironmentHostList;
  readonly viewerGeneration: number;
  readonly authStatus: AuthStatus;
  readonly userId: string | null;
  readonly namedRetirementAccountId: string | null;
  readonly targetHostId: string | null;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly rawDepartedHostIds: readonly string[];
  readonly snapshotViewerGeneration: number;
  readonly retiredDepartedHostIds: readonly string[];
  readonly targetObservationViewerKey: string | null;
  readonly ownTargetHostId: string | null;
  readonly registeredTargetHostId: string | null;
}

function filterActiveDepartedHostIds(input: {
  readonly viewerChanged: boolean;
  readonly signedOut: boolean;
  readonly snapshotViewerGeneration: number;
  readonly viewerGeneration: number;
  readonly rawDepartedHostIds: readonly string[];
  readonly retiredDepartedHostIds: readonly string[];
}): readonly string[] {
  if (
    input.viewerChanged ||
    input.signedOut ||
    input.snapshotViewerGeneration !== input.viewerGeneration
  ) {
    return [];
  }
  if (input.retiredDepartedHostIds.length === 0) {
    return input.rawDepartedHostIds;
  }
  const retiredSet = new Set(input.retiredDepartedHostIds);
  return input.rawDepartedHostIds.filter((hostId) => !retiredSet.has(hostId));
}

function resolveOwnEnvironmentTargetHost(
  snapshot: OwnEnvironmentTargetSnapshot,
): {
  readonly ownHostId: string | null;
  readonly viewerKey: string;
  readonly viewerChanged: boolean;
  readonly signedOut: boolean;
  readonly localHostTakingDown: boolean;
} {
  const localHostTakingDown = snapshot.list.localHost?.takingDown === true;
  const viewerKey = readViewerObservationKey(
    snapshot.authStatus,
    snapshot.userId,
    snapshot.viewerGeneration,
  );
  const signedOutAfterSession =
    snapshot.authStatus === "signed-out" &&
    (snapshot.viewerGeneration > 0 ||
      snapshot.namedRetirementAccountId !== null);
  const viewerChanged =
    snapshot.targetObservationViewerKey !== null &&
    snapshot.targetObservationViewerKey !== viewerKey;
  const signedOutFromObservedViewer =
    snapshot.authStatus === "signed-out" &&
    snapshot.targetObservationViewerKey !== null &&
    snapshot.targetObservationViewerKey.includes(":admitted:");
  const signedOut = signedOutAfterSession || signedOutFromObservedViewer;
  const departedHostIds = filterActiveDepartedHostIds({
    viewerChanged,
    signedOut,
    snapshotViewerGeneration: snapshot.snapshotViewerGeneration,
    viewerGeneration: snapshot.viewerGeneration,
    rawDepartedHostIds: snapshot.rawDepartedHostIds,
    retiredDepartedHostIds: snapshot.retiredDepartedHostIds,
  });
  const sameViewer = snapshot.targetObservationViewerKey === viewerKey;
  const ownHostId =
    !signedOut &&
    snapshot.targetHostId !== null &&
    isOwnEnvironmentTarget({
      list: snapshot.list,
      targetHostId: snapshot.targetHostId,
      leases: snapshot.leases,
      departedHostIds,
      ownTargetHostId: sameViewer ? snapshot.ownTargetHostId : null,
      registeredTargetHostId: sameViewer
        ? snapshot.registeredTargetHostId
        : null,
      localHostTakingDown,
    })
      ? snapshot.targetHostId
      : null;
  return {
    ownHostId,
    viewerKey,
    viewerChanged,
    signedOut,
    localHostTakingDown,
  };
}

/**
 * Live gesture-edge counterpart to {@link useSettingsEnvironmentDefaultHost}:
 * evaluates the exact same own-computer rule against freshly read rows and
 * current viewer/authority store state, preserving vanished-row, viewer-change,
 * and target-change checks.
 */
export function readLiveSettingsOwnHostId(
  list: SettingsEnvironmentHostList,
): string | null {
  const auth = useAuthStore.getState();
  const authority = useSelectionAuthorityStore.getState();
  return resolveOwnEnvironmentTargetHost({
    list,
    viewerGeneration: currentViewerGeneration(),
    authStatus: auth.status,
    userId: auth.contextMetadata?.userId ?? auth.profile?.userId ?? null,
    namedRetirementAccountId: auth.namedRetirementAccountId,
    targetHostId: authority.targetHostId,
    leases: authority.leases,
    rawDepartedHostIds: authority.departedHostIds,
    snapshotViewerGeneration: authority.snapshotViewerGeneration,
    retiredDepartedHostIds: authority.retiredDepartedHostIds,
    targetObservationViewerKey: authority.targetObservationViewerKey,
    ownTargetHostId: authority.ownTargetHostId,
    registeredTargetHostId: authority.registeredTargetHostId,
  }).ownHostId;
}

/**
 * The computer the unpicked Environment default belongs to. Once Settings
 * knows which computer is this machine's own, that identity holds across every
 * list gap of a restart — whichever of the live entry, directory row or
 * registry row disappears first — and ends only on genuine removal or sign-out.
 */
export function useSettingsEnvironmentDefaultHost(
  list: SettingsEnvironmentHostList,
  fallbackHostId: string | null,
): SettingsEnvironmentDefaultHost {
  const page = useContext(SettingsDefaultHost);
  const viewerGeneration = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const authStatus = useAuthStore((state) => state.status);
  const userId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? state.profile?.userId ?? null,
  );
  const namedRetirementAccountId = useAuthStore(
    (state) => state.namedRetirementAccountId,
  );
  const targetHostId = useSelectionAuthorityStore(
    (state) => state.targetHostId,
  );
  const leases = useSelectionAuthorityStore((state) => state.leases);
  const rawDepartedHostIds = useSelectionAuthorityStore(
    (state) => state.departedHostIds,
  );
  const snapshotViewerGeneration = useSelectionAuthorityStore(
    (state) => state.snapshotViewerGeneration,
  );
  const retiredDepartedHostIds = useSelectionAuthorityStore(
    (state) => state.retiredDepartedHostIds,
  );
  const targetObservationViewerKey = useSelectionAuthorityStore(
    (state) => state.targetObservationViewerKey,
  );
  const rawOwnTargetHostId = useSelectionAuthorityStore(
    (state) => state.ownTargetHostId,
  );
  const rawRegisteredTargetHostId = useSelectionAuthorityStore(
    (state) => state.registeredTargetHostId,
  );
  const {
    ownHostId,
    viewerKey,
    viewerChanged,
    signedOut,
    localHostTakingDown,
  } = useMemo(
    () =>
      resolveOwnEnvironmentTargetHost({
        list,
        viewerGeneration,
        authStatus,
        userId,
        namedRetirementAccountId,
        targetHostId,
        leases,
        rawDepartedHostIds,
        snapshotViewerGeneration,
        retiredDepartedHostIds,
        targetObservationViewerKey,
        ownTargetHostId: rawOwnTargetHostId,
        registeredTargetHostId: rawRegisteredTargetHostId,
      }),
    [
      authStatus,
      leases,
      list,
      namedRetirementAccountId,
      rawDepartedHostIds,
      rawOwnTargetHostId,
      rawRegisteredTargetHostId,
      retiredDepartedHostIds,
      snapshotViewerGeneration,
      targetHostId,
      targetObservationViewerKey,
      userId,
      viewerGeneration,
    ],
  );
  const { observedOwnHostId, observedRegistered } = findObservedOwnTarget(
    list,
    targetHostId,
    ownHostId !== null,
  );
  useSyncOwnTargetObservation({
    viewerKey,
    viewerChanged,
    signedOut,
    localHostTakingDown,
    observedOwnHostId,
    observedRegistered,
  });
  if (page !== null && page.followsServing !== true) {
    return {
      hostId: page.hostId,
      isOwnComputer: false,
      followsOwnTarget: false,
    };
  }
  if (ownHostId !== null) {
    return {
      hostId: ownHostId,
      isOwnComputer: true,
      followsOwnTarget: true,
    };
  }
  return {
    hostId: page === null ? fallbackHostId : page.hostId,
    isOwnComputer: false,
    followsOwnTarget: true,
  };
}
