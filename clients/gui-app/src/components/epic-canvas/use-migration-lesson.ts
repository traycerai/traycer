import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useEpicStore } from "@/hooks/use-epic-store";

const CLOSE_MIGRATION_LESSON_METHOD = "epic.closeMigrationLesson";

/**
 * What the surrounding task's host says about the migration lesson, `null` for
 * nothing to show. The word counts only from a host whose last handshake
 * served the close: a lesson that cannot be closed for good would come back at
 * every open.
 */
export function useMigrationLesson(): EpicMigrationLesson | null {
  const lesson = useEpicStore((state) => state.lesson);
  const canClose = useHostSupportsMethod(
    useEpicSessionHostId(),
    CLOSE_MIGRATION_LESSON_METHOD,
  );
  return canClose ? lesson : null;
}
