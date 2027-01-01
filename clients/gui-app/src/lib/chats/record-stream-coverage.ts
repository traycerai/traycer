import { createStore } from "zustand/vanilla";

interface RecordStreamCoverage {
  /** The computer whose record stream is open, or `null` while none is. */
  readonly hostId: string | null;
  /** Advances on open or when a delivered frame could not be read. */
  readonly epoch: number;
  readonly reason: "open" | "repair";
}

/** The window's one record stream: which computer tells it of changed rows. */
const coverage = createStore<RecordStreamCoverage>()(() => ({
  hostId: null,
  epoch: 0,
  reason: "open",
}));

let observation = 0;

/** Order record requests against changes the renderer has observed. */
export function nextRecordObservation(): number {
  observation += 1;
  return observation;
}

const lossListeners = new Set<(hostId: string) => void>();
const latestLossByHost = new Map<string, number>();

export function lastRecordStreamLoss(hostId: string | null): number {
  return hostId === null ? 0 : (latestLossByHost.get(hostId) ?? 0);
}

/** Fence negative evidence immediately, even when the network repair must wait. */
export function noteRecordStreamLoss(hostId: string): void {
  if (coverage.getState().hostId !== hostId) return;
  latestLossByHost.set(hostId, nextRecordObservation());
  for (const listener of lossListeners) listener(hostId);
}

export function subscribeRecordStreamLoss(
  listener: (hostId: string) => void,
): () => void {
  lossListeners.add(listener);
  return () => {
    lossListeners.delete(listener);
  };
}

export function noteRecordStream(hostId: string, isOpen: boolean): void {
  const held = coverage.getState();
  if (isOpen) {
    coverage.setState({ hostId, epoch: held.epoch + 1, reason: "open" });
  } else if (held.hostId === hostId) {
    latestLossByHost.set(hostId, nextRecordObservation());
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
  noteRecordStreamLoss(hostId);
  startRecordStreamRepair(hostId);
}

export function startRecordStreamRepair(hostId: string): void {
  const held = coverage.getState();
  if (held.hostId === hostId)
    coverage.setState({ epoch: held.epoch + 1, reason: "repair" });
}

export function recordStreamReadyReason(): "open" | "repair" {
  return coverage.getState().reason;
}

export function subscribeRecordStream(listener: () => void): () => void {
  return coverage.subscribe(listener);
}
