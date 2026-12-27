import { whenIdle } from "@/lib/when-idle";
import {
  transcriptHydrationGaps,
  type TranscriptWindow,
} from "./transcript-window";

/** Posts in a mixed turn can answer an arrival across any number of cuts.
 * Share the search across mounted headers and tabs on this transcript. */
export function activityReplyReads(read: () => void) {
  const readers = new Set<{ after: number }>();
  const asked = new Map<string, string>();
  let index: TranscriptWindow["skeleton"] | null = null;
  let mixed: number[] = [];
  let cancel: (() => void) | null = null;

  function schedule(): void {
    if (!readers.size || cancel) return;
    cancel = whenIdle(() => {
      cancel = null;
      read();
    });
  }

  function watch(after: number): () => void {
    const reader = { after };
    readers.add(reader);
    schedule();
    return () => {
      readers.delete(reader);
      if (readers.size) return;
      cancel?.();
      cancel = null;
      index = null;
      mixed = [];
    };
  }

  function next(window: TranscriptWindow): number[] {
    if (index !== window.skeleton) {
      index = window.skeleton;
      mixed = [];
      for (const [at, entry] of index.entries()) {
        if (entry?.outside?.kind === "mixed") mixed.push(at);
      }
    }
    let first = Infinity;
    for (const reader of readers) first = Math.min(first, reader.after);
    const batch: number[] = [];
    for (const at of mixed) {
      const entry = index[at];
      if (at <= first || !entry || asked.get(entry.rowId) === entry.bodyDigest)
        continue;
      const range = { fromOrdinal: at, toOrdinal: at + 1 };
      if (!transcriptHydrationGaps(window, range).length) continue;
      asked.set(entry.rowId, entry.bodyDigest);
      batch.push(at);
      if (batch.length === 2) break;
    }
    return batch;
  }

  return { watch, schedule, next };
}
