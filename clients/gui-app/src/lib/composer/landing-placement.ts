import {
  fleetConfirmsHostAbsent,
  fleetMembershipMatchesAccount,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  isSurfacePinDeposed,
  type SurfacePinFleetView,
} from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@/lib/host";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { dialableHostEndpointFor } from "@/lib/host/transport-key";
import { negotiatedCreateServesLocalFirst } from "@/lib/epic-create-admission";
import { isWebApp } from "@/lib/mobile-app";
import {
  authorizesCloudCapability,
  type AuthStatus,
} from "@/stores/auth/auth-store";

/** What a surface says when it needs a device and the window has none. */
export const NO_DEVICE_AVAILABLE = "No device is available right now.";

/**
 * Display name for a host the composer is about to talk about. The generic
 * fallbacks are deliberate: the composer names a device in refusal and notice
 * copy, and a raw uuid there reads as a bug. `null` entries = directory not
 * loaded yet.
 */
export function composerHostLabel(
  entries: ReadonlyArray<HostDirectoryEntry> | null,
  hostId: string | null,
): string {
  if (hostId === null) return "This device";
  const entry = entries?.find((candidate) => candidate.hostId === hostId);
  return entry === undefined || entry.label.length === 0
    ? "The selected device"
    : entry.label;
}

/**
 * Everything the composer knows about where it would place a new epic/chat,
 * captured at the moment of submit.
 */
export interface LandingPlacementTarget {
  /** The host the composer's chip is rendering. */
  readonly resolvedHostId: string | null;
  /**
   * The client the creates would actually be sent on: the app-wide bound
   * client while following, this pin's own requester while pinned.
   */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostLabel: string;
  readonly isPinned: boolean;
  /**
   * The host the person asked for is dead: one the caller NAMED
   * (`overrideHostId`), or the one picked on the landing composer. Landing the
   * task on another machine would go behind their back, so Send is refused.
   * During discovery a missing lease gives no verdict (null).
   */
  readonly namedHostDead: boolean | null;
}

/** The local lease can arrive before the account list. A named requester
 * may already be usable, so let the normal submit checks decide in that gap. */
export function namedComputerIsDead(
  hostId: string | null,
  accountId: string | null,
  fleet: SurfacePinFleetView,
): boolean | null {
  const { authorityAttached, leases, membership } = fleet;
  if (hostId === null) return false;
  if (!fleetMembershipMatchesAccount(membership, accountId)) return null;
  if (fleetConfirmsHostAbsent(membership, hostId)) return true;
  if (!isSurfacePinDeposed(hostId, { authorityAttached, leases })) return false;
  if (
    membership?.complete === false &&
    !leases.some((lease) => lease.hostId === hostId)
  )
    return null;
  return true;
}

export type LandingPlacement =
  | {
      readonly kind: "ready";
      readonly hostId: string;
      readonly client: HostClient<HostRpcRegistry>;
    }
  | { readonly kind: "refused"; readonly message: string };

/**
 * Whether a session WITHOUT a cloud verdict may create on the placement host.
 *
 * `admitsLocalPlane` lets an `unverified` session onto the landing workspace,
 * and the composer there is live. What must not happen is that create going to
 * the cloud on the retained credential, spending the capability the verdict
 * withheld.
 *
 * The subject is `epic.create`'s OWN negotiated line: `@1.1` is the minor from
 * which the create is local-first. This used to ask `epic.listTasks@1.6`
 * instead, because `epic.create` advertised a single `@1.0` line and could not
 * answer for itself - see `negotiatedCreateServesLocalFirst` for why that
 * proxy was retired rather than merely renamed. A `null` version (no handshake
 * yet) refuses too, with copy that says why; the chip re-resolves when the
 * manifest lands.
 *
 * Applied AFTER `resolveLandingPlacement` says `ready`, on the same host id
 * that placement named, so the version consulted is the target's own. A
 * `signed-in` session is never refused here.
 */
export function refuseCreateWithoutCloudVerdict(input: {
  readonly status: AuthStatus;
  readonly negotiatedCreate: SchemaVersion | null;
  readonly hostLabel: string;
}): LandingPlacement | null {
  if (authorizesCloudCapability(input.status)) return null;
  if (negotiatedCreateServesLocalFirst(input.negotiatedCreate)) {
    return null;
  }
  return {
    kind: "refused",
    message: createWithoutCloudVerdictMessage(input.hostLabel),
  };
}

/**
 * The refusal's copy, shared with the create mutation's own pre-flight (the
 * dispatch-time re-check against the LIVE host) so the two say one thing.
 */
export function createWithoutCloudVerdictMessage(hostLabel: string): string {
  return `Traycer couldn't confirm your sign-in, and ${hostLabel} can't create tasks on this device without it. Sign in again, or update the device and try again.`;
}

/**
 * The submit-time re-validation, as a pure function.
 *
 * "The composer additionally re-validates at submit time - submit re-validates
 * the resolved host is usable (refuse with an inline error, never create on a
 * silently different host)."
 *
 * The last clause is the load-bearing one, and it is why this returns the
 * CLIENT rather than a boolean: the caller sends on the returned client, whose
 * `getActiveHostId()` was just checked against the chip's host. A create can
 * therefore only land where the chip says, or not at all - a refusal is a
 * refusal, never a fallback onto whichever machine the window happens to be
 * bound to.
 *
 * Both refusable states are real and distinct:
 *  - a host the person asked for that went offline while they typed - the
 *    row-scoped modal's `overrideHostId`, or the landing composer's pick -
 *    so the remedy is choosing another one rather than a silent substitution;
 *  - a resolved host the transport cannot address yet, which includes the
 *    window's own effective host during a switch (the authority names the new
 *    host before the directory row that makes it dialable arrives).
 */
export function resolveLandingPlacement(
  target: LandingPlacementTarget,
): LandingPlacement {
  if (target.resolvedHostId === null) {
    return {
      kind: "refused",
      message: isWebApp()
        ? "Connect a computer or choose a sandbox before starting a task."
        : `${NO_DEVICE_AVAILABLE} Connect a device before starting a task.`,
    };
  }
  if (target.namedHostDead) {
    return {
      kind: "refused",
      // Not "pick another device": the row-scoped modal's picker is inert, so
      // that would point at a control its reader cannot use.
      message: `${target.hostLabel} is offline. Start this from another device, or try again once it's back.`,
    };
  }
  if (
    target.namedHostDead === null &&
    target.client?.getActiveHostId() !== target.resolvedHostId
  ) {
    return { kind: "refused", message: hostNotConnectedLine(target.hostLabel) };
  }
  if (target.client === null) {
    return {
      kind: "refused",
      message: `Traycer can't access ${target.hostLabel} for this account right now. Sign in again or pick another device.`,
    };
  }
  const clientWithOptionalActiveHost: {
    readonly getActiveHost?: () => HostDirectoryEntry | null;
  } = target.client;
  const activeHost = clientWithOptionalActiveHost.getActiveHost?.();
  if (activeHost === null) {
    return {
      kind: "refused",
      message: `${target.hostLabel} is starting. Wait for it to come up and send again.`,
    };
  }
  if (
    activeHost !== undefined &&
    dialableHostEndpointFor(
      activeHost,
      hasReadyRemoteSession(activeHost.hostId),
    ) === null
  ) {
    return {
      kind: "refused",
      message: unavailableLandingTargetMessage(activeHost, target.hostLabel),
    };
  }
  // Identity, not liveness: a requester pinned to a host answers with that
  // host's id, and the app-wide client answers with whatever it is bound to.
  // A disagreement here means the composer would create somewhere other than
  // the machine it is showing.
  //
  // Callers that pass `useComposerPlacement().submitTarget` satisfy this by
  // CONSTRUCTION - a frozen requester's id is the resolved id - and that is
  // the point: freezing turns "checked once at submit" into "cannot drift
  // mid-chain". The arm stays because it is what makes this resolver safe for
  // any future caller that hands it a mutable client, and because the ∅-client
  // arm above cannot distinguish "not addressable" from "addresses something
  // else". Do not read a passing check here as proof a chain is frozen.
  if (target.client.getActiveHostId() !== target.resolvedHostId) {
    return {
      kind: "refused",
      message: hostNotConnectedLine(target.hostLabel),
    };
  }
  return {
    kind: "ready",
    hostId: target.resolvedHostId,
    client: target.client,
  };
}

/** Why a composer holds Send while its host cannot be reached. */
export function hostNotConnectedLine(hostLabel: string): string {
  return `${hostLabel} isn't connected yet. Wait for it to come up and send again.`;
}

function unavailableLandingTargetMessage(
  activeHost: HostDirectoryEntry,
  hostLabel: string,
): string {
  if (activeHost.websocketUrl === null) {
    return `${hostLabel} is starting. Wait for it to come up and send again.`;
  }
  return `${hostLabel} is offline. Wait for it to come up and send again.`;
}
