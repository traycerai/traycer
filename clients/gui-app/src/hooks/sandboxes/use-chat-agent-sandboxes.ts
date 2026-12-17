import { useMemo, useSyncExternalStore } from "react";
import { matchMutation, replaceEqualDeep } from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { useSandboxListSelection } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  labelSandboxSummary,
  useSandboxPressLabels,
} from "@/hooks/sandboxes/sandbox-press-labels";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { sandboxMutationKeys } from "@/lib/query-keys";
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
  const select = useMemo(
    () => chatAgentSandboxSelect(epicId, chatId),
    [epicId, chatId],
  );
  const windowVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
    isDocumentVisible,
  );
  const pending =
    useIsMutatingOf({
      predicate: (mutation) =>
        matchMutation({ mutationKey: sandboxMutationKeys.verbs() }, mutation) ||
        matchMutation(
          { mutationKey: sandboxMutationKeys.destroys() },
          mutation,
        ),
    }) > 0;
  const { data } = useSandboxListSelection(select, (query) => {
    if (!visible || !windowVisible) return false;
    const rows = select(query.state.data ?? null);
    const shouldPoll =
      rows.length > 0 &&
      (isTurnRunning || chatAgentSandboxCounts(rows).moving > 0 || pending);
    return shouldPoll ? 5_000 : false;
  });
  return useSandboxPressLabels(
    data ?? chatAgentSandboxes(undefined, epicId, chatId),
    labelSandboxSummary,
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
