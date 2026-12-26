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
  const localHostTakingDown = list.localHost?.takingDown === true;
  const page = useContext(SettingsDefaultHost);
  const viewerGeneration = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const viewerKey = useAuthStore((state) =>
    readViewerObservationKey(
      state.status,
      state.contextMetadata?.userId ?? state.profile?.userId ?? null,
      viewerGeneration,
    ),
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
  const signedOutAfterSession = useAuthStore(
    (state) =>
      state.status === "signed-out" &&
      (viewerGeneration > 0 || state.namedRetirementAccountId !== null),
  );
  const viewerChanged = useSelectionAuthorityStore(
    (state) =>
      state.targetObservationViewerKey !== null &&
      state.targetObservationViewerKey !== viewerKey,
  );
  const signedOutFromObservedViewer = useSelectionAuthorityStore(
    (state) =>
      useAuthStore.getState().status === "signed-out" &&
      state.targetObservationViewerKey !== null &&
      state.targetObservationViewerKey.includes(":admitted:"),
  );
  const signedOut = signedOutAfterSession || signedOutFromObservedViewer;
  const departedHostIds = useMemo(() => {
    if (
      viewerChanged ||
      signedOut ||
      snapshotViewerGeneration !== viewerGeneration
    ) {
      return [];
    }
    if (retiredDepartedHostIds.length === 0) return rawDepartedHostIds;
    const retiredSet = new Set(retiredDepartedHostIds);
    return rawDepartedHostIds.filter((hostId) => !retiredSet.has(hostId));
  }, [
    rawDepartedHostIds,
    retiredDepartedHostIds,
    signedOut,
    snapshotViewerGeneration,
    viewerChanged,
    viewerGeneration,
  ]);
  const ownTargetHostId = useSelectionAuthorityStore((state) =>
    state.targetObservationViewerKey === viewerKey
      ? state.ownTargetHostId
      : null,
  );
  const registeredTargetHostId = useSelectionAuthorityStore((state) =>
    state.targetObservationViewerKey === viewerKey
      ? state.registeredTargetHostId
      : null,
  );
  const ownHostId =
    !signedOut &&
    targetHostId !== null &&
    isOwnEnvironmentTarget({
      list,
      targetHostId,
      leases,
      departedHostIds,
      ownTargetHostId,
      registeredTargetHostId,
      localHostTakingDown,
    })
      ? targetHostId
      : null;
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
    return { hostId: page.hostId, isOwnComputer: false };
  }
  if (ownHostId !== null) {
    return { hostId: ownHostId, isOwnComputer: true };
  }
  return {
    hostId: page === null ? fallbackHostId : page.hostId,
    isOwnComputer: false,
  };
}
