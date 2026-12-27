import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import {
  roleChangeKey,
  useRoleChangeStore,
  type ChangeOnItsWay,
} from "@/lib/chat-role-change/role-change-store";

/** A change that was sent takes long after this. */
const LONG_AFTER_MS = 10_000;

/** Whether a change takes long that was sent at `sentAt`, `null` for not yet. */
export function useTakesLong(sentAt: ChangeOnItsWay["sentAt"]): boolean {
  return useDeadlineReached(sentAt === null ? null : sentAt + LONG_AFTER_MS);
}

/** The change of a chat that has no end yet. */
export function useChangeOnItsWay(
  epicId: string,
  chatId: string,
): ChangeOnItsWay | null {
  const key = roleChangeKey(useCloudChatViewerId(), epicId, chatId);
  const change = useRoleChangeStore((state) => state.changes.get(key));
  return change?.kind === "on-its-way" ? change : null;
}
