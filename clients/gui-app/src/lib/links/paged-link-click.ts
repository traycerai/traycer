import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * Whether the session has ended, or its task is gone or no longer this
 * person's. Its last artifact list may still be drawn, and opens nothing.
 */
export function linkSessionEnded(
  state: Pick<
    OpenEpicState,
    "writeSessionEnded" | "accessLost" | "epicDeleted"
  >,
): boolean {
  return (
    state.writeSessionEnded || state.accessLost || state.epicDeleted !== null
  );
}

/**
 * Whether the task a link is drawn in is over here: closed, ended, deleted or
 * no longer this person's. A hold of its index or a wait for its computer is
 * none of these, and another session in its place carries the task on.
 */
export function linkSourceTaskOver(handle: OpenEpicStoreHandle): boolean {
  const mounted = getOpenEpicRegistry().peek(handle.epicId);
  return mounted === null || linkSessionEnded(mounted.store.getState());
}

/**
 * Whether the open task has yet to show which artifacts it has: its list is
 * not drawn and none of its indexes has been confirmed, whether or not it has
 * said which of the two it is read through. A hold is not this: it keeps the
 * index that stood.
 */
export function linkTaskStarting(handle: OpenEpicStoreHandle): boolean {
  const state = handle.store.getState();
  return (
    !linkSessionEnded(state) &&
    !projectionDisplaysArtifactRecords(state) &&
    getEpicSessionController().readArtifactIndexDisplaySession(
      handle.epicId,
    ) === null
  );
}

/** Whether the task's artifacts are read through its index, held or not. */
export function isPagedLinkTask(handle: OpenEpicStoreHandle): boolean {
  const state = handle.store.getState();
  const mode = state.artifactRecordMode ?? state.artifactRecordDisplayMode;
  return mode?.pair === "state2Index1";
}

/**
 * Reads whether `session`, drawn for `handle`'s task, still stands as it does
 * now: the task's own open session, under the same confirmation of its index.
 * That number moves only after the index has stopped being confirmed, so a
 * confirmation that is only repeated keeps the standing. `null` where the
 * session does not stand now.
 */
function captureLinkStanding(
  handle: OpenEpicStoreHandle,
  session: ArtifactIndexSession | null,
): (() => boolean) | null {
  if (session === null) return null;
  const { epicId } = handle;
  const confirmation = epicIndexConfirmationOf(session);
  const stands = (): boolean =>
    confirmation !== null &&
    getOpenEpicRegistry().peek(epicId) === handle &&
    !linkSessionEnded(handle.store.getState()) &&
    getEpicSessionController().readArtifactIndexSession(epicId) === session &&
    epicIndexConfirmationOf(session) === confirmation;
  return stands() ? stands : null;
}

/**
 * Whether the path itself names another task's artifact. What `epicId`'s own
 * index says has no bearing on it, so a hold of that index does not stop it.
 */
export function linkNamesOtherTask(epicId: string, path: string): boolean {
  const named = artifactEpicIdFromLinkPath(path);
  return named !== null && named !== epicId;
}

/** Whether a click on a paged task's link has nothing to stand on now. */
export function pagedLinkTaskHeld(
  handle: OpenEpicStoreHandle,
  session: ArtifactIndexSession | null,
): boolean {
  return (
    isPagedLinkTask(handle) && captureLinkStanding(handle, session) === null
  );
}

/**
 * One click on a link of a paged task, from the press to its one ending: it
 * opens, reports, or is dropped, and does nothing more.
 *
 * It lives only while the standing it was made on lasts unbroken. One made on
 * none, or whose standing breaks before it opens, is reported right then, and
 * no answer that comes later opens it, though the task stands again. Only a
 * click the person has left behind, for a newer one or by leaving its pane,
 * ends in silence: whoever holds the click drops it then.
 *
 * A click on a link that names another task's artifact is not held to this
 * standing until its route asks for it.
 */
export interface PagedLinkClick {
  /** Aborted as the click ends. */
  readonly signal: AbortSignal;
  /** Holds the click to the standing it was made on, unbroken since the press. */
  readonly requiresStanding: () => void;
  /** Also holds the click to `condition`: it is reported once that is false. */
  readonly requires: (condition: () => boolean) => void;
  /**
   * Ends the click with `outcome`, which opens the link or says why it does
   * not. Every way out of a lookup comes here, a hit, a miss or an error, so
   * none can act for a click that no longer stands.
   */
  readonly settle: (outcome: () => void) => void;
  /** Ends a click the person has left behind, saying nothing. */
  readonly drop: () => void;
}

export function beginPagedLinkClick(args: {
  readonly handle: OpenEpicStoreHandle;
  /** The index session the link was drawn on, `null` while it is held. */
  readonly session: ArtifactIndexSession | null;
  readonly namesOtherTask: boolean;
  readonly reportFailure: () => void;
}): PagedLinkClick {
  const { handle, session, namesOtherTask, reportFailure } = args;
  const ended = new AbortController();
  const stands = captureLinkStanding(handle, session) ?? (() => false);
  const conditions: (() => boolean)[] = namesOtherTask ? [] : [stands];
  const holds = (): boolean => conditions.every((condition) => condition());
  const drop = (): void => ended.abort();
  const settle = (outcome: () => void): void => {
    if (ended.signal.aborted) return;
    const ending = holds() ? outcome : reportFailure;
    drop();
    ending();
  };
  const check = (): void => {
    if (!holds()) settle(reportFailure);
  };
  const requires = (condition: () => boolean): void => {
    conditions.push(condition);
    check();
  };
  const click: PagedLinkClick = {
    signal: ended.signal,
    requiresStanding: () => requires(stands),
    requires,
    settle,
    drop,
  };
  check();
  if (session === null || ended.signal.aborted) return click;
  const stops = [
    session.store.subscribe(check),
    getEpicSessionController().subscribe(check),
    subscribeToRegisteredEpics(getOpenEpicRegistry(), [handle.epicId], check),
  ];
  ended.signal.addEventListener(
    "abort",
    () => {
      for (const stop of stops) stop();
    },
    { once: true },
  );
  return click;
}
