import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ChatSearchOpenTarget } from "@/lib/chat-search/chat-search-results";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { openChatSearchResult } from "@/lib/chat-search/open-chat-search-result";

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
    },
    [effectiveHostId, hostId, navigate],
  );
}
