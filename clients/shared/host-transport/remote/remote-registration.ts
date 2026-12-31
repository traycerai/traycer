import type { HostLookup } from "../../host-client/ordered-directory";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type {
  RegistryAuthority,
  RegistrationStore,
} from "../../host-client/host-registration";
import {
  directoryRegistrationStore,
  sameHostStaticKey,
} from "../../host-client/host-key-pin";

export { observeHostRegistrations } from "../../host-client/host-registration";

export interface RemoteRegistration {
  readonly registry: string;
  readonly authority: RegistryAuthority;
  readonly admission: Extract<HostLookup, { kind: "present" }>;
}

export interface RemoteContext {
  readonly registry: string;
  readonly store: RegistrationStore | undefined;
  readonly authority: RegistryAuthority | undefined;
  readonly owner: HostOwnerPrincipal | null | undefined;
  readonly registrationRevision: string | undefined;
  readonly access: () => boolean;
  readonly status: RemoteRegistration["admission"]["status"];
}

interface Keys {
  readonly hostId: string;
  readonly userId: string;
  readonly hostPublicKey: string;
  readonly hostPqPublicKey: string | null;
}

/** The directory owns the access generation. Keep the original handle even
 * after a replacement has removed this session from the cache. */
export function remoteContext(
  registry: string,
  keys: Keys,
  registration: RemoteRegistration | undefined,
  signedIn: () => boolean,
): RemoteContext {
  const store = directoryRegistrationStore();
  const { hostId, userId, hostPublicKey, hostPqPublicKey } = keys;
  const admission = registration?.admission;
  const row = admission?.row;
  const authority = registration?.authority;
  const owner = row?.owner;
  // Bind the immutable admission to this transport once. Its own status
  // checks the live floor and original access at each effect.
  const matches =
    admission &&
    row &&
    owner &&
    authority?.userId === userId &&
    registry === registration?.registry &&
    row.hostId === hostId &&
    row.pqPublicKey === hostPqPublicKey &&
    sameHostStaticKey(hostId, hostPublicKey, row.publicKey);
  const access = () => signedIn() && (!admission || admission.access());
  const status: RemoteContext["status"] = () => {
    if (store !== directoryRegistrationStore() || !signedIn()) return "stale";
    if (admission) return matches ? admission.status() : "stale";
    return legacyStatus(registry, keys);
  };
  return {
    registry,
    store,
    authority,
    owner,
    registrationRevision: row?.registrationRevision,
    access,
    status,
  };
}

export function legacyStatus(
  registry: string,
  keys: Keys,
): "current" | "first-k" | "stale" {
  const store = directoryRegistrationStore();
  const { hostId, hostPublicKey, hostPqPublicKey } = keys;
  // A direct legacy dial has no directory admission. It cannot substitute
  // its arguments for a numbered floor, even with identical key bytes.
  if (store?.get(registry, hostId)) return "stale";
  const legacy = store?.legacy(registry, hostId);
  if (!legacy) return "current";
  if (!sameHostStaticKey(hostId, hostPublicKey, legacy.publicKey))
    return "stale";
  if (legacy.pqPublicKey === hostPqPublicKey) return "current";
  return hostPqPublicKey === null ? "first-k" : "stale";
}
