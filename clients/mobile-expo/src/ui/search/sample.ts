import type {
  ChatSearchChatMatch,
  ChatSearchScope,
} from "@traycer/protocol/host/chat-search/schemas";
import type { ComputerClient } from "../../client";
import type { SearchBase, SearchRun, SearchState } from "./run";

/** The sample workspace has no index, so its chats are found by title. */
export function searchSample(
  computer: ComputerClient,
  base: SearchBase,
): SearchRun {
  let state: SearchState = { kind: "loading", failing: false };
  let started = false;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    more: () => undefined,
    subscribe(listener) {
      listeners.add(listener);
      if (!started) {
        started = true;
        void matches(computer, base.query, base.scope).then((chatMatches) => {
          state = {
            kind: "ready",
            results: {
              chatMatches,
              messageMatches: [],
              chatNextCursor: null,
              messageNextCursor: null,
            },
            loadingMore: false,
            moreError: null,
            indexing: false,
          };
          for (const each of listeners) each();
        });
      }
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

async function matches(
  computer: ComputerClient,
  query: string,
  scope: ChatSearchScope,
): Promise<ChatSearchChatMatch[]> {
  const wanted = query.toLowerCase();
  const tasks = (await computer.tasks()).filter(
    (task) => scope.kind === "all-accessible-tasks" || task.id === scope.epicId,
  );
  const found = await Promise.all(
    tasks.map(async (task) =>
      (await computer.chats(task.id)).flatMap((chat) => {
        const start = chat.title.toLowerCase().indexOf(wanted);
        if (start < 0) return [];
        return {
          epicId: task.id,
          ownerUserId: "",
          chatId: chat.id,
          title: chat.title,
          lifecycleState: chat.archived
            ? ("archived" as const)
            : ("active" as const),
          updatedAt: chat.updatedAt ?? task.updatedAt ?? Date.now(),
          mark: null,
          titleHighlights: [{ start, end: start + wanted.length }],
          messageMatchCount: 0,
        };
      }),
    ),
  );
  return found.flat();
}
