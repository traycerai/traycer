// What the mocked `@/lib/host` binding reads. Import-free at runtime: the
// `vi.mock` factories load this while `@/lib/host` itself is still loading,
// and a factory that waited on a module importing `@/lib/host` would never
// finish.
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";

export const readAtRestState: {
  peers: { readonly spine: HostClient<HostRpcRegistry> } | null;
} = { peers: null };

export function requireSpine(): HostClient<HostRpcRegistry> {
  if (readAtRestState.peers === null) throw new Error("No peers mounted");
  return readAtRestState.peers.spine;
}
