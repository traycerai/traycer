import { useQueryClient } from "@tanstack/react-query";
import type { MigrationLessonSettingsRequest } from "@traycer/protocol/host/epic/migration-lesson";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useHostMutation,
  useHostQuery,
  useHostQueryEntry,
} from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useOptionalHostClient, type HostRpcRegistry } from "@/lib/host";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";

const METHOD = "epic.migrationLessonSettings";
const READ: MigrationLessonSettingsRequest = { action: "read" };

/** What is saved of "Don't show for migrated tasks", `unset` for never chosen. */
export type MigrationLessonTick = "on" | "off" | "unset";

/**
 * What the computer of this window says about the person's migrated tasks. The
 * answer is the person's, so it is kept under their id.
 */
export function useEpicMigrationLessonSettings(): {
  /** `null` unless the computer says that the person has a migrated task. */
  readonly savedTick: MigrationLessonTick | null;
  /** Names this computer and this person. */
  readonly entryHash: string;
} {
  const client = useOptionalHostClient();
  const supported =
    useHostMethodSupport(useRequesterHostId(client), METHOD) === true;
  const viewerUserId = useCloudChatViewerId();
  const { isSuccess, data, entryHash } = useHostQuery<
    HostRpcRegistry,
    typeof METHOD
  >({
    client,
    method: METHOD,
    params: READ,
    cacheKeyIdentity: [viewerUserId],
    options: { enabled: supported && viewerUserId.length > 0 },
  });
  // After a failed read the answer from before it is still in `data`.
  const hasCard =
    supported &&
    isSuccess &&
    data.outcome === "answered" &&
    data.hasMigratedTask;
  return { savedTick: hasCard ? data.hideForOtherTasks : null, entryHash };
}

/**
 * Saves the tick, and then reads again what is saved, for the computer and the
 * person it was pressed on. The save is pending until that read is in.
 */
export function useSaveMigrationLessonTick() {
  const client = useOptionalHostClient();
  const queryClient = useQueryClient();
  const { queryKey } = useHostQueryEntry<HostRpcRegistry, typeof METHOD>({
    client,
    method: METHOD,
    params: READ,
    cacheKeyIdentity: [useCloudChatViewerId()],
  });
  const save = useHostMutation<
    HostRpcRegistry,
    typeof METHOD,
    unknown,
    "on" | "off"
  >({
    client,
    method: METHOD,
    mapVariables: (hideForOtherTasks) => ({
      action: "set",
      hideForOtherTasks,
    }),
    options: {
      mutationKey: epicMutationKeys.saveMigrationLessonTick(),
      onSettled: async (answer) => {
        // Not `answer` itself: a newer read can have come in since the press.
        // After a save that failed, the read is only marked as old: read at
        // once it can fail too, and that takes the window and its message
        // away.
        await queryClient.invalidateQueries({
          queryKey,
          refetchType: answer?.outcome === "answered" ? "active" : "none",
        });
      },
    },
  });
  return {
    save,
    /** A save has failed since the tick was read, and may be stored all the same. */
    isSavedTickInDoubt: () =>
      queryClient.getQueryState(queryKey)?.isInvalidated === true,
  };
}
