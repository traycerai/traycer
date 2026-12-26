import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ChatSearchOpenTarget } from "@/lib/chat-search/chat-search-results";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { openChatSearchResult } from "@/lib/chat-search/open-chat-search-result";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";

/**
 * Opens a hit of a task-scoped search answered by `hostId`, the task's own
 * session host, in the tab already showing that task, landing on the hit's
 * message when it names one.
 */
export function useOpenTaskChatSearchHit(
  hostId: string | null,
): (target: ChatSearchOpenTarget) => void {
  const navigate = useNavigate();
  const effectiveHostId = useEffectiveHostId();
  return useCallback(
    (target: ChatSearchOpenTarget) => {
      if (hostId === null) return;
      // The session host answered, so that is the tile the jump is parked for.
      // The effective host is context, reported honestly: the route uses it to
      // decide whether the chat tile it may have to open FRESH would be bound
      // to the searched host, and claiming an agreement that does not hold
      // would let a tile on the other host consume this jump.
      openChatSearchResult(
        navigate,
        { ...target, hostId },
        { effectiveHostId, now: Date.now() },
      );
      // Which leaves the case the route is right to decline and a task-scoped
      // surface can answer for itself. Its fresh-tile fallback is a HOSTLESS
      // epic intent, so from a notification it may land on any host and it
      // parks nothing unless the two agree. From here it cannot: every hit is
      // scoped to this task, and `openOrFocusEpicIntent` carries `tabId: null`,
      // which `resolveTabIdForEpic` answers with the tab already showing this
      // epic, bound to the host that served the search. So park the jump for
      // that host when the app is pointed elsewhere. The store is keyed by
      // (host, chat), so no tile on the effective host can take it.
      if (effectiveHostId === hostId || target.messageId === null) return;
      useChatTranscriptJumpStore.getState().requestJump(
        hostId,
        target.chatId,
        target.replyTarget ?? {
          kind: "message",
          messageId: target.messageId,
        },
      );
    },
    [effectiveHostId, hostId, navigate],
  );
}
