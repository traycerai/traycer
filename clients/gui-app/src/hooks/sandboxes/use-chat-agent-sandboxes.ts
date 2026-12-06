import { useMemo } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { chatAgentSandboxes } from "@/lib/sandboxes/chat-agent-sandboxes";

/**
 * The sandboxes this chat's agent created, live from the app's sandbox list.
 *
 * The list is the signed-in person's own rows and their teams', so a sandbox
 * an agent created on a team computer is here for every member of that team.
 */
export function useChatAgentSandboxes(
  epicId: string,
  chatId: string,
): ReadonlyArray<SandboxSummary> {
  const list = useSandboxList().data;
  return useMemo(
    () => chatAgentSandboxes(list, epicId, chatId),
    [list, epicId, chatId],
  );
}
