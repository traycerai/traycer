import { createStore } from "zustand/vanilla";

interface RecordStreamCoverage {
  /** The computer whose record stream is open, or `null` while none is. */
  readonly hostId: string | null;
  /** The open record stream states the stamp for the list without agents. */
  readonly shortList: boolean;
  /** Advances each time the record stream opens. */
  readonly epoch: number;
}

/** The window's one record stream: which computer tells it of changed rows. */
const coverage = createStore<RecordStreamCoverage>()(() => ({
  hostId: null,
  shortList: false,
  epoch: 0,
}));

let observation = 0;

/** Order record requests against changes the renderer has observed. */
export function nextRecordObservation(): number {
  observation += 1;
  return observation;
}

const lostPositionByHost = new Map<string, number>();
const lostPositionByTask = new WeakMap<object, number>();

/** Withdraw the position until a regular poll asks after the loss. */
export function noteRecordListPositionLost(peer: string | object): void {
  const observedAt = nextRecordObservation();
  if (typeof peer === "string") lostPositionByHost.set(peer, observedAt);
  else lostPositionByTask.set(peer, observedAt);
}

export function recordListPositionGeneration(
  hostId: string | null,
  task: object | null,
): number {
  return Math.max(
    hostId === null ? 0 : (lostPositionByHost.get(hostId) ?? 0),
    task === null ? 0 : (lostPositionByTask.get(task) ?? 0),
  );
}

export function noteRecordStream(
  hostId: string,
  isOpen: boolean,
  shortList: boolean,
): void {
  const held = coverage.getState();
  if (isOpen) {
    coverage.setState({ hostId, shortList, epoch: held.epoch + 1 });
  } else if (held.hostId === hostId) {
    coverage.setState({ hostId: null });
  }
}

/**
 * The record stream coverage for this peer, or `null` while it is closed.
 * A new epoch means some updates may have been missed.
 */
export function recordStreamEpoch(
  hostId: string,
  needsShortList: boolean,
): number | null {
  const held = coverage.getState();
  return held.hostId === hostId && (!needsShortList || held.shortList)
    ? held.epoch
    : null;
}

export function subscribeRecordStream(listener: () => void): () => void {
  return coverage.subscribe(listener);
}
