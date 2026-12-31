import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const NOT_SAVED =
  "Couldn't save that you've seen \"What changed in this task\". It will show once more.";

export interface MigrationLessonClose {
  readonly epicId: string;
  readonly migratedAt: number;
  /** `null` leaves the saved tick as it is. */
  readonly hideForOtherTasks: "on" | "off" | null;
  /** Ends a call that is still on its way. */
  readonly signal: AbortSignal | undefined;
  /**
   * Hears whether it was saved, also after the task has left the screen.
   * Without it no window is left to say so, and a toast says what was not saved.
   */
  readonly onSettled: ((saved: boolean) => void) | undefined;
}

/** Tells the task's computer that the person has seen the migration lesson. */
export function useEpicCloseMigrationLessonMutation() {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "epic.closeMigrationLesson",
    unknown,
    MigrationLessonClose
  >({
    client: useEpicSessionHostClient(),
    method: "epic.closeMigrationLesson",
    mapVariables: ({ epicId, migratedAt, hideForOtherTasks }) => ({
      epicId,
      migratedAt,
      ...(hideForOtherTasks === null ? {} : { hideForOtherTasks }),
    }),
    dispatchSignalFor: ({ signal }) => signal,
    options: {
      mutationKey: epicMutationKeys.closeMigrationLesson(),
      onSuccess: (answer, { onSettled }) => {
        const saved = answer.outcome === "saved";
        if (saved) {
          // The tick is the person's, so Settings reads it again of any computer.
          void queryClient.invalidateQueries({
            predicate: ({ queryKey }) =>
              hostQueryKeys.matchesMethodOnAnyHost(
                queryKey,
                "epic.migrationLessonSettings",
              ),
          });
        }
        if (onSettled !== undefined) onSettled(saved);
        else if (!saved) toast.error(NOT_SAVED);
      },
      onError: (error, { onSettled }) => {
        if (onSettled !== undefined) onSettled(false);
        else toastFromHostError(error, NOT_SAVED);
      },
    },
  });
}
