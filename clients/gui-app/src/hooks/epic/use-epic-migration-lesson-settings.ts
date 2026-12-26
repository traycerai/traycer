import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import type {
  MigrationLessonSettingsRequest,
  MigrationLessonSettingsResponse,
} from "@traycer/protocol/host/epic/migration-lesson";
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
  const { data, entryHash } = useHostQuery<HostRpcRegistry, typeof METHOD>({
    client,
    method: METHOD,
    params: READ,
    cacheKeyIdentity: [viewerUserId],
    options: { enabled: supported && viewerUserId.length > 0 },
  });
  const hasCard =
    supported && data?.outcome === "answered" && data.hasMigratedTask;
  return { savedTick: hasCard ? data.hideForOtherTasks : null, entryHash };
}

/**
 * Saves the tick. The answer says what is saved now, so it replaces the read,
 * for the computer and the person it was pressed on.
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
  return useHostMutation<
    HostRpcRegistry,
    typeof METHOD,
    { readonly queryKey: QueryKey },
    "on" | "off"
  >({
    client,
    method: METHOD,
    mapVariables: (hideForOtherTasks) => ({ action: "set", hideForOtherTasks }),
    options: {
      mutationKey: epicMutationKeys.saveMigrationLessonTick(),
      onMutate: () => ({ queryKey }),
      onSuccess: async (answer, _tick, pressed) => {
        if (answer.outcome !== "answered") return;
        // A read still under way would put the tick from before back.
        await queryClient.cancelQueries({ queryKey: pressed.queryKey });
        queryClient.setQueryData<MigrationLessonSettingsResponse>(
          pressed.queryKey,
          answer,
        );
      },
    },
  });
}
