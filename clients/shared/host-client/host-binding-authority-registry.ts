import type { HostRequestAuthority } from "../host-transport/host-messenger";
import type { HostDirectoryEntry } from "./host-directory";
import type { RemoteRegistration } from "../host-transport/remote/remote-registration";
import { withHostWithdrawal } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  HOST_BINDING_DISPLACED,
  StaleHostBindingAuthorityError,
} from "./host-binding-authority-error";
import { canonicalHostStaticKey } from "./host-key-pin";
import {
  isConfirmedTransportRefusal,
  isRemoteHostDirectoryEntry,
} from "./remote-fetcher";
import { hasReadyRemoteSession } from "../host-transport/remote/active-remote-sessions";

/** Immutable binding portion of a request authority, shared per host id. */
export interface HostBindingAuthority {
  /** Opaque identity used by the coordinator to compare binding domains. */
  readonly token: object;
  readonly endpoint: HostRequestAuthority["endpoint"];
  readonly abortSignal: AbortSignal;
  readonly providerGeneration: number;
  /**
   * Whether the access this binding was captured under still stands. Access
   * that ended and was granted again is another access, whatever the row says.
   */
  readonly hasAccess: () => boolean;
}

interface StoredBindingAuthority extends HostBindingAuthority {
  readonly controller: AbortController;
  /** Survives route changes until this registry observes loss or refusal. */
  readonly withdrawal: AbortController;
  readonly transport: HostTransportSnapshot;
}

/**
 * Which enrollment of a remote computer a binding addresses. The number alone
 * tells a computer that came back with the same key. A first post-quantum key
 * is the same enrollment.
 */
interface HostRegistration {
  readonly publicKey: string;
  readonly revision: string | undefined;
  readonly owner: string | null;
}

/**
 * The fields that make one binding generation a DIFFERENT route from the next.
 *
 * `transportDialability` is deliberately absent, and its absence is load-
 * bearing. Renewing a binding stops dispatch on the previous generation,
 * so anything in here is a reason to stop sending work — which is a claim
 * about the route, not about how confident the directory currently feels. A
 * failed liveness read flips the coarse bit on a host whose address never
 * moved; including it meant one degraded read on the cloud side cancelled every
 * request riding the socket that read said nothing about. What DOES belong is
 * the directory positively refusing the route, and that arrives through
 * `isConfirmedTransportRefusal` below rather than through the coarse bit.
 */
interface HostTransportSnapshot {
  readonly hostId: string;
  readonly kind: HostDirectoryEntry["kind"];
  readonly websocketUrl: string | null;
  readonly version: string | null;
  readonly registration: HostRegistration | null;
  /**
   * The directory has positively refused this route (confirmed `offline`) —
   * the same gate the transport dials on, so a binding is
   * torn down exactly when a re-dial would be refused and not one flip sooner.
   */
  readonly refused: boolean;
}

/**
 * Owns immutable, abortable host-binding generations. A binding is renewed
 * whenever any meaningful transport field changes, including H1 → H2 → H1;
 * the old generation is aborted before its replacement is exposed.
 */
export class HostBindingAuthorityRegistry {
  private readonly bindings = new Map<string, StoredBindingAuthority>();
  private providerGeneration = 0;
  private disposed = false;

  capture(
    requested: HostDirectoryEntry,
    current: HostDirectoryEntry | null,
    admitted: RemoteRegistration | null | undefined,
  ): HostBindingAuthority {
    const transport = !this.disposed && current ? snapshot(current) : null;
    if (!transport || !sameSnapshot(snapshot(requested), transport)) {
      // A stale request cannot retire a usable binding. A confirmed refusal
      // for that host still withdraws it, even if the requested route is stale.
      if (
        !transport ||
        (transport.hostId === requested.hostId && transport.refused)
      ) {
        const stale = this.bindings.get(requested.hostId);
        this.bindings.delete(requested.hostId);
        stale?.withdrawal.abort();
        stale?.controller.abort("host-binding-stale");
      }
      throw new StaleHostBindingAuthorityError(requested.hostId);
    }

    const previous = this.bindings.get(transport.hostId);
    if (previous?.hasAccess() === false) previous.withdrawal.abort();
    else if (previous && sameSnapshot(previous.transport, transport))
      return previous;

    const withdrawal =
      previous &&
      !previous.transport.refused &&
      !previous.withdrawal.signal.aborted
        ? previous.withdrawal
        : new AbortController();
    if (transport.refused) withdrawal.abort();
    if (previous) {
      if (previous.withdrawal.signal.aborted)
        previous.controller.abort("host-binding-refused");
      else {
        withHostWithdrawal(previous.abortSignal, withdrawal.signal);
        previous.controller.abort(HOST_BINDING_DISPLACED);
      }
    }
    this.providerGeneration += 1;
    const controller = new AbortController();
    const binding: StoredBindingAuthority = {
      token: {},
      endpoint: {
        hostId: transport.hostId,
        websocketUrl: transport.websocketUrl,
      },
      abortSignal: controller.signal,
      providerGeneration: this.providerGeneration,
      hasAccess: () => admitted?.admission.access() ?? true,
      controller,
      withdrawal,
      transport,
    };
    this.bindings.set(transport.hostId, binding);
    return binding;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const binding of this.bindings.values()) {
      binding.withdrawal.abort();
      binding.controller.abort("host-binding-registry-disposed");
    }
    this.bindings.clear();
  }
}

function snapshot(entry: HostDirectoryEntry): HostTransportSnapshot {
  return {
    hostId: entry.hostId,
    kind: entry.kind,
    websocketUrl: entry.websocketUrl,
    version: entry.version,
    registration: registrationOf(entry),
    refused: isConfirmedTransportRefusal(
      entry,
      hasReadyRemoteSession(entry.hostId),
    ),
  };
}

function registrationOf(entry: HostDirectoryEntry): HostRegistration | null {
  return isRemoteHostDirectoryEntry(entry)
    ? {
        publicKey: entry.publicKey,
        revision: entry.registrationRevision,
        owner: entry.owner && `${entry.owner.kind}:${entry.owner.id}`,
      }
    : null;
}

function sameRegistration(
  left: HostRegistration | null,
  right: HostRegistration | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.revision === right.revision &&
    left.owner === right.owner &&
    (left.publicKey === right.publicKey ||
      canonicalHostStaticKey(left.publicKey) ===
        canonicalHostStaticKey(right.publicKey))
  );
}

/**
 * Whether `current` still lists the remote computer `requested` named, under
 * the same registration, owner and address. Any other kind has neither.
 */
export function sameListedComputer(
  requested: HostDirectoryEntry,
  current: HostDirectoryEntry | null,
): boolean {
  const registration = registrationOf(requested);
  return (
    registration === null ||
    (current !== null &&
      requested.websocketUrl === current.websocketUrl &&
      sameRegistration(registration, registrationOf(current)))
  );
}

function sameSnapshot(
  left: HostTransportSnapshot,
  right: HostTransportSnapshot,
): boolean {
  return (
    left.hostId === right.hostId &&
    left.kind === right.kind &&
    left.websocketUrl === right.websocketUrl &&
    left.version === right.version &&
    sameRegistration(left.registration, right.registration) &&
    left.refused === right.refused
  );
}
