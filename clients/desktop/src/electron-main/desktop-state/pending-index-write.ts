import { randomUUID } from "node:crypto";

/** These names are recorded by Clear even when the payload is in another folder. */
export function newPendingIndexWriteId(): string {
  return `pending-index-${randomUUID()}`;
}

export const PENDING_INDEX_WRITE_ID = /^pending-index-[0-9a-f-]{36}$/;

export interface PendingIndexWriteLedger {
  unreadIndexRevision?(): number | null;
  indexWriteWasCleared?(id: string): boolean | null;
  savePendingIndexWrite?(id: string): Promise<void>;
  removePendingIndexWrite?(id: string): Promise<void>;
  removeOnClear?(names: () => readonly string[]): () => void;
  countClearNumbers?(highest: () => Promise<number>): () => void;
}
