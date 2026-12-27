import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  useChildChatRequests,
  useOpenChatRequests,
  type ChildChatApproval,
  type ChildChatRequest,
  type ChildRequestChat,
} from "@/components/chat/use-open-chat-requests";

/**
 * A chat's open requests, its child agents' open permissions, and the
 * approvals their turns wait on.
 */
export interface OpenRequests {
  /** The children with a permission open, whose sessions are held for it. */
  readonly asking: ReadonlyArray<ChildRequestChat>;
  readonly requests: ReadonlyArray<ChatRequest>;
  readonly childRequests: ReadonlyArray<ChildChatRequest>;
  readonly childApprovals: ReadonlyArray<ChildChatApproval>;
}

/**
 * The tile's chat's open requests and its children's, read where they are
 * answered.
 *
 * They hold no fullscreen blocker. The agent goes on working while one is
 * open, and one can stay open for hours in any task the reader has visited,
 * so it must not keep an artifact or app from expanding anywhere in the
 * window. An approval that stops the agent does block
 * (`chat-tile-lower-surfaces.tsx`).
 */
export function useOpenRequests(): OpenRequests {
  const requests = useOpenChatRequests();
  const children = useChildChatRequests();
  return {
    asking: children.asking,
    requests,
    childRequests: children.requests,
    childApprovals: children.approvals,
  };
}
