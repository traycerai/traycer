import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  useChildChatRequests,
  useOpenChatRequests,
  type ChildChatRequest,
  type ChildRequestChat,
} from "@/components/chat/use-open-chat-requests";
import { useFullscreenBlocker } from "@/lib/sandbox/overlay-owner";

/** A chat's open requests, and its child agents' open permissions. */
export interface OpenRequests {
  /** The children with a permission open, whose sessions are held for it. */
  readonly asking: ReadonlyArray<ChildRequestChat>;
  readonly requests: ReadonlyArray<ChatRequest>;
  readonly childRequests: ReadonlyArray<ChildChatRequest>;
}

/**
 * The tile's chat's open requests and its children's, read where they are
 * answered. No MCP App stays fullscreen while any is open.
 */
export function useOpenRequests(): OpenRequests {
  const requests = useOpenChatRequests();
  const children = useChildChatRequests();
  useFullscreenBlocker(requests.length + children.requests.length > 0);
  return {
    asking: children.asking,
    requests,
    childRequests: children.requests,
  };
}
