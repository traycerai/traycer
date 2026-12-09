// What the mocked tab host client reads. Import-free at runtime: the `vi.mock`
// factories load this while the modules they replace are still loading, and a
// factory that waited on a module importing them would never finish.
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";

export const taskHostState: {
  spine: HostClient<HostRpcRegistry> | null;
} = { spine: null };

export function requireSpine(): HostClient<HostRpcRegistry> {
  if (taskHostState.spine === null) throw new Error("No peers started");
  return taskHostState.spine;
}
