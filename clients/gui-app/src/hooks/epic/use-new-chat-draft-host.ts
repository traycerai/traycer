import { useEffect } from "react";
import {
  bindNewChatDraftHost,
  unbindNewChatDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";

export function useNewChatDraftHost(
  epicId: string,
  hostId: string | null,
): void {
  useEffect(() => {
    if (hostId === null) return;
    bindNewChatDraftHost(epicId, hostId);
    return () => {
      unbindNewChatDraftHost(epicId, hostId);
    };
  }, [epicId, hostId]);
}
