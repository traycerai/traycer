import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  pressedSandboxRow,
  pressedSandboxState,
  type SandboxPresses,
} from "@/hooks/sandboxes/use-sandbox-presses";

/**
 * The picker's rows as this window's unanswered presses moved them. A row's
 * state is the registry's word first, which the press outruns as surely as
 * it outruns the list, so the press applies to the built row.
 */
export function pressedHostOptions(
  hosts: readonly HostScopeOption[],
  presses: SandboxPresses,
): readonly HostScopeOption[] {
  if (presses.size === 0) return hosts;
  return hosts.map((host) => {
    const sandbox = host.sandbox;
    const summary = sandbox?.summary ?? null;
    if (sandbox === null || summary === null || sandbox.state === null) {
      return host;
    }
    const verb = presses.get(summary.id);
    if (verb === undefined) return host;
    return {
      ...host,
      sandbox: {
        ...sandbox,
        state: pressedSandboxState(sandbox.state, verb),
        summary: pressedSandboxRow(summary, presses),
      },
    };
  });
}
