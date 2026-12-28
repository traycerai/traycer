import { useNavigate } from "@tanstack/react-router";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import {
  requestPlacedTranscriptJump,
  type TranscriptJumpPlacement,
} from "@/lib/chats/request-placed-transcript-jump";

/** Opens a chat of the task, and closes the dialog that covers it. */
export function useOpenDashboardChat(): (
  chatId: string,
) => TranscriptJumpPlacement | null {
  const { epicId, viewTabId, onLeave } = useDashboardTabScope();
  const reveal = useRevealChatInTab({ epicId, viewTabId });
  return (chatId) => {
    onLeave?.();
    return reveal(chatId);
  };
}

/** {@link useOpenDashboardChat}, at one of the chat's messages. */
export function useOpenDashboardMessage(): (
  chatId: string,
  messageId: string,
) => void {
  const openChat = useOpenDashboardChat();
  return (chatId, messageId) =>
    requestPlacedTranscriptJump(openChat(chatId), {
      kind: "message",
      messageId,
    });
}

/** Opens a chat in its own task, and closes the dialog of this one. */
export function useOpenChatOfOtherTask(): (
  epicId: string,
  chatId: string,
) => void {
  const { onLeave } = useDashboardTabScope();
  const navigate = useNavigate();
  return (epicId, chatId) => {
    onLeave?.();
    navigateToTabIntent(
      navigate,
      openOrFocusEpicIntent({
        epicId,
        focus: {
          focusedAt: Date.now(),
          focusArtifactId: chatId,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          migrationSource: undefined,
        },
      }),
      undefined,
    );
  };
}

/** Whether the open task still holds the chat, so there is one to open. */
export function useHoldsDashboardChat(chatId: string | null): boolean {
  return useMaybeEpicStore(
    (state) => chatId !== null && Object.hasOwn(state.chats.byId, chatId),
    false,
  );
}
