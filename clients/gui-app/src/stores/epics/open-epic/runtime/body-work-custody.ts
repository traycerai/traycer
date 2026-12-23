/** Exact owners of work that can require a guarded body installation. */
export interface BodyWorkHolders {
  readonly rendererTail: boolean;
  readonly rendererReplay: boolean;
  readonly rendererTransfer: boolean;
  readonly archivedSource: boolean;
  readonly outgoingCarry: boolean;
  readonly incomingCarry: boolean;
  /** Transient worker verdict at the same cut as the materialized bytes. */
  readonly workerReadCut: boolean;
}

export type WorkerBodyWorkHolders = Readonly<{
  dirtyWatermark: boolean;
  sentBatch: boolean;
  reconnectOffer: boolean;
  queuedBytes: boolean;
  reconcileBytes: boolean;
  replayMembership: boolean;
}>;

export function bodyOwesWork(
  holders: BodyWorkHolders | WorkerBodyWorkHolders,
): boolean {
  return Object.values(holders).some(Boolean);
}
