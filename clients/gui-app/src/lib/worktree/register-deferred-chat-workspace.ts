import type { QueryClient } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { markEpicCreateSeedPending } from "@/lib/worktree/pending-epic-create-seeds";

/** Rereads the task's folders once a chat's worktree, made after its create, is there. */
export function registerDeferredChatWorkspace(input: {
  readonly deferred: boolean;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly messageId: string;
  readonly queryClient: QueryClient;
}): void {
  const { deferred, epicId, chatId, hostId, messageId, queryClient } = input;
  if (!deferred) return;
  // The tile may open before the deferred create publishes its workspace.
  markEpicCreateSeedPending(epicId, chatId, {
    hostId,
    seededMessageId: messageId,
    seedRows: false,
    heldForDeferredCreate: false,
    release: () => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.method<
          HostRpcRegistry,
          "worktree.listBindingsForEpic"
        >(hostId, "worktree.listBindingsForEpic", { epicId }),
      });
    },
  });
}
