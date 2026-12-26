import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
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
 */
export interface PagedLinkClick {
  /** Aborted as the click ends. */
  readonly signal: AbortSignal;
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
  readonly reportFailure: () => void;
}): PagedLinkClick {
  const { handle, session, reportFailure } = args;
  const ended = new AbortController();
  const stands = captureLinkStanding(handle, session);
  const conditions = [stands ?? (() => false)];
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
  const click: PagedLinkClick = {
    signal: ended.signal,
    requires: (condition) => {
      conditions.push(condition);
      check();
    },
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
