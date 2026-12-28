import {
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import {
  useChoosing,
  type Choosing,
} from "@/components/chat-choices/use-choosing";
import { useMigrationLesson } from "@/components/epic-canvas/use-migration-lesson";
import {
  beforeNowPairs,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import {
  NOTHING_LIT_OR_OPEN,
  withOpen,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";
import { lessonChats } from "@/components/migration-lesson/lesson-chats";
import {
  changeLesson,
  changeWait,
  dropLesson,
  endWait,
  keepWait,
  openLesson,
  settleLessonSave,
  startLessonSave,
  useLessonPlace,
  useLessonWasClosed,
  useMigrationWait,
  useOpenLessonVisit,
  type LessonVisit,
  type MigrationWait,
} from "@/components/migration-lesson/lesson-visits";
import {
  migrationWindow,
  type MigrationMoment,
} from "@/components/migration-lesson/migration-window";
import {
  NOTHING_SAID,
  useComputerChats,
  type ComputerChats,
} from "@/components/migration-lesson/use-computer-chats";
import { useFirstLaunchWindowIsOpen } from "@/components/migration-lesson/use-first-launch-window-is-open";
import {
  forgetLessonRows,
  keepLessonRows,
  wholeChatList,
} from "@/components/migration-lesson/use-lesson-rows";
import { useWaitRows } from "@/components/migration-lesson/use-wait-rows";
import {
  rolesAreKnown,
  waitChats,
  waitPairs,
  withChoices,
} from "@/components/migration-lesson/wait-pairs";
import {
  FIRST_STEP,
  furthest,
  progressOf,
  type WaitProgress,
} from "@/components/migration-lesson/wait-progress";
import {
  openDialogSurfaces,
  subscribeDialogSurfaces,
} from "@/components/ui/dialog-surfaces";
import {
  useCloudChatViewerId,
  type CloudChatListAnswer,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicCloseMigrationLessonMutation } from "@/hooks/epic/use-epic-close-migration-lesson-mutation";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import { forgetDoneChange } from "@/lib/chat-role-change/change-chat-role";
import {
  filterDeletedCloudChats,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import { isUnavailableEpicCode } from "@/lib/epics/unavailable-epic";
import { useIsWritingInTask } from "@/lib/epics/writing-in-task";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicMigrationSlice,
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/** A save without an answer by then counts as not saved. */
const SAVE_ANSWER_WITHIN_MS = 10_000;

/**
 * How long the wait lasts for a lesson that is due but has no whole list. News
 * of a chat can overtake each read of the list, and the next is 20 s later.
 */
const WHOLE_LIST_WITHIN_MS = 30_000;

/**
 * Since when each session waits for that list, in the status cycle it is in. The
 * time runs on while another task is in front, as the list is read there too.
 */
const waitsForListSince = new WeakMap<
  OpenEpicStoreHandle,
  { readonly cycle: number; readonly since: number }
>();

export interface MigrationLessonWindow {
  readonly shows: "lesson";
  readonly visit: LessonVisit;
  /** Saves that it was seen, with the box, and closes once that is saved. */
  readonly proceed: () => void;
  /** Closes at once, and saves that it was seen. */
  readonly dismiss: () => void;
  /** Closes at once and saves nothing. */
  readonly close: () => void;
}

/** What the list of the wait shows, and of its failure. */
export interface WaitList extends Pick<
  MigrationWait,
  "beganIn" | "computer" | "view"
> {
  /** Each chosen one stands where it was chosen to go. */
  readonly chats: readonly BeforeNowChat[];
  readonly choosing: Choosing;
  /** Whether both lists have answered this try, with what each chat becomes. */
  readonly isWhole: boolean;
  readonly onViewChange: (view: BeforeNowState) => void;
}

export interface MigrationWaitWindow {
  readonly shows: "wait";
  readonly progress: WaitProgress;
  readonly connectionIsLost: boolean;
}

type WaitOrFailure = MigrationWaitWindow | { readonly shows: "failure" };

export type MigrationWindow =
  | MigrationLessonWindow
  | (WaitOrFailure & { readonly list: WaitList });

/**
 * What the big window of a migration shows over the task in front, `null` while
 * there is none: a migration then has the small window. It shows the wait when
 * the host expects a lesson, and turns into that lesson at the end. The lesson
 * alone opens on the host's fresh word, with a list that is whole, and over
 * nobody who is writing. Mount it once, with the task that is in front.
 *
 * `cloudChats` and the task's computer give the wait its names, and nothing else
 * waits for them.
 */
export function useMigrationLessonWindow(
  tabId: string,
  migration: EpicMigrationSlice,
  cloudChats: CloudChatListAnswer,
): MigrationWindow | null {
  const handle = useOpenEpicHandle();
  const { epicId } = handle;
  const session = useEpicStore((state) => state.ingestFenceIdentity);
  const place = useLessonPlace();
  const visit = useOpenLessonVisit(place);
  const failed = useFailureIsShown();
  const covered = migration.status !== "idle" || failed;
  const closeLesson = useEpicCloseMigrationLessonMutation();

  const isOver = useLessonIsOver(visit);
  useEffect(() => {
    if (visit === null || !isOver) return;
    dropLesson(visit);
    forgetLessonRows(handle);
  }, [visit, isOver, handle]);

  const wait = useWaitOfSession(place, session);
  const moment = useTaskMoment(place);
  const next = migrationWindow({
    ...moment,
    migration: migration.status,
    waitIsOn: wait !== null,
    cannotLoad: failed,
  });
  const waitWindow = useWaitWindow(migration, wait?.progress ?? null);
  const list = useWaitList(place, cloudChats, {
    session,
    wait,
    shows: waitWindow.shows,
    settled: moment.settled,
    computerIsAtIt: next === "wait" && isAtIt(migration, moment.settled),
  });
  useOpenWhenDue(
    session,
    covered || visit?.openIn === session,
    next === "lesson" ? list.view : null,
  );

  const lessonShows =
    visit !== null && visit.openIn === session && !isOver && !covered;
  // The wait stays in sight until the lesson is there to take its place.
  const waitShows = next !== null && !lessonShows;
  useKeepWait(tabId, place, {
    shows: waitShows,
    session,
    beganIn: list.beganIn,
    computer: list.computer,
    progress: waitWindow.shows === "wait" ? waitWindow.progress : null,
  });

  if (waitShows) return { ...waitWindow, list };
  if (!lessonShows) return null;

  const seen = { epicId, migratedAt: visit.migratedAt };
  return {
    shows: "lesson",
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

/** The part of the moment that the task's own state decides. */
function useTaskMoment(
  place: string | null,
): Omit<MigrationMoment, "migration" | "waitIsOn" | "cannotLoad"> {
  const word = useMigrationLesson();
  const lessonWasClosed = useLessonWasClosed(
    place,
    word?.state === "due" ? word.migratedAt : null,
  );
  const settled = useEpicStore((state) => state.hasCurrentStatusSnapshot);
  const list = useEpicStore(chatList);
  const listIsLate = useListIsLate(
    settled && word?.state === "due" && list === "on-its-way",
  );
  return {
    word: word?.state ?? null,
    settled,
    list: listIsLate ? "failed" : list,
    lessonWasClosed,
    firstLaunchWindowIsOpen: useFirstLaunchWindowIsOpen(),
    gone: useEpicStore(taskIsGone),
  };
}

function useListIsLate(waits: boolean): boolean {
  const handle = useOpenEpicHandle();
  const cycle = useEpicStore((state) => state.statusCycle);
  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    if (!waits) return;
    const held = waitsForListSince.get(handle);
    const since = held?.cycle === cycle ? held.since : Date.now();
    waitsForListSince.set(handle, { cycle, since });
    const timer = setTimeout(
      () => setIsLate(true),
      Math.max(0, since + WHOLE_LIST_WITHIN_MS - Date.now()),
    );
    return () => {
      clearTimeout(timer);
      setIsLate(false);
    };
  }, [handle, cycle, waits]);
  return isLate;
}

/**
 * The wait that is on in this session. A task that starts a new session on the
 * screen, as a retry does, takes its wait along. One that comes back to the
 * screen in a new session does not: the host says again what is to come.
 */
function useWaitOfSession(
  place: string | null,
  session: number,
): MigrationWait | null {
  const wait = useMigrationWait(place);
  const [sessions, setSessions] = useState({ now: session, before: session });
  if (sessions.now !== session) {
    setSessions({ now: session, before: sessions.now });
  }
  if (wait === null) return null;
  const { before } = sessions;
  return wait.session === session || wait.session === before ? wait : null;
}

/**
 * Whether the host itself says so, on this connection and of this try: only then
 * does it name the chats. It does when the migration has failed too.
 */
function isAtIt(migration: EpicMigrationSlice, settled: boolean): boolean {
  return (
    settled &&
    migration.status !== "idle" &&
    migration.retryIsUnanswered !== true
  );
}

/** The list of the `wait` that is on, or of one that begins now. */
function useWaitList(
  place: string | null,
  cloudChats: CloudChatListAnswer,
  now: {
    readonly session: number;
    readonly wait: MigrationWait | null;
    readonly shows: WaitOrFailure["shows"];
    readonly settled: boolean;
    readonly computerIsAtIt: boolean;
  },
): WaitList {
  const { wait } = now;
  const {
    beganIn,
    triedIn,
    computer: held,
    view: heldView,
  } = wait ?? {
    beganIn: now.session,
    triedIn: now.session,
    computer: NOTHING_SAID,
    view: NOTHING_LIT_OR_OPEN,
  };
  // Only a failure has no progress, so the first wait after it is a new try.
  const isNewTry = wait?.progress === null && now.shows === "wait";
  const { rows, isAnswered } = useWaitRows(
    cloudChats,
    beganIn,
    isNewTry ? Infinity : triedIn,
    wait !== null,
  );
  const {
    isAnswered: rolesCount,
    namesNone,
    ...computer
  } = useComputerChats(held, {
    tries: held.tries + (isNewTry ? 1 : 0),
    failures: cloudChats.errorUpdateCount,
    mayAsk: now.computerIsAtIt,
    mayCount: now.computerIsAtIt || (now.settled && wait !== null),
  });
  const named = useWithoutDeleted(computer.chats);
  const suggested = useMemo(
    () => waitChats(rows, named, rolesCount),
    [rows, named, rolesCount],
  );
  const drawnOn = useMemo(
    () =>
      rolesCount ? new Map(named.map((chat) => [chat.chatId, chat])) : null,
    [named, rolesCount],
  );
  const choosing = useChoosing(namesNone ? "none" : drawnOn);
  const answer = choosing.task.newest;
  const chats = useMemo(
    () =>
      drawnOn === null ? suggested : withChoices(suggested, drawnOn, answer),
    [suggested, drawnOn, answer],
  );
  // Only as an answer comes: after it the person can close the bot again.
  const view =
    rolesCount && computer.chats !== held.chats
      ? withLitInSight(heldView, waitPairs(chats))
      : heldView;
  useLayoutEffect(() => {
    if (place !== null && view !== heldView) changeWait(place, view);
  }, [place, view, heldView]);
  return {
    beganIn,
    computer,
    chats,
    choosing,
    // By what the computer says: one it does not know counts for the end too.
    isWhole: isAnswered && rolesCount && rolesAreKnown(suggested),
    view,
    onViewChange: (next) => {
      if (place !== null) changeWait(place, next);
    },
  };
}

/** The `chats` of the task's computer without those the person just deleted. */
function useWithoutDeleted(
  chats: ComputerChats["chats"],
): ComputerChats["chats"] {
  const { epicId: taskId } = useOpenEpicHandle();
  const ownerUserId = useCloudChatViewerId();
  const ownerHostId = useEpicSessionHostId() ?? "";
  const deletions = useCloudChatDeletions();
  return useMemo(
    () =>
      filterDeletedCloudChats(
        chats.map((chat) => ({
          ...chat,
          identity: { taskId, ownerUserId, chatId: chat.chatId },
          ownerHostId,
        })),
        deletions,
      ),
    [chats, taskId, ownerUserId, ownerHostId, deletions],
  );
}

/** What the wait shows of a migration that was `held` far when last drawn. */
function useWaitWindow(
  migration: EpicMigrationSlice,
  held: WaitProgress | null,
): WaitOrFailure {
  const reconnecting = useEpicStore(
    (state) => state.controlTransportStatus === "reconnecting",
  );
  const session = use(EpicSessionPresentationContext);
  if (migration.status === "running") {
    const now = progressOf(migration);
    return {
      shows: "wait",
      progress: held === null ? now : furthest(held, now),
      connectionIsLost: migration.waitingForConnection === true,
    };
  }
  // A failed session keeps its last state until the new one is there, also when
  // that one takes so long that it is said to have failed.
  const newOneIsComing =
    session?.kind === "establishing" ||
    (session?.kind === "failed" && session.successorPending === true);
  if (migration.status === "error" && !newOneIsComing) {
    return { shows: "failure" };
  }
  return {
    shows: "wait",
    progress: held ?? FIRST_STEP,
    connectionIsLost: reconnecting,
  };
}

/**
 * Keeps the wait while it shows, so it goes on after a look at another task. It
 * ends as soon as it does not show any more, and with the tab of its task.
 */
function useKeepWait(
  tabId: string,
  place: string | null,
  wait: Omit<MigrationWait, "view" | "triedIn"> & { readonly shows: boolean },
): void {
  const handle = useOpenEpicHandle();
  const { shows, session, beganIn, progress } = wait;
  const { tries, failures, chats } = wait.computer;
  const step = progress?.step ?? null;
  const percent = progress?.percent ?? null;
  useEffect(() => {
    if (place === null) return;
    if (!shows) {
      endWait(place, handle);
      return;
    }
    keepWait(place, {
      session,
      beganIn,
      computer: { tries, failures, chats },
      progress: step === null ? null : { step, percent },
    });
  }, [
    place,
    handle,
    session,
    beganIn,
    shows,
    step,
    percent,
    tries,
    failures,
    chats,
  ]);
  useEffect(
    () => () => {
      const { openTabOrder } = useEpicCanvasStore.getState();
      if (place !== null && !openTabOrder.includes(tabId)) {
        endWait(place, handle);
      }
    },
    [place, handle, tabId],
  );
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
  const gone = useEpicStore(lessonIsGone);
  const settled = useEpicStore((state) => state.hasCurrentStatusSnapshot);
  const heardNone = useMigrationLesson() === null && settled;
  const due = useDueLesson();
  const isOfAnother =
    visit !== null && due !== null && visit.migratedAt !== due.migratedAt;
  return gone || heardNone || isOfAnother;
}

/**
 * Opens the lesson in this session, once nothing speaks against it. One that
 * takes the place of the wait, with its `viewOfWait`, asks for less: its window
 * is open already.
 */
function useOpenWhenDue(
  session: number,
  held: boolean,
  viewOfWait: BeforeNowState | null,
): void {
  const handle = useOpenEpicHandle();
  const place = useLessonPlace();
  const due = useDueLesson();
  const migratedAt = due?.migratedAt ?? null;
  const hideForOthers = due?.hideForOtherTasks === "unset";
  const wasClosed = useLessonWasClosed(place, migratedAt);
  const listIsWhole = useEpicStore((state) => wholeChatList(state) !== null);
  const gone = useEpicStore(lessonIsGone);
  const writing = useIsWritingInTask(handle.epicId);
  const windowIsOpen = useOtherWindowIsOpen();
  const mayOpen =
    listIsWhole &&
    !(held || gone || wasClosed) &&
    (viewOfWait !== null || !(writing || windowIsOpen));
  useEffect(() => {
    if (!mayOpen || place === null || migratedAt === null) return;
    const rows = wholeChatList(handle.store.getState());
    if (rows === null) return;
    keepLessonRows(handle, rows);
    forgetDoneChange(handle.epicId);
    openLesson(
      { place, migratedAt, hideForOthers },
      session,
      viewOfWait === null
        ? null
        : {
            ...withLitInSight(
              viewOfWait,
              beforeNowPairs(lessonChats(rows, migratedAt)),
            ),
            // The list stays where it is.
            sought: null,
          },
    );
  }, [mayOpen, place, migratedAt, hideForOthers, session, viewOfWait, handle]);
}

/** `view`, with what the lit chat is folded away in open in `pairs`. */
function withLitInSight(
  view: BeforeNowState,
  pairs: readonly BeforeNowPair[],
): BeforeNowState {
  return view.lit === null ? view : withOpen(view, pairs, view.lit.chatId);
}

function useOtherWindowIsOpen(): boolean {
  const firstLaunch = useFirstLaunchWindowIsOpen();
  const dialog = useSyncExternalStore(
    subscribeDialogSurfaces,
    () => openDialogSurfaces().length > 0,
  );
  return firstLaunch || dialog;
}

function chatList(state: OpenEpicState): MigrationMoment["list"] {
  if (wholeChatList(state) !== null) return "whole";
  return state.chatRecordListFailed ? "failed" : "on-its-way";
}

/** The person cannot see the task any more. */
function taskIsGone(state: OpenEpicState): boolean {
  return (
    state.accessLost ||
    state.epicDeleted !== null ||
    (state.snapshotFetchError !== null &&
      isUnavailableEpicCode(state.snapshotFetchError.code))
  );
}

/**
 * Whether this session can show no lesson: the task is gone, or another session
 * takes it over. A wait goes on in that one.
 */
function lessonIsGone(state: OpenEpicState): boolean {
  return taskIsGone(state) || state.poolTaskStatus === "replace";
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
