import { useHostMutation } from "@/hooks/host/use-host-query";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";

export interface MigrationLessonClose {
  readonly epicId: string;
  readonly migratedAt: number;
  /** `null` leaves the saved tick as it is. */
  readonly hideForOtherTasks: "on" | "off" | null;
  /** Ends a call that is still on its way. */
  readonly signal: AbortSignal | undefined;
  /** Hears whether it was saved, also after the task has left the screen. */
  readonly onSettled: ((saved: boolean) => void) | undefined;
}

/** Tells the task's computer that the person has seen the migration lesson. */
export function useEpicCloseMigrationLessonMutation() {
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
        onSettled?.(answer.outcome === "saved");
      },
      onError: (_error, { onSettled }) => {
        onSettled?.(false);
      },
    },
  });
}
