import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";

/**
 * This test relay forwards the shared versioned RPC envelope unchanged.
 * Neither requests nor replies may be re-signed, re-versioned or rewritten.
 */
export type RelayForwarder = (envelope: unknown) => Promise<unknown>;

export interface IdentityRelayOptions {
  /**
   * The downstream host forwarder. In production this would proxy to a
   * remote endpoint; in tests it can be a direct dispatch to `dispatchRpc()`.
   * Either way, the function MUST return whatever the host emits verbatim.
   */
  readonly downstream: RelayForwarder;
}

export function createIdentityRelay(
  options: IdentityRelayOptions,
): RelayForwarder {
  return async (envelope) => {
    return options.downstream(envelope);
  };
}

/**
 * Compile-time witness that a `VersionedRpcRegistry` intended for the remote
 * path is the exact same type as one used for the local path. There is only
 * ever one contract family - this alias exists so call sites that talk about
 * "the remote registry" can document intent without implying a separate type.
 */
export type RemoteVersionedRpcRegistry<Registry extends VersionedRpcRegistry> =
  Registry;
