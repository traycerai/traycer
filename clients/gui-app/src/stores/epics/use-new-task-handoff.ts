import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "./initial-chat-handoff-store";

/** The signed-in person's first message for a newly opened task. */
export function useNewTaskHandoff(epicId: string | null) {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  return useInitialChatHandoffStore((state) => {
    if (userId === null || epicId === null) return null;
    const handoff = selectInitialChatHandoff(state, {
      epicId,
      userId,
      hostId: null,
    });
    return handoff?.opensNewTask &&
      handoff.chatId !== null &&
      handoff.status !== "failed"
      ? handoff
      : null;
  });
}
