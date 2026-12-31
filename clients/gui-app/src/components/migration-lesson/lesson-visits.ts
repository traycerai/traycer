import { useEffect, useState } from "react";
import { create } from "zustand";
import { useCountedMigrationLesson } from "@/components/epic-canvas/use-migration-lesson";
import {
  NOTHING_LIT_OR_OPEN,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";
import type { ComputerChats } from "@/components/migration-lesson/use-computer-chats";
import type { WaitProgress } from "@/components/migration-lesson/wait-progress";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import { mintIngestFenceIdentity } from "@/stores/epics/open-epic/ingest-fence-identity";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** How long another window waits for a lesson that does not open. */
const WAIT_FOR_LESSON_MS = 30_000;

/**
 * What the person did with the window of one migration. It is kept while the
 * app runs, so it outlives the task leaving the screen.
 */
export interface LessonVisit {
  /** The person, the computer and the task. */
  readonly place: string;
  readonly migratedAt: number;
  /** The session of the task that shows it, `null` once it was closed. */
  readonly openIn: number | null;
  /** The box "Auto-close on done in the future". */
  readonly hideForOthers: boolean;
  readonly view: BeforeNowState;
  /** The press of Continue that is on its way, or how the last one ended. */
  readonly save: AbortController | "failed" | null;
}

const useVisits = create<ReadonlyMap<string, LessonVisit>>(() => new Map());

function keyOf(visit: Pick<LessonVisit, "place" | "migratedAt">): string {
  return `${visit.place}@${String(visit.migratedAt)}`;
}

/** Names the person, the computer and the task around, `null` without a task. */
export function useLessonPlace(): string | null {
  const personId = useCloudChatViewerId();
  const hostId = useEpicSessionHostId();
  const epicId = useMaybeOpenEpicHandle()?.epicId ?? null;
  return epicId === null ? null : JSON.stringify([personId, hostId, epicId]);
}

/** The visit at `place` that is not closed. There is at most one. */
export function useOpenLessonVisit(place: string | null): LessonVisit | null {
  return useVisits((visits) => {
    for (const visit of visits.values()) {
      if (visit.place === place && visit.openIn !== null) return visit;
    }
    return null;
  });
}

/**
 * Whether the task around has the lesson open, or the wait that leads to it,
 * seen or not at this moment.
 */
export function useHasOpenLesson(): boolean {
  const place = useLessonPlace();
  const visit = useOpenLessonVisit(place);
  const wait = useMigrationWait(place);
  return visit !== null || wait !== null;
}

/** Whether the person closed it at `place`, with `null` for any migration. */
export function useLessonWasClosed(
  place: string | null,
  migratedAt: number | null,
): boolean {
  return useVisits((visits) =>
    [...visits.values()].some(
      (visit) =>
        visit.place === place &&
        visit.openIn === null &&
        (migratedAt === null || visit.migratedAt === migratedAt),
    ),
  );
}

/**
 * Since when another window of each session waits for its lesson, 0 once the
 * wait of the big window has ended there: that one has waited enough.
 */
const waitingSince = new WeakMap<OpenEpicStoreHandle, number>();

/**
 * Whether another window about the migration waits for the lesson: it or its
 * wait is open, or the host has a word on it and the person did not close it
 * yet. A lesson that does not open holds the other back for
 * `WAIT_FOR_LESSON_MS` at most, from the moment that one `wantsToShow`, and no
 * longer at all once the wait has ended without it.
 */
export function useLessonComesFirst(wantsToShow: boolean): boolean {
  const place = useLessonPlace();
  const session = useEpicStore((state) => state.ingestFenceIdentity);
  const visit = useOpenLessonVisit(place);
  const wait = useMigrationWait(place);
  const word = useCountedMigrationLesson();
  const wasClosed = useLessonWasClosed(
    place,
    word?.state === "due" ? word.migratedAt : null,
  );
  const isOpenHere = visit?.openIn === session || wait?.session === session;
  const isExpected =
    visit !== null || wait !== null || (word !== null && !wasClosed);
  const waitIsOver = useWaitIsOver(wantsToShow && isExpected && !isOpenHere);
  return isOpenHere || (isExpected && !waitIsOver);
}

/** The time runs on while another task is in front. */
function useWaitIsOver(waits: boolean): boolean {
  const handle = useOpenEpicHandle();
  const [isOver, setIsOver] = useState(false);
  useEffect(() => {
    if (!waits) {
      waitingSince.delete(handle);
      return;
    }
    const since = waitingSince.get(handle) ?? Date.now();
    waitingSince.set(handle, since);
    // A browser takes a delay far below 0 for one of many days.
    const timer = setTimeout(
      () => setIsOver(true),
      Math.max(0, since + WAIT_FOR_LESSON_MS - Date.now()),
    );
    return () => {
      clearTimeout(timer);
      setIsOver(false);
    };
  }, [handle, waits]);
  return isOver;
}

/**
 * Opens the window, with what the person already did in it, if anything. One
 * that takes the place of the wait goes on with what is lit there.
 */
export function openLesson(
  first: Pick<LessonVisit, "place" | "migratedAt">,
  session: number,
  viewOfWait: BeforeNowState | null,
): void {
  useVisits.setState((visits) => {
    const visit = visits.get(keyOf(first)) ?? {
      ...first,
      // With the tick saved as on, the host lets no lesson open.
      hideForOthers: false,
      view: NOTHING_LIT_OR_OPEN,
      save: null,
    };
    return new Map(visits).set(keyOf(first), {
      ...visit,
      view: viewOfWait ?? visit.view,
      openIn: session,
    });
  }, true);
}

export function changeLesson(
  visit: LessonVisit,
  change: Partial<Omit<LessonVisit, "place" | "migratedAt">>,
): void {
  useVisits.setState((visits) => {
    const held = visits.get(keyOf(visit));
    return held === undefined
      ? visits
      : new Map(visits).set(keyOf(visit), { ...held, ...change });
  }, true);
}

/** Forgets the visit and its save: the host has to ask for the window again. */
export function dropLesson(visit: LessonVisit): void {
  if (visit.save instanceof AbortController) visit.save.abort();
  useVisits.setState((visits) => {
    const rest = new Map(visits);
    rest.delete(keyOf(visit));
    return rest;
  }, true);
}

/** Starts a save, `null` while one is on its way. */
export function startLessonSave(visit: LessonVisit): AbortController | null {
  const held = useVisits.getState().get(keyOf(visit));
  if (held === undefined || held.save instanceof AbortController) return null;
  const press = new AbortController();
  changeLesson(visit, { save: press });
  return press;
}

/** How a save ended. A press that no longer stands changes nothing. */
export function settleLessonSave(
  visit: LessonVisit,
  press: AbortController,
  saved: boolean,
): void {
  if (useVisits.getState().get(keyOf(visit))?.save !== press) return;
  changeLesson(
    visit,
    saved ? { save: null, openIn: null } : { save: "failed" },
  );
}

/** The big window over a migration, from its first drawing to the lesson. */
export interface MigrationWait {
  /** The session of the task it was last drawn in. */
  readonly session: number;
  /** `null` once the migration failed: the next try starts from the beginning. */
  readonly progress: WaitProgress | null;
  /** The session it began in. A retry goes on with the wait in a new one. */
  readonly beganIn: number;
  /** As `beganIn`, but a retry takes the next number: only the names outlast it. */
  readonly triedIn: number;
  readonly computer: ComputerChats;
  readonly view: BeforeNowState;
}

/** The waits that are on, by place. */
const useWaits = create<ReadonlyMap<string, MigrationWait>>(() => new Map());

export function useMigrationWait(place: string | null): MigrationWait | null {
  return useWaits((waits) =>
    place === null ? null : (waits.get(place) ?? null),
  );
}

export function keepWait(
  place: string,
  wait: Omit<MigrationWait, "view" | "triedIn">,
): void {
  useWaits.setState((waits) => {
    const last = waits.get(place);
    const held = last?.beganIn === wait.beganIn ? last : null;
    const isNewTry = held !== null && held.computer.tries < wait.computer.tries;
    return new Map(waits).set(place, {
      ...wait,
      triedIn: isNewTry
        ? mintIngestFenceIdentity()
        : (held?.triedIn ?? wait.beganIn),
      view: held?.view ?? NOTHING_LIT_OR_OPEN,
    });
  }, true);
}

/** Changes what is lit in the wait at `place`. */
export function changeWait(place: string, view: BeforeNowState): void {
  useWaits.setState((waits) => {
    const held = waits.get(place);
    return held === undefined
      ? waits
      : new Map(waits).set(place, { ...held, view });
  }, true);
}

export function endWait(place: string, handle: OpenEpicStoreHandle): void {
  const wait = useWaits.getState().get(place);
  if (wait === undefined) return;
  const session = handle.store.getState().ingestFenceIdentity;
  if (wait.session === session) waitingSince.set(handle, 0);
  useWaits.setState((waits) => {
    const rest = new Map(waits);
    rest.delete(place);
    return rest;
  }, true);
}
