import { createStore } from "zustand/vanilla";

interface RecordStreamCoverage {
  /** The computer whose record stream is open, or `null` while none is. */
  readonly hostId: string | null;
  /** How many times one has opened. */
  readonly opens: number;
}

/** The window's one record stream: which computer tells it of changed rows. */
const coverage = createStore<RecordStreamCoverage>()(() => ({
  hostId: null,
  opens: 0,
}));

export function noteRecordStream(hostId: string, isOpen: boolean): void {
  const held = coverage.getState();
  if (isOpen) {
    coverage.setState({ hostId, opens: held.opens + 1 });
  } else if (held.hostId === hostId) {
    coverage.setState({ hostId: null });
  }
}

/**
 * Which opening of the record stream tells the window of changes on `hostId`,
 * or `null` while none does. Another one than before has missed the changes
 * between the two.
 */
export function recordStreamOpens(hostId: string): number | null {
  const held = coverage.getState();
  return held.hostId === hostId ? held.opens : null;
}

export function subscribeRecordStream(listener: () => void): () => void {
  return coverage.subscribe(listener);
}
