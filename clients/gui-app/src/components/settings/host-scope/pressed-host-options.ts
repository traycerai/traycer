import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import { isSandboxFrozenInEffect } from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  pressedSandboxRow,
  sandboxListFollowsPress,
  type SandboxPresses,
} from "@/hooks/sandboxes/use-sandbox-presses";

export function pressedHostOptions(
  hosts: readonly HostScopeOption[],
  list: SandboxListResponse | null | undefined,
  presses: SandboxPresses,
): readonly HostScopeOption[] {
  if (presses.size === 0) return hosts;
  const removedHosts = new Set<string>();
  if (list !== null && list !== undefined) {
    for (const press of presses.values()) {
      if (
        press.verb === "destroy" &&
        press.hostId !== null &&
        sandboxListFollowsPress(list, press) &&
        !list.sandboxes.some((row) => row.id === press.sandboxId)
      ) {
        removedHosts.add(press.hostId);
      }
    }
  }
  return hosts
    .filter((host) => !removedHosts.has(host.hostId))
    .map((host) => {
      const sandbox = host.sandbox;
      if (sandbox === null || sandbox.summary === null) return host;
      const press = presses.get(sandbox.summary.id);
      if (press === undefined) return host;
      // The sandbox list can confirm the press before the registry catches up.
      const summary = pressedSandboxRow(sandbox.summary, list, press);
      if (sandbox.state === summary.state && sandbox.summary === summary) {
        return host;
      }
      return {
        ...host,
        sandbox: {
          ...sandbox,
          state: summary.state,
          frozen: isSandboxFrozenInEffect(summary.state, summary.frozen),
          summary,
        },
      };
    });
}
