import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";

/**
 * The rows the list still has: an answered `destroyed` row waits in the cache
 * for the next read, and no surface counts it, offers it or draws it.
 */
export function listedSandboxRows(
  list: SandboxListResponse,
): readonly SandboxSummary[] {
  return list.sandboxes.filter((row) => row.state !== "destroyed");
}
