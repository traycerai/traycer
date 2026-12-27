import { readHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { cloudStandsInForHost } from "@/lib/chats/chat-owner-pool-state";

/**
 * Whether a live tab of a chat on `hostId` has only the computer's refusal to
 * draw: it is recorded as refusing the task's data. Not while the computer is
 * away in a build whose live tabs then read Traycer cloud in its place.
 */
export function chatHostRefuses(hostId: string, taskId: string): boolean {
  return (
    readHostRefusesEpicStore(hostId, taskId) && !cloudStandsInForHost(hostId)
  );
}
