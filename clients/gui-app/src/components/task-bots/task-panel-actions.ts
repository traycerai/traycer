import { createsThreads } from "@/lib/bots-in-tasks";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { startNewBot } from "./new-conversation-actions";

/**
 * The plus beside "Bots" and in the hover card's header: a new bot. `null`
 * hides it everywhere it would appear.
 */
export const addBotAction: ((taskId: string) => void) | null = startNewBot;

/**
 * Whether a bot's fresh-thread plus shows: the host that serves the bot's
 * chat must be able to create a thread. A row with no owner host is served
 * by the session's.
 */
export function botStartsThreads(
  botHostId: string | null,
  sessionHostId: string,
): boolean {
  return createsThreads(
    readNegotiatedMethodVersion(botHostId ?? sessionHostId, "epic.createChat"),
  );
}
