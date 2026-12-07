import { useMemo } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { useSandboxListSelection } from "@/hooks/sandboxes/use-sandbox-list-query";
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
  const select = useMemo(
    () => chatAgentSandboxSelect(epicId, chatId),
    [epicId, chatId],
  );
  return (
    useSandboxListSelection(select) ??
    chatAgentSandboxes(undefined, epicId, chatId)
  );
}

/**
 * The chat's rows out of each list answer, handing back the previous array
 * while they are equal: every chat tile reads this, so a tick that moves
 * nothing of this chat's must not re-render it.
 */
function chatAgentSandboxSelect(
  epicId: string,
  chatId: string,
): (list: SandboxListResponse | null) => ReadonlyArray<SandboxSummary> {
  let last = chatAgentSandboxes(undefined, epicId, chatId);
  return (list) => {
    last = replaceEqualDeep(last, chatAgentSandboxes(list, epicId, chatId));
    return last;
  };
}
