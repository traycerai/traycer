import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { DeadTileReason } from "@/components/epic-canvas/renderers/dead-tile-banner";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useConfirmedSandboxLine } from "@/hooks/sandboxes/use-confirmed-sandbox-line";
import { sandboxDestroyedLine } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxHost } from "@/stores/sandboxes/ended-sandbox-hosts-store";

/**
 * A confirmed destruction supersedes the local press, even when the
 * server named no actor. Otherwise a stopped host keeps its directory state.
 */
export type HostSandboxEnd =
  | { readonly kind: "stopped" }
  | { readonly kind: "destroyed"; readonly line: string }
  | null;

export function useHostSandboxEnd(hostId: string): HostSandboxEnd {
  const entry = useHostDirectoryEntry(hostId);
  const ended = useEndedSandboxHost(hostId);
  const confirmed = useConfirmedSandboxLine(hostId);
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  if (confirmed !== null) return { kind: "destroyed", line: confirmed };
  if (ended !== null) {
    return {
      kind: "destroyed",
      line: sandboxDestroyedLine(ended, viewerUserId),
    };
  }
  const state =
    entry !== null && isRemoteHostDirectoryEntry(entry)
      ? (entry.sandbox?.state ?? null)
      : null;
  return state === "stopped" || state === "stopping"
    ? { kind: "stopped" }
    : null;
}

/** The dead tile's reason for an unreachable host that ended this way. */
export function sandboxDeadTileReason(end: HostSandboxEnd): DeadTileReason {
  if (end === null) return "host-unreachable";
  return end.kind === "stopped" ? "sandbox-stopped" : "sandbox-destroyed";
}
