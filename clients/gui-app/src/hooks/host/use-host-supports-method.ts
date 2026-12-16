import { useCallback, useSyncExternalStore } from "react";
import {
  getNegotiatedHostMethodVersion,
  getNegotiatedHostMethods,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  getNegotiatedStreamMethodVersion,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  readAppServingDecision,
  readServingTierHostId,
  useAppServingDecision,
} from "@/lib/host/app-serving-decision";

export type HostCapabilityMethod =
  | string
  | { readonly method: string; readonly environmentId: string | null };

/**
 * Whether `hostId` advertised `method` in its last handshake.
 *
 * The gate for affordances backed by an OPTIONAL (non-floor) RPC. Such a method
 * is deliberately excluded from the released floor so an older host negotiates
 * it away instead of failing the handshake - which means "does this host have
 * it?" is a real, per-host question the UI has to answer BEFORE offering the
 * action, not after it fails.
 *
 * **Fails closed.** `false` covers both "the host does not have it" and "no
 * handshake with that host has completed yet", so an affordance stays hidden
 * until a manifest positively proves the method present. The unknown state is
 * transient rather than sticky: the registry fills in on the first completed
 * RPC to that host (the sidebar issues several immediately), and a host
 * upgraded in place re-handshakes and flips the answer without an app restart.
 *
 * Reading through `useSyncExternalStore` is safe here because the snapshot is a
 * `boolean` - a primitive compares by value under `Object.is`, so there is no
 * fresh-reference re-render loop to guard against.
 */
export function useHostSupportsMethod(
  hostId: string | null,
  method: HostCapabilityMethod,
): boolean {
  return useHostMethodSupport(hostId, method) === true;
}

/**
 * The same question as {@link useHostSupportsMethod}, but WITHOUT collapsing
 * "not yet known" into "absent":
 *
 * - `null` - no handshake with this host has completed yet (or no host is
 *   active). Nothing is known either way.
 * - `false` - the host completed a handshake and does not have the method.
 * - `true` - the host advertised the method.
 *
 * Hiding an affordance is safe under `null`, which is why the boolean form
 * exists. But any decision that could STRAND data must distinguish the two:
 * treating `null` as `false` acts on a fact not yet in evidence, and treating
 * `false` as `null` leaves the data stranded. See
 * `useSidebarArchiveHiddenIds`, where
 * a known-absent host has to stop hiding archived rows entirely - otherwise
 * rows archived by a newer host stay hidden with no way to bring them back.
 */
export function useHostMethodSupport(
  hostId: string | null,
  capability: HostCapabilityMethod,
): boolean | null {
  return useSyncExternalStore(
    subscribeNegotiatedManifests,
    useHostMethodSupportReader(hostId, capability),
  );
}

/**
 * {@link useHostMethodSupport} as a reader, for a caller that must read the
 * answer as it stands at a later moment (an effect) rather than at render.
 */
export function useHostMethodSupportReader(
  hostId: string | null,
  capability: HostCapabilityMethod,
): () => boolean | null {
  const { method, environmentId } =
    typeof capability === "string"
      ? { method: capability, environmentId: null }
      : capability;
  // The peer whose manifest answers for `method`: the one the call goes to
  // whichever host the caller names - for an account-wide method, the
  // serving computer when it answers it, else the pool.
  const manifestHostId = hostRpcServingTierHostId(
    method,
    hostId,
    readProcessHostRpcTierPlan(),
    null,
    useAppServingDecision(method),
    environmentId,
  );
  return useCallback(
    () => readManifestHostMethodSupport(manifestHostId, method),
    [manifestHostId, method],
  );
}

/** {@link useHostMethodSupport} read once, outside a render. */
export function readHostMethodSupport(
  hostId: string | null,
  capability: HostCapabilityMethod,
): boolean | null {
  const { method, environmentId } =
    typeof capability === "string"
      ? { method: capability, environmentId: null }
      : capability;
  const manifestHostId = hostRpcServingTierHostId(
    method,
    hostId,
    readProcessHostRpcTierPlan(),
    null,
    readAppServingDecision(),
    environmentId,
  );
  return readManifestHostMethodSupport(manifestHostId, method);
}

function readManifestHostMethodSupport(
  manifestHostId: string | null,
  method: string,
): boolean | null {
  if (manifestHostId === null) return null;
  const methods = getNegotiatedHostMethods(manifestHostId);
  if (methods === null) return null;
  return methods.has(method);
}

/** Canonical schema version advertised in the host's last handshake. */
export function useHostMethodSchemaVersion(
  hostId: string | null,
  method: string,
): SchemaVersion | null {
  return useSyncExternalStore(subscribeNegotiatedManifests, () =>
    readHostMethodSchemaVersion(hostId, method),
  );
}

/**
 * The same answer read once, outside render: for a decision taken after a
 * request to that host has answered, when its handshake is known to be done.
 */
export function readHostMethodSchemaVersion(
  hostId: string | null,
  method: string,
): SchemaVersion | null {
  const manifestHostId = readServingTierHostId(method, hostId, null, null);
  if (manifestHostId === null) return null;
  return getNegotiatedHostMethodVersion(manifestHostId, method);
}

/**
 * The version a `method` subscribe on `hostId` negotiates, from that host's
 * last stream handshake; `null` before one, or when it cannot serve it.
 */
export function useNegotiatedStreamMethodVersion(
  hostId: string | null,
  method: string,
): SchemaVersion | null {
  return useSyncExternalStore(subscribeNegotiatedStreamVersions, () =>
    hostId === null ? null : getNegotiatedStreamMethodVersion(hostId, method),
  );
}
