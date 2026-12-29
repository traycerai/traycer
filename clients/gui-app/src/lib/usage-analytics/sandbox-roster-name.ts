import type { HostSandboxResourcesResponse } from "@traycer/protocol/host/usage-analytics/schemas";

/** Resolves a sandbox's non-empty display label from an account resources roster. */
export function sandboxRosterName(
  roster: HostSandboxResourcesResponse["sandboxes"],
  sandboxId: string,
): string | undefined {
  const label = roster.find((row) => row.sandboxId === sandboxId)?.label;
  return label === undefined || label.trim() === "" ? undefined : label;
}
