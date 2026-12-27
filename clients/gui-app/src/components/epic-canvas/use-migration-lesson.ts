import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import { useEpicStore } from "@/hooks/use-epic-store";

/** A word on the migration lesson that can show, open or hold something. */
export type CountedMigrationLesson = Exclude<
  EpicMigrationLesson,
  { readonly state: "hidden" }
>;

/**
 * What the last word of the surrounding task's host counts as, `null` for none.
 * A hidden one counts as none. Every surface reads the word through here.
 */
export function useCountedMigrationLesson(): CountedMigrationLesson | null {
  return useEpicStore(({ lesson }) =>
    lesson?.state === "hidden" ? null : lesson,
  );
}

/**
 * What the surrounding task's host says about the migration lesson, `null` for
 * nothing to show. The word counts only while the connection and the epoch it
 * came under are the current ones. Nothing else decides whether it shows: the
 * word also says that this host can save the close.
 */
export function useMigrationLesson(): CountedMigrationLesson | null {
  const word = useCountedMigrationLesson();
  const isCurrent = useEpicStore((state) => state.hasCurrentStatusSnapshot);
  return isCurrent ? word : null;
}
