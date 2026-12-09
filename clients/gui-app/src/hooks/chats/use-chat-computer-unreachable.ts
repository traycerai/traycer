import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";

/**
 * Whether the chat's computer (the chat tile's bound host) is known to be
 * unreachable, as the tile read it once for its scope. What lives only on that
 * computer - snapshot diffs, an MCP App's session, the workspace - is then not
 * asked, and the surface says where it is.
 *
 * Decided by the computer, never by which peer serves the transcript: Traycer
 * cloud also serves a chat its online computer has evicted, and that computer
 * still answers. False while reachability is still being established, and
 * outside a chat tile.
 */
export function useChatComputerUnreachable(): boolean {
  return useChatAttachmentScope()?.computerUnreachable === true;
}
