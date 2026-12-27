import { use, useEffect, useSyncExternalStore } from "react";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import { useMigrationLesson } from "@/components/epic-canvas/use-migration-lesson";
import {
  changeLesson,
  dropLesson,
  openLesson,
  settleLessonSave,
  startLessonSave,
  useLessonPlace,
  useLessonWasClosed,
  useOpenLessonVisit,
  type LessonVisit,
} from "@/components/migration-lesson/lesson-visits";
import { useFirstLaunchWindowIsOpen } from "@/components/migration-lesson/use-first-launch-window-is-open";
import {
  forgetLessonRows,
  keepLessonRows,
  wholeChatList,
} from "@/components/migration-lesson/use-lesson-rows";
import {
  openDialogSurfaces,
  subscribeDialogSurfaces,
} from "@/components/ui/dialog-surfaces";
import { useEpicCloseMigrationLessonMutation } from "@/hooks/epic/use-epic-close-migration-lesson-mutation";
import { useEpicStore } from "@/hooks/use-epic-store";
import { forgetDoneChange } from "@/lib/chat-role-change/change-chat-role";
import { isUnavailableEpicCode } from "@/lib/epics/unavailable-epic";
import { useIsWritingInTask } from "@/lib/epics/writing-in-task";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** A save without an answer by then counts as not saved. */
const SAVE_ANSWER_WITHIN_MS = 10_000;

export interface MigrationLessonWindow {
  readonly visit: LessonVisit;
  /** Saves that it was seen, with the box, and closes once that is saved. */
  readonly proceed: () => void;
  /** Closes at once, and saves that it was seen. */
  readonly dismiss: () => void;
  /** Closes at once and saves nothing. */
  readonly close: () => void;
}

/**
 * The migration lesson over the task in front, `null` while it does not show.
 * It opens on the host's fresh word alone, with a list that is whole, and over
 * nobody who is writing. Mount it once, with the task that is in front.
 */
export function useMigrationLessonWindow(
  waiting: boolean,
): MigrationLessonWindow | null {
  const handle = useOpenEpicHandle();
  const { epicId } = handle;
  const session = useEpicStore((state) => state.ingestFenceIdentity);
  const visit = useOpenLessonVisit(useLessonPlace());
  const failed = useFailureIsShown();
  const covered = waiting || failed;
  const closeLesson = useEpicCloseMigrationLessonMutation();

  const isOver = useLessonIsOver(visit);
  useEffect(() => {
    if (visit === null || !isOver) return;
    dropLesson(visit);
    forgetLessonRows(handle);
  }, [visit, isOver, handle]);
  useOpenWhenDue(session, covered || visit?.openIn === session);

  if (visit === null || visit.openIn !== session) return null;
  if (isOver || covered) return null;

  const seen = { epicId, migratedAt: visit.migratedAt };
  return {
    visit,
    proceed: () => {
      const press = startLessonSave(visit);
      if (press === null) return;
      const onSettled = (saved: boolean): void => {
        settleLessonSave(visit, press, saved);
      };
      setTimeout(() => {
        onSettled(false);
        press.abort();
      }, SAVE_ANSWER_WITHIN_MS);
      closeLesson.mutate({
        ...seen,
        hideForOtherTasks: visit.hideForOthers ? "on" : "off",
        signal: press.signal,
        onSettled,
      });
    },
    dismiss: () => {
      changeLesson(visit, { openIn: null, save: null });
      if (visit.save instanceof AbortController) return;
      closeLesson.mutate({
        ...seen,
        hideForOtherTasks: null,
        signal: undefined,
        onSettled: undefined,
      });
    },
    close: () => {
      changeLesson(visit, { openIn: null, save: null });
    },
  };
}

function useDueLesson(): Extract<
  EpicMigrationLesson,
  { readonly state: "due" }
> | null {
  const word = useMigrationLesson();
  return word?.state === "due" ? word : null;
}

/**
 * Whether what `visit` shows no longer stands. A host that has not spoken yet
 * on this connection, or about this state of the task, ends nothing.
 */
function useLessonIsOver(visit: LessonVisit | null): boolean {
  const gone = useEpicStore(taskIsGone);
  const heardNone = useEpicStore(
    (state) => state.hasCurrentStatusSnapshot && state.lesson === null,
  );
  const due = useDueLesson();
  const isOfAnother =
    visit !== null && due !== null && visit.migratedAt !== due.migratedAt;
  return gone || heardNone || isOfAnother;
}

/** Opens the lesson in this session, once nothing speaks against it. */
function useOpenWhenDue(session: number, held: boolean): void {
  const handle = useOpenEpicHandle();
  const place = useLessonPlace();
  const due = useDueLesson();
  const migratedAt = due?.migratedAt ?? null;
  const hideForOthers = due?.hideForOtherTasks === "unset";
  const wasClosed = useLessonWasClosed(place, migratedAt);
  const listIsWhole = useEpicStore((state) => wholeChatList(state) !== null);
  const gone = useEpicStore(taskIsGone);
  const writing = useIsWritingInTask(handle.epicId);
  const windowIsOpen = useOtherWindowIsOpen();
  const mayOpen =
    listIsWhole && !(held || gone || wasClosed || writing || windowIsOpen);
  useEffect(() => {
    if (!mayOpen || place === null || migratedAt === null) return;
    const rows = wholeChatList(handle.store.getState());
    if (rows === null) return;
    keepLessonRows(handle, rows);
    forgetDoneChange(handle.epicId);
    openLesson({ place, migratedAt, hideForOthers }, session);
  }, [mayOpen, place, migratedAt, hideForOthers, session, handle]);
}

function useOtherWindowIsOpen(): boolean {
  const firstLaunch = useFirstLaunchWindowIsOpen();
  const dialog = useSyncExternalStore(
    subscribeDialogSurfaces,
    () => openDialogSurfaces().length > 0,
  );
  return firstLaunch || dialog;
}

/** The person cannot see the task any more, or another session takes over. */
function taskIsGone(state: OpenEpicState): boolean {
  return (
    state.accessLost ||
    state.epicDeleted !== null ||
    state.poolTaskStatus === "replace" ||
    (state.snapshotFetchError !== null &&
      isUnavailableEpicCode(state.snapshotFetchError.code))
  );
}

function useFailureIsShown(): boolean {
  const session = use(EpicSessionPresentationContext);
  const fetchFailed = useEpicStore(
    (state) => state.snapshotFetchError !== null,
  );
  return (
    fetchFailed ||
    (session?.kind === "failed" && session.successorPending !== true)
  );
}
