import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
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
import { toastFromHostError } from "@/lib/host-error-toast";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";

const METHOD = "epic.migrationLessonSettings";
const READ: MigrationLessonSettingsRequest = { action: "read" };
const NOT_SAVED = "Couldn't save. Try again.";

/** What is saved of "Auto-close on done in the future", `unset` for never chosen. */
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
    options: {
      enabled: supported && viewerUserId.length > 0,
      // The person can have got their first migrated task since the last look.
      refetchOnMount: "always",
    },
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
 * person it was pressed on. The save is pending until that read is in. Their
 * saves go out one after the other, in the order they were pressed.
 *
 * `failure` is where the person reads that it was not saved: `inline` leaves it
 * to the caller, `toast` says it here, also after the caller has unmounted.
 */
export function useSaveMigrationLessonTick(failure: "inline" | "toast") {
  const client = useOptionalHostClient();
  const queryClient = useQueryClient();
  const hostId = useRequesterHostId(client);
  const viewerUserId = useCloudChatViewerId();
  const { queryKey } = useHostQueryEntry<HostRpcRegistry, typeof METHOD>({
    client,
    method: METHOD,
    params: READ,
    cacheKeyIdentity: [viewerUserId],
  });
  return useHostMutation<HostRpcRegistry, typeof METHOD, unknown, "on" | "off">(
    {
      client,
      method: METHOD,
      mapVariables: (hideForOtherTasks) => ({
        action: "set",
        hideForOtherTasks,
      }),
      options: {
        mutationKey: epicMutationKeys.saveMigrationLessonTick(),
        scope: { id: JSON.stringify([METHOD, hostId, viewerUserId]) },
        onSuccess: async (answer) => {
          if (answer.outcome !== "answered") {
            if (failure === "toast") toast.error(NOT_SAVED);
            return;
          }
          // Not `answer` itself: a newer read can have come in since the press.
          await queryClient.invalidateQueries({ queryKey });
        },
        onError: (error) => {
          if (failure === "toast") toastFromHostError(error, NOT_SAVED);
        },
      },
    },
  );
}
