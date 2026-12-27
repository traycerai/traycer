import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import { useEpicStore } from "@/hooks/use-epic-store";

/**
 * What the surrounding task's host says about the migration lesson, `null` for
 * nothing to show. The word counts only while the connection and the epoch it
 * came under are the current ones. Nothing else decides whether it shows: the
 * word also says that this host can save the close.
 */
export function useMigrationLesson(): EpicMigrationLesson | null {
  return useEpicStore((state) =>
    state.hasCurrentStatusSnapshot ? state.lesson : null,
  );
}
