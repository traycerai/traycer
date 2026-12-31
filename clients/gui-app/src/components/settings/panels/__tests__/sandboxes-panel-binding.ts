import type { FakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

export function sandboxesPanelBinding(
  team: HostRuntimeBinding<HostRpcRegistry>,
  sandbox: FakeSandboxBinding,
) {
  // The list cache keys on the sandbox fake. Give that same object both
  // the sign-in service's fields and its prototype methods.
  const auth = Object.assign(sandbox.auth, team.auth);
  Object.setPrototypeOf(
    auth,
    Object.getPrototypeOf(team.auth) as object | null,
  );
  return { ...team, ...sandbox, auth };
}
