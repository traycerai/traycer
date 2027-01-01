import { createStore } from "zustand/vanilla";

interface RecordStreamCoverage {
  /** The computer whose record stream is open, or `null` while none is. */
  readonly hostId: string | null;
  /** Advances each time the record stream opens. */
  readonly epoch: number;
}

/** The window's one record stream: which computer tells it of changed rows. */
const coverage = createStore<RecordStreamCoverage>()(() => ({
  hostId: null,
  epoch: 0,
}));

let observation = 0;

/** Order record requests against changes the renderer has observed. */
export function nextRecordObservation(): number {
  observation += 1;
  return observation;
}

const lostPositionByHost = new Map<string, number>();

/** An unreadable frame withdraws the position used by the next regular poll. */
export function noteRecordListPositionLost(hostId: string): void {
  lostPositionByHost.set(hostId, nextRecordObservation());
}

export function recordListPositionGeneration(hostId: string | null): number {
  return hostId === null ? 0 : (lostPositionByHost.get(hostId) ?? 0);
}

export function noteRecordStream(hostId: string, isOpen: boolean): void {
  const held = coverage.getState();
  if (isOpen) {
    coverage.setState({ hostId, epoch: held.epoch + 1 });
  } else if (held.hostId === hostId) {
    coverage.setState({ hostId: null });
  }
}

/**
 * The record stream coverage for this peer, or `null` while it is closed.
 * A new epoch means some updates may have been missed.
 */
export function recordStreamEpoch(hostId: string): number | null {
  const held = coverage.getState();
  return held.hostId === hostId ? held.epoch : null;
}

export function subscribeRecordStream(listener: () => void): () => void {
  return coverage.subscribe(listener);
}
