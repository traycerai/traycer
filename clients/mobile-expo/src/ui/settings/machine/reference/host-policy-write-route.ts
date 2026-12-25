// Metro loads this in place of `@/hooks/auth/use-host-policy-write-route`,
// whose hook half reaches the whole web app. Only the pure half is here.
import type { HostPolicyWriteRoute } from "@/hooks/auth/use-host-policy-write-route";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

export type { HostPolicyWriteRoute };

export function hostPolicyWritable(route: HostPolicyWriteRoute): boolean {
  return route.kind === "registry" || route.kind === "sandbox";
}

export function resolveHostPolicyWriteRoute({
  hostId,
  isTeamSandbox,
  listedSandboxes,
}: {
  readonly hostId: string;
  readonly isTeamSandbox: boolean;
  readonly listedSandboxes: readonly SandboxSummary[] | null;
}): HostPolicyWriteRoute {
  if (!isTeamSandbox) return { kind: "registry" };
  if (listedSandboxes === null) return { kind: "unknown" };
  const row = listedSandboxes.find((sandbox) => sandbox.hostId === hostId);
  return row === undefined
    ? { kind: "denied" }
    : { kind: "sandbox", sandboxId: row.id };
}
