import { useMemo, useSyncExternalStore } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { useSandboxListSelection } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  isSandboxPressMutation,
  pressedSandboxRows,
  useSandboxPresses,
  type SandboxPresses,
} from "@/hooks/sandboxes/use-sandbox-presses";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import {
  chatAgentSandboxCounts,
  chatAgentSandboxes,
} from "@/lib/sandboxes/chat-agent-sandboxes";

/**
 * The sandboxes this chat's agent created, live from the app's sandbox list.
 *
 * The list is the signed-in person's own rows and their teams', so a sandbox
 * an agent created on a team computer is here for every member of that team.
 */
export function useChatAgentSandboxes(
  epicId: string,
  chatId: string,
  isTurnRunning: boolean,
  visible: boolean,
): ReadonlyArray<SandboxSummary> {
  const presses = useSandboxPresses();
  const select = useMemo(
    () => chatAgentSandboxSelect(epicId, chatId, presses),
    [epicId, chatId, presses],
  );
  const windowVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
    isDocumentVisible,
  );
  const pending = useIsMutatingOf({ predicate: isSandboxPressMutation }) > 0;
  const { data } = useSandboxListSelection(select, (query) => {
    if (!visible || !windowVisible) return false;
    const rows = select(query.state.data ?? null);
    const shouldPoll =
      rows.length > 0 &&
      (isTurnRunning || chatAgentSandboxCounts(rows).moving > 0 || pending);
    return shouldPoll ? 5_000 : false;
  });
  return data ?? chatAgentSandboxes(undefined, epicId, chatId);
}

/**
 * The chat's rows out of each list answer, handing back the previous array
 * while they are equal: every chat tile reads this, so a tick that moves
 * nothing of this chat's must not re-render it.
 */
function chatAgentSandboxSelect(
  epicId: string,
  chatId: string,
  presses: SandboxPresses,
): (list: SandboxListResponse | null) => ReadonlyArray<SandboxSummary> {
  let last = chatAgentSandboxes(undefined, epicId, chatId);
  return (list) => {
    const rows = chatAgentSandboxes(list, epicId, chatId);
    last = replaceEqualDeep(last, pressedSandboxRows(rows, list, presses));
    return last;
  };
}
