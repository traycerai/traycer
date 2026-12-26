import { useSyncExternalStore } from "react";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { createsThreads } from "@/lib/bots-in-tasks";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { startNewBot } from "./new-conversation-actions";

/**
 * The plus beside "Bots" and in the hover card's header opens a draft. `null`
 * for the assistant task, which holds one bot.
 */
export function useAddBotAction(
  taskId: string,
): ((taskId: string) => void) | null {
  return useIsAssistantTask(taskId) ? null : startNewBot;
}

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

/**
 * The same for a row of `taskId`, followed: the host may be reached only after
 * the row is drawn. The assistant task starts no threads.
 */
export function useBotStartsThreads(
  taskId: string,
  botHostId: string | null,
  sessionHostId: string,
): boolean {
  const assistantTask = useIsAssistantTask(taskId);
  const hostStarts = useSyncExternalStore(subscribeNegotiatedManifests, () =>
    botStartsThreads(botHostId, sessionHostId),
  );
  return hostStarts && !assistantTask;
}
