import { useChatLiveMove } from "@/lib/chats/chat-live-move-state";

const MOVING = {
  state: { activity: "working", needsYou: null, failed: false },
  activity: { word: "Moving", detail: null },
} as const;

// The source can go idle before the destination sends its first snapshot.
// Only the row changes: a move isn't a turn or a notification.
export function useChatRowMove(epicId: string | null, chatId: string) {
  const move = useChatLiveMove(epicId, chatId);
  return move?.phase === "moving" ? MOVING : null;
}
