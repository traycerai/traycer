import { create } from "zustand";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
import { useAuthStore } from "@/stores/auth/auth-store";

const KEPT_MAX = 200;

/**
 * The messages threads started from, as this window last knew them, so a
 * thread goes on showing its own while nothing can read it: right after its
 * draft's first Send, and while the bot is working. Memory only.
 */
const useThreadStartMessages = create<{
  readonly byThread: ReadonlyMap<string, ThreadStartMessage>;
}>(() => ({ byThread: new Map() }));

function keyOf(userId: string, taskId: string, chatId: string): string {
  return JSON.stringify([userId, taskId, chatId]);
}

/** What was kept for the signed-in person's thread `chatId`, or `null`. */
export function useKeptThreadStartMessage(
  taskId: string,
  chatId: string,
): ThreadStartMessage | null {
  const userId = useAuthStore((s) => s.profile?.userId ?? null);
  return useThreadStartMessages((s) =>
    userId === null
      ? null
      : (s.byThread.get(keyOf(userId, taskId, chatId)) ?? null),
  );
}

/** Keeps `message` for the signed-in person's thread `chatId`. */
export function keepThreadStartMessage(
  taskId: string,
  chatId: string,
  message: ThreadStartMessage,
): void {
  const userId = useAuthStore.getState().profile?.userId;
  if (userId === undefined) return;
  const key = keyOf(userId, taskId, chatId);
  const held = useThreadStartMessages.getState().byThread;
  const kept = held.get(key);
  if (kept?.from === message.from && kept.text === message.text) return;
  const byThread = new Map(held);
  byThread.delete(key);
  byThread.set(key, message);
  for (const oldest of byThread.keys()) {
    if (byThread.size <= KEPT_MAX) break;
    byThread.delete(oldest);
  }
  useThreadStartMessages.setState({ byThread });
}

/** Forgets what was kept for the signed-in person's thread `chatId`. */
export function forgetThreadStartMessage(taskId: string, chatId: string): void {
  const userId = useAuthStore.getState().profile?.userId;
  if (userId === undefined) return;
  const held = useThreadStartMessages.getState().byThread;
  const byThread = new Map(held);
  if (!byThread.delete(keyOf(userId, taskId, chatId))) return;
  useThreadStartMessages.setState({ byThread });
}

export function __resetThreadStartMessagesForTests(): void {
  useThreadStartMessages.setState({ byThread: new Map() });
}
