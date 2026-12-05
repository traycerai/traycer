import {
  admittedHostKeyIdentity,
  admittedHostKeySuite,
  resolveHeldHostPqKey,
} from "@traycer-clients/shared/host-client/host-key-pin";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { RemoteSessionIdentity } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";

export function matchesReturnParkIdentity(
  identity: RemoteSessionIdentity,
  row: RemoteHostDirectoryEntry,
): boolean {
  const key = resolveHeldHostPqKey(row.hostId, row.publicKey, row.pqPublicKey);
  const suite = admittedHostKeySuite(row.hostId, row.publicKey, key);
  return (
    identity.hostId === row.hostId &&
    identity.relayAttachUrl === row.websocketUrl &&
    suite !== null &&
    suite ===
      admittedHostKeySuite(
        identity.hostId,
        identity.hostPublicKey,
        identity.hostPqPublicKey,
      ) &&
    admittedHostKeyIdentity(row.hostId, row.publicKey, key) ===
      admittedHostKeyIdentity(
        identity.hostId,
        identity.hostPublicKey,
        identity.hostPqPublicKey,
      )
  );
}
