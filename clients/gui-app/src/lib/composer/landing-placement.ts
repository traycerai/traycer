import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { canLaunchOnStagedSandbox } from "@/components/settings/host-scope/host-option-model";
import { readCurrentHosts } from "@/lib/host/read-current-hosts";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@/lib/host";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { dialableHostEndpointFor } from "@/lib/host/transport-key";
import { negotiatedCreateServesLocalFirst } from "@/lib/epic-create-admission";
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
  /** `pin ?? effective` - the host the composer's chip is rendering. */
  readonly resolvedHostId: string | null;
  /**
   * The client the creates would actually be sent on: the app-wide bound
   * client while following, this pin's own requester while pinned.
   */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostLabel: string;
  readonly isPinned: boolean;
  /**
   * A caller-NAMED host that is dead.
   *
   * Only the row-scoped `overrideHostId` path can set this, and the
   * distinction is the whole reason the flag survived the auto-follow ruling.
   * A PIN is a placement preference: when its host dies the composer
   * re-resolves to `effective`, the chip says so, and the create lands there.
   * An OVERRIDE is an instruction naming one machine ("start this here"), and
   * silently landing it somewhere else is the behind-the-back class the
   * ruling was protecting against, not an instance of it.
   */
  readonly namedHostDead: boolean;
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
 *  - a host the CALLER NAMED that went offline while the user typed - the
 *    row-scoped modal's `overrideHostId`, where the machine is the request,
 *    so the remedy is naming another one rather than a silent substitution.
 *    A PIN no longer reaches this arm: a pinned surface whose host dies
 *    re-resolves to `effective` before submit is ever reached, and the chip
 *    has been showing that host since the moment it moved;
 *  - a resolved host the transport cannot address yet, which includes the
 *    window's own effective host during a switch (the authority names the new
 *    host before the directory row that makes it dialable arrives).
 */
export function resolveLandingPlacement(
  target: LandingPlacementTarget & { readonly taskOnly?: boolean },
): LandingPlacement {
  if (target.resolvedHostId === null) {
    return {
      kind: "refused",
      message: `${NO_DEVICE_AVAILABLE} Connect a device before starting a task.`,
    };
  }
  if (target.namedHostDead) {
    return {
      kind: "refused",
      // Deliberately offers no in-place remedy: this arm is reachable only
      // from a request that NAMED this device, and that surface's picker is
      // inert, so "pick another device" would point at a control the
      // reader cannot use.
      message: `${target.hostLabel} is offline. Start this from another device, or try again once it's back.`,
    };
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
      message: `${target.hostLabel} isn't connected yet. Wait for it to come up and send again.`,
    };
  }
  // A staged sandbox's task record can be placed on a different host.
  // Its agent is admitted separately on the sandbox after the handoff.
  if (!target.taskOnly && !canCreateAgent(target.resolvedHostId, activeHost)) {
    return {
      kind: "refused",
      message: `${target.hostLabel} can't start an agent right now. Try again or pick another device.`,
    };
  }
  return {
    kind: "ready",
    hostId: target.resolvedHostId,
    client: target.client,
  };
}

/** A separately pinned sandbox can remain dialable after losing its eligibility. */
function canCreateAgent(
  hostId: string,
  active: HostDirectoryEntry | undefined,
): boolean {
  const hosts = readCurrentHosts();
  const row = hosts.find((host) => host.hostId === hostId);
  if (
    row?.kind === "sandbox" ||
    (active !== undefined &&
      isRemoteHostDirectoryEntry(active) &&
      active.sandbox !== null)
  )
    return canLaunchOnStagedSandbox(hosts, hostId);
  return row?.health.state !== "removed";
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
