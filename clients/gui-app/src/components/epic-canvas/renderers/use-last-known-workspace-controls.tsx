import { useEffect, useMemo, type ReactNode } from "react";
import { ContextUsageChip } from "@/components/chat/context-usage-chip";
import { ChatDockWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { ChatHostPicker } from "@/components/home/host-workspace-selector/chat-host-picker";
import { LastKnownWorkspace } from "@/components/home/host-workspace-selector/last-known-workspace";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  evictLastLiveChat,
  readLastLiveChat,
  type LiveChatKey,
} from "@/stores/chats/last-live-chat";

/**
 * The row under the message box over the cloud's copy of a chat, which does
 * not carry the chat's folders or context use: what this app last had from the
 * chat live, or `null` for none. Whoever may move the chat picks its computer
 * there, known folders or not.
 */
export function useLastKnownWorkspaceControls(input: {
  readonly chat: LiveChatKey;
  readonly overCopy: boolean;
  /** The chat's host or the cloud answered that this person has no such chat. */
  readonly notVisible: boolean;
  /** `null` for whoever may not move the chat from here. */
  readonly onMoveToHost: ((targetHostId: string) => void) | null;
}): ReactNode {
  const { overCopy, notVisible, onMoveToHost } = input;
  const { epicId, chatId, hostId } = input.chat;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const assistantTask = useIsAssistantTask(epicId);
  const hostLabel = useHostDirectoryEntry(hostId)?.label ?? "Unavailable";
  useEffect(() => {
    if (notVisible) evictLastLiveChat({ epicId, chatId });
  }, [notVisible, epicId, chatId]);
  return useMemo(() => {
    if (!overCopy || notVisible || userId === null) return null;
    const last = readLastLiveChat(userId, { epicId, chatId, hostId });
    const hostPicker =
      onMoveToHost === null ? null : (
        <div className="w-fit min-w-0 max-w-[min(50cqw,50vw)] flex-[0_1_auto] overflow-hidden">
          <ChatHostPicker
            epicId={epicId}
            chatId={chatId}
            hostId={hostId}
            hostLabel={hostLabel}
            onMoveToHost={onMoveToHost}
          />
        </div>
      );
    if (last === null)
      return hostPicker === null ? null : (
        <ChatDockWorkspaceControls
          hostWorkspaceSelector={hostPicker}
          usageChip={null}
        />
      );
    return (
      <ChatDockWorkspaceControls
        hostWorkspaceSelector={
          <LastKnownWorkspace
            hostId={hostId}
            folders={assistantTask ? null : last.folders}
            hostPicker={hostPicker}
          />
        }
        usageChip={<ContextUsageChip usage={last.usage} />}
      />
    );
  }, [
    overCopy,
    notVisible,
    userId,
    epicId,
    chatId,
    hostId,
    assistantTask,
    hostLabel,
    onMoveToHost,
  ]);
}
