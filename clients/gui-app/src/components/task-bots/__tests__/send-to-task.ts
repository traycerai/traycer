import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** The computer serving the task's session in the Send to suites. */
export const SESSION_HOST_ID = "host-a";

/**
 * Registers task `epicId` holding `chats`, served by {@link SESSION_HOST_ID}:
 * with no session host nobody can write in a message box, so the Send to
 * list is empty.
 */
export function warmSendToTask(
  epicId: string,
  chats: ReadonlyArray<ChatProjection>,
): OpenEpicStoreHandle {
  const task = warmTask(epicId, chats);
  handleHostIds.set(task, SESSION_HOST_ID);
  return task;
}
