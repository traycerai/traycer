import { fleetMembershipMatchesAccount } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCallback, useEffect, useMemo } from "react";
import {
  selectSoleEpicNodeHostId,
  useEpicNodeHostIds,
} from "@/hooks/epic/use-epic-node-host-ids";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import {
  gitDiffPanelSurfaceKey,
  isSurfacePinDeposed,
  surfacePinFleetMissing,
  isTaskPanelSurfaceKey,
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
  type SurfaceHostSelection,
  type SurfaceKind,
  type SurfacePinFleetView,
} from "@/stores/host/surface-host-selection-store";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { NewBotHostTier } from "@/lib/composer/new-bot-host";
import type { HostRpcRegistry } from "@/lib/host";
import { readSurfacePinFleet } from "@/lib/host/surface-pin-fleet";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import { useServedByCloud } from "@/lib/host/serving-decision";

export interface SurfaceHostPin {
  /**
   * The stored pin - this surface's PREFERRED host. Survives that host's
   * death, which is what makes the return sticky. Write it from the picker;
   * read {@link SurfaceHostPin.honoredSelection} to act on it.
   */
  readonly selection: SurfaceHostSelection;
  /**
   * The pin currently IN FORCE: `selection` while its host can serve, `null`
   * while it cannot. The exact `preferred` → `target` relationship the
   * app-wide authority has, one tier down.
   *
   * Anything resolving a CLIENT must read this rather than `selection`, or it
   * addresses the dead host while the chip shows the live one - the
   * chip/client divergence the placement layer exists to prevent.
   */
  readonly honoredSelection: SurfaceHostSelection;
  readonly setSelection: (selection: SurfaceHostSelection) => void;
  /**
   * Where this surface acts: the pin while it can serve, then its defaults,
   * then `effective`. ALWAYS what the surface's chip renders - a create
   * surface must never be silent about which machine it is about to create on.
   */
  readonly resolvedHostId: string | null;
  readonly readResolvedHostId: () => string | null;
  /**
   * Where this surface would resolve with NO pin - its default tier if it has
   * one, else `effective`. In other words, what clearing the pin would move it
   * to.
   *
   * It is here rather than read at the call site because the app-wide host
   * reads are fenced out of Epic-session surfaces by lint, and correctly so: a
   * panel that re-derived `effective` itself would be a second decider on the
   * question this hook already answers. A surface offering "return to
   * following" needs to know whether that would MOVE anything - a remedy that
   * resolves to the same machine is a button that cannot work - and this is
   * that answer, computed on the same three tiers `resolvedHostId` is.
   */
  readonly followingHostId: string | null;
  readonly isPinned: boolean;
  readonly latchOnFirstUse: () => void;
  /**
   * Nothing this surface can act on serves while Traycer cloud does: no pin,
   * default or serving computer resolves. The surface draws its
   * computer-needed state rather than waiting for a host.
   */
  readonly computerNeeded: boolean;
}

/** Whether a surface acts on the computer it is pinned to. */
export type SurfacePinRule = (
  pinnedHostId: string,
  fleet: SurfacePinFleetView,
) => boolean;

const honorsWhileServing: SurfacePinRule = (pinnedHostId, fleet) =>
  !isSurfacePinDeposed(pinnedHostId, fleet);

/**
 * Which tier answered {@link SurfaceHostPin.resolvedHostId}: the pin, the
 * caller's default ({@link useSurfaceHostPinWithDefault}), `effective`, or, for
 * a new bot (`useNewBotHostPin`), the tier of `newBotHost`. A surface reads
 * this to know whether a move of the effective host re-points it - only the
 * `effective` tier follows one.
 */
export type SurfaceHostPinTier = "pin" | "default" | NewBotHostTier;

export interface SurfaceHostPinWithDefault extends SurfaceHostPin {
  readonly resolvedFrom: SurfaceHostPinTier;
}

/**
 * This surface's host pin, resolved. Task panels default to the sole host
 * named by their task's agents, when one exists and can serve. Empty or
 * multi-host tasks keep the existing fallback. This never persists a pin.
 *
 * A pinned surface follows its defaults while its host is down and
 * returns to the pin when the lease recovers. See {@link isSurfacePinDeposed}.
 */
export function useSurfaceHostPin(surfaceKey: string): SurfaceHostPin {
  return useSurfaceHostPinResolved(
    surfaceKey,
    null,
    honorsWhileServing,
    honorsWhileServing,
  );
}

/**
 * The same pin for a surface with its own rule for when the pin is in force:
 * the composer's is `composerHonorsPin`.
 */
export function useSurfaceHostPinByRule(
  surfaceKey: string,
  honors: SurfacePinRule,
  readHonors: SurfacePinRule,
): SurfaceHostPin {
  return useSurfaceHostPinResolved(surfaceKey, null, honors, readHonors);
}

/**
 * The same pin with a DEFAULT tier between it and `effective`: unpinned, or
 * pinned to a host that cannot serve, the surface resolves `defaultHostId`
 * while THAT host can serve, and only then `effective`. Death is judged for
 * the default exactly as for the pin ({@link isSurfacePinDeposed}), so the
 * three tiers cannot disagree about what "cannot serve" means, and the
 * default is never written anywhere - it is a fallback the caller derives
 * (the New terminal picker passes the Epic session's host), not a second pin.
 * For task panels, a usable sole agent host precedes this caller fallback.
 *
 * `resolvedFrom` names the tier that answered. Only the `effective` tier
 * follows a move of the effective host; a surface on its pin or its default
 * is not re-pointed by one and must not narrate one.
 */
export function useSurfaceHostPinWithDefault(
  surfaceKey: string,
  defaultHostId: string | null,
): SurfaceHostPinWithDefault {
  return useSurfaceHostPinResolved(
    surfaceKey,
    defaultHostId,
    honorsWhileServing,
    honorsWhileServing,
  );
}

function resolvedTier(
  honoredSelection: SurfaceHostSelection,
  honoredDefaultHostId: string | null,
): SurfaceHostPinTier {
  if (honoredSelection !== null) return "pin";
  if (honoredDefaultHostId !== null) return "default";
  return "effective";
}

function resolveDefault(
  taskHostId: string | null,
  defaultHostId: string | null,
  fleet: SurfacePinFleetView,
): string | null {
  return (
    [taskHostId, defaultHostId].find(
      (hostId) => hostId !== null && !isSurfacePinDeposed(hostId, fleet),
    ) ?? null
  );
}

/** What this account's pins are judged by, as the authority publishes it. */
export function useSurfacePinFleet(): SurfacePinFleetView {
  const leases = useHostLeases();
  const authorityAttached = useSelectionAuthorityAttached();
  const membership = useSelectionAuthorityStore(
    (state) => state.fleetMembership,
  );
  const accountId = useAuthStore((state) => state.profile?.userId ?? null);
  return useMemo(
    () => ({
      authorityAttached:
        authorityAttached &&
        fleetMembershipMatchesAccount(membership, accountId),
      leases,
      membership,
    }),
    [authorityAttached, leases, membership, accountId],
  );
}

function useSurfaceHostPinResolved(
  surfaceKey: string,
  defaultHostId: string | null,
  honors: SurfacePinRule,
  readHonors: SurfacePinRule,
): SurfaceHostPinWithDefault {
  const nodeHostIds = useEpicNodeHostIds();
  const epic = useMaybeOpenEpicHandle();
  const isTaskPanel = isTaskPanelSurfaceKey(surfaceKey);
  const taskHostId =
    isTaskPanel && nodeHostIds.size === 1
      ? (nodeHostIds.values().next().value ?? null)
      : null;
  const stored = useSurfaceHostSelectionStore(
    (state) => state.selections[surfaceKey],
  );
  const selection: SurfaceHostSelection = stored ?? null;
  const setSelectionRaw = useSurfaceHostSelectionStore(
    (state) => state.setSelection,
  );
  const latchRaw = useSurfaceHostSelectionStore(
    (state) => state.latchOnFirstUse,
  );
  const clearPinsForHost = useSurfaceHostSelectionStore(
    (state) => state.clearPinsForHost,
  );
  const effectiveHostId = useEffectiveHostId();
  const servedByCloud = useServedByCloud();
  const fleet = useSurfacePinFleet();
  const honoredSelection: SurfaceHostSelection =
    selection !== null && honors(selection, fleet) ? selection : null;
  // A task's sole agent host precedes the caller's own fallback. Apply the
  // pin's lease rule to both, so a dead task host falls through while an
  // expected restart holds its selection.
  const honoredDefaultHostId = resolveDefault(taskHostId, defaultHostId, fleet);
  // ONE local, deliberately: `resolvedHostId` falls back to this exact value,
  // and consumers compare the two to ask "would unpinning move me?"
  // (`resolvedHostId !== followingHostId`). That question is only answerable
  // while both are the same expression, so they must not be able to drift.
  const followingHostId = honoredDefaultHostId ?? effectiveHostId;
  const resolvedHostId = honoredSelection ?? followingHostId;
  const resolvedFrom = resolvedTier(honoredSelection, honoredDefaultHostId);
  const accountLifetime = captureAccountWriteLifetime();

  // Deregistration clears the pin; death never does. Runs as an effect rather
  // than at an app-wide mount so this stays out of the composition root - a
  // pin whose surface is unmounted is pruned the next time it mounts, and the
  // resolver's own absence arm means it is never SERVED in the meantime.
  useEffect(() => {
    if (selection === null || !accountWriteLifetimeCurrent(accountLifetime))
      return;
    if (!surfacePinFleetMissing(fleet, selection)) return;
    if (
      useSurfaceHostSelectionStore.getState().selections[surfaceKey] !==
      selection
    )
      return;
    const {
      attached,
      leases: liveLeases,
      fleetMembership,
    } = useSelectionAuthorityStore.getState();
    const live = {
      authorityAttached: attached,
      leases: liveLeases,
      membership: fleetMembership,
    };
    if (
      !fleetMembershipMatchesAccount(
        fleetMembership,
        useAuthStore.getState().profile?.userId ?? null,
      ) ||
      !surfacePinFleetMissing(live, selection)
    )
      return;
    clearPinsForHost(selection);
  }, [accountLifetime, clearPinsForHost, fleet, selection, surfaceKey]);

  const setSelection = useCallback(
    (next: SurfaceHostSelection) => {
      setSelectionRaw(surfaceKey, next);
    },
    [setSelectionRaw, surfaceKey],
  );
  const latchOnFirstUse = useCallback(() => {
    if (resolvedHostId === null) return;
    latchRaw(surfaceKey, resolvedHostId);
  }, [latchRaw, resolvedHostId, surfaceKey]);
  return {
    selection,
    honoredSelection,
    setSelection,
    resolvedHostId,
    readResolvedHostId: () => {
      const fleet = readSurfacePinFleet();
      const taskHostId =
        isTaskPanel && epic !== null
          ? selectSoleEpicNodeHostId(epic.store.getState())
          : null;
      const pinned =
        useSurfaceHostSelectionStore.getState().selections[surfaceKey];
      if (pinned !== undefined && readHonors(pinned, fleet)) return pinned;
      return (
        resolveDefault(taskHostId, defaultHostId, fleet) ??
        servingComputerHostIdOf(useSelectionAuthorityStore.getState())
      );
    },
    followingHostId,
    isPinned: selection !== null,
    latchOnFirstUse,
    resolvedFrom,
    computerNeeded: resolvedHostId === null && servedByCloud,
  };
}

export function useSurfaceHostClient(
  resolvedHostId: string | null,
): HostClient<HostRpcRegistry> | null {
  return useHostClientForHostId(resolvedHostId);
}

export function useTabSurfaceKey(
  kind: Extract<SurfaceKind, "file-tree" | "new-terminal" | "browsers">,
  tabId: string,
): string {
  return tabSurfaceKey(kind, tabId);
}

export function useGitDiffPanelSurfaceKey(tileRef: string): string {
  return gitDiffPanelSurfaceKey(tileRef);
}
