import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";

/**
 * Whether the chat's computer cannot be asked, as the tile read it once for
 * its scope: the tile is bound to Traycer cloud, or its computer is known to
 * be unreachable. What lives only on that computer - snapshot diffs, an MCP
 * App's session, the workspace - is then not asked, and the surface says
 * where it is.
 *
 * Decided by the tile's host, never by which peer serves the transcript:
 * Traycer cloud also serves a chat its online computer has evicted, and that
 * computer still answers. False while reachability is still being
 * established, and outside a chat tile.
 */
export function useChatComputerOutOfReach(): boolean {
  return useChatAttachmentScope()?.computerOutOfReach === true;
}

/**
 * The computer a line names as unreachable: the tile's bound host, by its
 * directory name. `null` while the tile is bound to Traycer cloud, which
 * names no computer of the chat's and knows nothing of its reach.
 */
export function useOutOfReachComputerLabel(tabHostId: string): string | null {
  const { hostLabel } = useHostReachability(tabHostId);
  return tabHostId === POOL_HOST_ID ? null : hostLabel;
}
