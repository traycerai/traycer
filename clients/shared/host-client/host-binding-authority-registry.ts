import type { HostRequestAuthority } from "../host-transport/host-messenger";
import type { HostDirectoryEntry } from "./host-directory";
import { StaleHostBindingAuthorityError } from "./host-binding-authority-error";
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
}

interface StoredBindingAuthority extends HostBindingAuthority {
  readonly registration: string | null;
  readonly scope: AbortSignal | undefined;
  readonly controller: AbortController;
  readonly transport: HostTransportSnapshot;
}

/**
 * The fields that make one binding generation a DIFFERENT route from the next.
 *
 * `transportDialability` is deliberately absent, and its absence is load-
 * bearing. Renewing a binding aborts the previous generation's in-flight
 * requests, so anything in here is a reason to cancel work — which is a claim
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
  ): HostBindingAuthority {
    if (this.disposed || current === null) {
      const stale = this.bindings.get(requested.hostId);
      stale?.controller.abort("host-binding-stale");
      this.bindings.delete(requested.hostId);
      throw new StaleHostBindingAuthorityError(requested.hostId);
    }
    if (!sameTransport(requested, current)) {
      // The caller's routed entry is stale, not the stored binding. Keep the
      // latter live for default and other routed requests that already hold it.
      throw new StaleHostBindingAuthorityError(requested.hostId);
    }

    const registration = bindingRegistration(current);
    const scope = bindingScope(current);
    if (
      registration !== bindingRegistration(requested) ||
      scope !== bindingScope(requested)
    )
      throw new StaleHostBindingAuthorityError(requested.hostId);
    const transport = snapshot(current);
    const previous = this.bindings.get(current.hostId);
    if (previous !== undefined && sameSnapshot(previous.transport, transport)) {
      if (previous.registration === registration && previous.scope === scope)
        return previous;
      // Split queued work without aborting a reply from the installation
      // that served it. A route change still ends the shared lifetime.
      const next = {
        ...previous,
        token: {},
        registration,
        scope,
        providerGeneration: ++this.providerGeneration,
      };
      this.bindings.set(current.hostId, next);
      return next;
    }

    previous?.controller.abort("host-binding-replaced");
    this.providerGeneration += 1;
    const controller = new AbortController();
    const binding: StoredBindingAuthority = {
      token: {},
      registration,
      scope,
      endpoint: {
        hostId: transport.hostId,
        websocketUrl: transport.websocketUrl,
      },
      abortSignal: controller.signal,
      providerGeneration: this.providerGeneration,
      controller,
      transport,
    };
    this.bindings.set(current.hostId, binding);
    return binding;
  }

  /** A queued call may run after the directory moved, before the next capture. */
  mayDispatch(
    hostId: string,
    token: object,
    current: HostDirectoryEntry | null,
  ): boolean {
    const binding = this.bindings.get(hostId);
    return (
      binding !== undefined &&
      binding.token === token &&
      current !== null &&
      current.kind === binding.transport.kind &&
      binding.registration === bindingRegistration(current) &&
      binding.scope === bindingScope(current) &&
      !binding.scope?.aborted
    );
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const binding of this.bindings.values()) {
      binding.controller.abort("host-binding-registry-disposed");
    }
    this.bindings.clear();
  }
}

function bindingScope(entry: HostDirectoryEntry): AbortSignal | undefined {
  return isRemoteHostDirectoryEntry(entry)
    ? entry.registrationScope?.authority.signal
    : undefined;
}

function bindingRegistration(entry: HostDirectoryEntry): string | null {
  if (
    !isRemoteHostDirectoryEntry(entry) ||
    (!entry.registrationScope && entry.registrationRevision === undefined)
  )
    return null;
  return JSON.stringify([
    entry.registrationScope?.registry,
    entry.registrationRevision,
    entry.owner?.kind,
    entry.owner?.id,
  ]);
}

function snapshot(entry: HostDirectoryEntry): HostTransportSnapshot {
  return {
    hostId: entry.hostId,
    kind: entry.kind,
    websocketUrl: entry.websocketUrl,
    version: entry.version,
    refused: isConfirmedTransportRefusal(
      entry,
      hasReadyRemoteSession(entry.hostId),
    ),
  };
}

function sameTransport(
  requested: HostDirectoryEntry,
  current: HostDirectoryEntry,
): boolean {
  return sameSnapshot(snapshot(requested), snapshot(current));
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
    left.refused === right.refused
  );
}
