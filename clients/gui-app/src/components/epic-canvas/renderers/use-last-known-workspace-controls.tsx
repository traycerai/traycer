import { useEffect, useMemo, type ReactNode } from "react";
import { ContextUsageChip } from "@/components/chat/context-usage-chip";
import { ChatDockWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { LastKnownWorkspace } from "@/components/home/host-workspace-selector/last-known-workspace";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  evictLastLiveChat,
  readLastLiveChat,
  type LiveChatKey,
} from "@/stores/chats/last-live-chat";

/**
 * The row under the message box over the cloud's copy of a chat, which does
 * not carry the chat's folders or context use: what this app last had from the
 * chat live, or `null` for none.
 */
export function useLastKnownWorkspaceControls(input: {
  readonly chat: LiveChatKey;
  readonly overCopy: boolean;
  /** The chat's host or the cloud answered that this person has no such chat. */
  readonly notVisible: boolean;
}): ReactNode {
  const { overCopy, notVisible } = input;
  const { epicId, chatId, hostId } = input.chat;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const assistantTask = useIsAssistantTask(epicId);
  useEffect(() => {
    if (notVisible) evictLastLiveChat({ epicId, chatId });
  }, [notVisible, epicId, chatId]);
  return useMemo(() => {
    if (!overCopy || notVisible || userId === null) return null;
    const last = readLastLiveChat(userId, { epicId, chatId, hostId });
    if (last === null) return null;
    return (
      <ChatDockWorkspaceControls
        hostWorkspaceSelector={
          <LastKnownWorkspace
            hostId={hostId}
            folders={assistantTask ? null : last.folders}
          />
        }
        usageChip={<ContextUsageChip usage={last.usage} />}
      />
    );
  }, [overCopy, notVisible, userId, epicId, chatId, hostId, assistantTask]);
}
