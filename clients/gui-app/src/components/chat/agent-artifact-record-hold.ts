import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * The most one click or focus request waits for its task's index lane to say
 * whether an artifact holds the agent's chat id. Counted from its first hold
 * and never restarted: a match `pending` once it has run out is not checked.
 */
export const AGENT_ARTIFACT_RECORD_WAIT_MS = 5_000;

/**
 * How a hold ended before its click or request released it: the budget ran
 * out with the record pending (`expired`), or `handle` stopped serving the
 * task (`lost`).
 */
export type AgentArtifactRecordEnd = "expired" | "lost";

/**
 * One click's or focus request's hold on the record of an agent's chat id in
 * its own task, kept until it has placed the agent's tile or refused it.
 */
export interface AgentArtifactRecordHold {
  /**
   * Resolves once the record is first answered, the hold ends, or the wait
   * is aborted or released.
   */
  readonly settled: Promise<void>;
  /** How the hold ended, `null` while it stands. */
  readonly ended: () => AgentArtifactRecordEnd | null;
  /** Stops watching and releases the row pin. Later calls do nothing. */
  readonly release: () => void;
}

/**
 * Whether `handle` still serves its task for an agent open: its access holds
 * and no other handle has replaced it in the registry. A handle the registry
 * does not name has not been replaced.
 */
export function agentOpenTaskServed(handle: OpenEpicStoreHandle): boolean {
  const current = getOpenEpicRegistry().peek(handle.epicId);
  return (
    !handle.store.getState().accessLost &&
    (current === null || current === handle)
  );
}

/** What one click's or focus request's hold waits against. */
export interface AgentArtifactRecordWait {
  /** Stops watching, with no end, once the click or request is cancelled. */
  readonly signal: AbortSignal;
  /** When the click's or request's one budget runs out, in `Date.now()` time. */
  readonly deadline: number;
  /** Called once if the hold ends before its release. */
  readonly onEnd: (end: AgentArtifactRecordEnd) => void;
}

/**
 * Pins `chatId` on `handle`'s index lane until the release, against the
 * click's or request's one budget. The deadline holds through the placement
 * or refusal and is read from the clock at every check, not only when its
 * timer runs: a record pending at a check past it, or pending at the check
 * before and first answered past it, ends the hold `expired`. That comes
 * ahead of `handle` no longer serving the task, which ends it `lost`. Either
 * end releases the pin and calls `onEnd` once, possibly before this returns.
 * A handle that reads its projection answers at once.
 */
export function holdAgentArtifactRecord(
  handle: OpenEpicStoreHandle,
  chatId: string,
  wait: AgentArtifactRecordWait,
): AgentArtifactRecordHold {
  const { signal, deadline, onEnd } = wait;
  const releasePin = handle.holdArtifactRecord(chatId);
  let resolveSettled: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const stops: (() => void)[] = [];
  let timer: number | null = null;
  let watching = true;
  let timerRan = false;
  // Whether the record read `pending` at the last check: an answer first seen
  // past the deadline may have come after it.
  let wasPending = false;
  let ended: AgentArtifactRecordEnd | null = null;
  let released = false;
  const stopWatching = (): void => {
    if (!watching) return;
    watching = false;
    if (timer !== null) window.clearTimeout(timer);
    signal.removeEventListener("abort", stopWatching);
    for (const stop of stops.splice(0)) stop();
    resolveSettled();
  };
  const release = (): void => {
    if (released) return;
    released = true;
    stopWatching();
    releasePin();
  };
  const end = (outcome: AgentArtifactRecordEnd): void => {
    ended = outcome;
    release();
    onEnd(outcome);
  };
  const check = (): void => {
    if (!watching) return;
    const pending =
      handle.pinnedArtifactRecordIn(handle.store.getState(), chatId)?.state ===
      "pending";
    if ((timerRan || Date.now() >= deadline) && (pending || wasPending)) {
      end("expired");
      return;
    }
    wasPending = pending;
    if (!agentOpenTaskServed(handle)) end("lost");
    else if (!pending) resolveSettled();
  };
  timer = window.setTimeout(
    () => {
      timerRan = true;
      check();
    },
    Math.max(0, deadline - Date.now()),
  );
  if (signal.aborted) stopWatching();
  else {
    signal.addEventListener("abort", stopWatching);
    stops.push(
      handle.subscribeArtifactRecords(check),
      handle.store.subscribe(check),
      getOpenEpicRegistry().subscribe(check),
    );
    check();
  }
  return { settled, ended: () => ended, release };
}
