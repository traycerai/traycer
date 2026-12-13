import { canLaunchOnStagedSandbox } from "@/components/settings/host-scope/host-option-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import type { TerminalLaunchTarget } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useTerminalWorkspaceBindingsForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import { dialableHostEndpoint } from "@/lib/host/transport-key";

/**
 * A folderless terminal on a named host, the New terminal path's launch with
 * no folder bound: the host's default cwd from its directory bindings for the
 * epic (`terminal.plain.create` needs a real cwd). `null` while the host is
 * not dialable (a sandbox still booting), has not answered, or predates
 * folderless workspaces.
 */
export function useFolderlessTerminalTarget(
  epicId: string,
  hostId: string | null,
): TerminalLaunchTarget | null {
  const { hosts } = useHostOptions();
  return useFolderlessTerminalLaunch(
    epicId,
    canLaunchOnStagedSandbox(hosts, hostId) ? hostId : null,
  ).target;
}

/** The same launch, with its directory query available to Retry surfaces. */
export function useFolderlessTerminalLaunch(
  epicId: string,
  hostId: string | null,
) {
  const namedClient = useHostClientForHostId(hostId);
  const dialable = dialableHostEndpoint(useHostDirectoryEntry(hostId)) !== null;
  const bindings = useTerminalWorkspaceBindingsForClient({
    client: hostId === null ? null : namedClient,
    epicId,
    enabled: hostId !== null && dialable,
  });
  const cwd = bindings.data?.folderlessCwd ?? null;
  const target: TerminalLaunchTarget | null =
    hostId === null || !dialable || cwd === null || cwd.length === 0
      ? null
      : { hostId, cwd };
  const failed =
    bindings.isError ||
    (bindings.isSuccess &&
      !bindings.isFetching &&
      (cwd === null || cwd.length === 0));
  return { target, bindings, failed };
}
