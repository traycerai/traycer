import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * The most one click or focus request waits for its task's index lane to say
 * whether an artifact holds the agent's chat id. Counted from its first hold
 * and never restarted: a match still `pending` then is not checked.
 */
export const AGENT_ARTIFACT_RECORD_WAIT_MS = 5_000;

/**
 * One click's or focus request's hold on the record of an agent's chat id in
 * its own task, kept until it has placed the agent's tile or refused it.
 */
export interface AgentArtifactRecordHold {
  /**
   * Resolves once the record is answered, the budget runs out, the wait is
   * aborted or released, or `handle` stops serving the task: replaced,
   * closed, or its access lost. A record of a handle that no longer serves
   * the task is never answered again.
   */
  readonly settled: Promise<void>;
  /** Whether the budget ran out before the record was answered. */
  readonly expired: () => boolean;
  /** Ends the wait and releases the row pin. Later calls do nothing. */
  readonly release: () => void;
}

/**
 * Pins `chatId` on `handle`'s index lane and waits for its answer, at most
 * `waitMs`: what is left of the click's or request's one budget. A handle
 * that reads its projection answers at once.
 */
export function holdAgentArtifactRecord(
  handle: OpenEpicStoreHandle,
  chatId: string,
  signal: AbortSignal,
  waitMs: number,
): AgentArtifactRecordHold {
  const releasePin = handle.holdArtifactRecord(chatId);
  const registry = getOpenEpicRegistry();
  let resolveSettled: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const stops: (() => void)[] = [];
  let timer: number | null = null;
  let done = false;
  let timedOut = false;
  let released = false;
  const finish = (): void => {
    if (done) return;
    done = true;
    if (timer !== null) window.clearTimeout(timer);
    signal.removeEventListener("abort", finish);
    for (const stop of stops.splice(0)) stop();
    resolveSettled();
  };
  const check = (): void => {
    const state = handle.store.getState();
    if (
      registry.peek(handle.epicId) !== handle ||
      state.accessLost ||
      handle.pinnedArtifactRecordIn(state, chatId)?.state !== "pending"
    )
      finish();
  };
  timer = window.setTimeout(() => {
    timedOut = true;
    finish();
  }, waitMs);
  if (signal.aborted) finish();
  else {
    signal.addEventListener("abort", finish);
    stops.push(
      handle.subscribeArtifactRecords(check),
      handle.store.subscribe(check),
      registry.subscribe(check),
    );
    check();
  }
  return {
    settled,
    expired: () => timedOut,
    release: () => {
      if (released) return;
      released = true;
      finish();
      releasePin();
    },
  };
}
