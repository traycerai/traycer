/**
 * The record lists a harness-served task answers, by task. The answer itself is
 * delivered by `HarnessRecordListAnswer` (`test-epic-session-record-list-answer.tsx`),
 * which `TestEpicSessionWrapper` mounts.
 */
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

export interface HarnessRecordList {
  readonly rows: readonly CompatibleChatRecordSummary[];
  /**
   * The runtime-worker factory of the fixture whose host this list is. Only a
   * session that fixture serves is answered with it.
   */
  readonly servedBy: () => RuntimeWorkerLike;
  /** Held back: no session is answered until the hold is released. */
  readonly held: boolean;
}

const lists = new Map<string, HarnessRecordList>();
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of listeners) listener();
}

export function subscribeHarnessRecordLists(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readHarnessRecordList(
  epicId: string,
): HarnessRecordList | null {
  return lists.get(epicId) ?? null;
}

/** The list the sessions `servedBy` serves for `epicId` are answered with. */
export function installHarnessRecordList(
  epicId: string,
  rows: readonly CompatibleChatRecordSummary[],
  servedBy: () => RuntimeWorkerLike,
): void {
  lists.set(epicId, { rows, servedBy, held: false });
  publish();
}

/**
 * Holds back the answer for `epicId` until the returned release is called, as
 * a slow host would. A session already answered keeps its rows. The release
 * acts only on the list it held: once that list is cleared or replaced by a
 * later install, it does nothing.
 */
export function holdHarnessRecordList(epicId: string): () => void {
  const list = lists.get(epicId);
  if (list === undefined) {
    throw new Error(`no record list is installed for ${epicId}`);
  }
  const held: HarnessRecordList = { ...list, held: true };
  lists.set(epicId, held);
  publish();
  return () => {
    if (lists.get(epicId) !== held) return;
    lists.set(epicId, { ...held, held: false });
    publish();
  };
}

/** Forgets every installed list: nothing is answered after teardown. */
export function clearHarnessRecordLists(): void {
  lists.clear();
  publish();
}
