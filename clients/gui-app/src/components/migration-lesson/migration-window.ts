import type { CountedMigrationLesson } from "@/components/epic-canvas/use-migration-lesson";
import type { EpicMigrationSlice } from "@/stores/epics/open-epic/store";

/** All that decides which window the migration of a task shows. */
export interface MigrationMoment {
  readonly migration: EpicMigrationSlice["status"];
  /** The host's word on this connection, `null` for none. */
  readonly word: CountedMigrationLesson["state"] | null;
  /** Whether the host has answered on this connection, about the task as it is now. */
  readonly settled: boolean;
  /** Whether the big window showed the wait until now. */
  readonly waitIsOn: boolean;
  readonly list: "whole" | "failed" | "on-its-way";
  readonly lessonWasClosed: boolean;
  readonly firstLaunchWindowIsOpen: boolean;
  /** Access is lost, or the task is deleted. */
  readonly gone: boolean;
  readonly cannotLoad: boolean;
}

/**
 * The big window of a migration: the wait, or the lesson it turns into. A wait
 * without a lesson closes by itself. It is `null` while there is none: the small
 * window then says that the migration is not allowed, or shows it while the
 * first-launch window is open, and the lesson opens by its own rules.
 *
 * Once it shows the wait it stays through a retry, a new connection and a
 * restart of the host, until the host has settled on what comes after it.
 */
export function migrationWindow(
  moment: MigrationMoment,
): "wait" | "lesson" | null {
  if (moment.gone || moment.migration === "not-allowed") return null;
  if (moment.migration !== "idle") {
    return moment.waitIsOn || !moment.firstLaunchWindowIsOpen ? "wait" : null;
  }
  return moment.waitIsOn && !moment.cannotLoad ? afterTheWait(moment) : null;
}

/** What follows the wait once no migration runs, or has only been reset. */
function afterTheWait(
  moment: Pick<
    MigrationMoment,
    "settled" | "word" | "list" | "lessonWasClosed"
  >,
): "wait" | "lesson" | null {
  if (!moment.settled) return "wait";
  switch (moment.word) {
    case null:
      return null;
    case "expected":
    case "pending":
      return "wait";
    case "due":
      if (moment.lessonWasClosed || moment.list === "failed") return null;
      return moment.list === "whole" ? "lesson" : "wait";
  }
}
