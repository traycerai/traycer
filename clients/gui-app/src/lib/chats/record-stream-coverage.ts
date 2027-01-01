import { createStore } from "zustand/vanilla";

interface RecordStreamCoverage {
  /** The computer whose record stream is open, or `null` while none is. */
  readonly hostId: string | null;
  /** Advances on open or when a delivered frame could not be read. */
  readonly epoch: number;
}

/** The window's one record stream: which computer tells it of changed rows. */
const coverage = createStore<RecordStreamCoverage>()(() => ({
  hostId: null,
  epoch: 0,
}));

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

export function noteRecordStreamDecodeLoss(hostId: string): void {
  const held = coverage.getState();
  if (held.hostId === hostId) coverage.setState({ epoch: held.epoch + 1 });
}

export function subscribeRecordStream(listener: () => void): () => void {
  return coverage.subscribe(listener);
}
