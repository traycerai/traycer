/**
 * The record lists a harness-served task answers, by task. The answer itself is
 * delivered by `HarnessRecordListAnswer` (`test-epic-session-record-list-answer.tsx`),
 * which `TestEpicSessionWrapper` mounts.
 */
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";

export interface HarnessRecordList {
  readonly rows: readonly CompatibleChatRecordSummary[];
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

/** The list every session of `epicId` is answered with, unheld. */
export function installHarnessRecordList(
  epicId: string,
  rows: readonly CompatibleChatRecordSummary[],
): void {
  lists.set(epicId, { rows, held: false });
  publish();
}

/**
 * Holds back the answer for `epicId` until the returned release is called, as
 * a slow host would. A session already answered keeps its rows.
 */
export function holdHarnessRecordList(epicId: string): () => void {
  const list = lists.get(epicId);
  if (list === undefined) {
    throw new Error(`no record list is installed for ${epicId}`);
  }
  lists.set(epicId, { ...list, held: true });
  publish();
  return () => {
    const current = lists.get(epicId);
    if (current === undefined) return;
    lists.set(epicId, { ...current, held: false });
    publish();
  };
}

/** Forgets every installed list: nothing is answered after teardown. */
export function clearHarnessRecordLists(): void {
  lists.clear();
  publish();
}
