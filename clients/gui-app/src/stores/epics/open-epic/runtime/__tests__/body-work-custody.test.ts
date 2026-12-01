import { describe, expect, it } from "vitest";
import {
  bodyOwesWork,
  type BodyWorkHolders,
  type WorkerBodyWorkHolders,
} from "../body-work-custody";

const clearRoom = {
  rendererTail: false,
  rendererReplay: false,
  rendererTransfer: false,
  archivedSource: false,
  outgoingCarry: false,
  incomingCarry: false,
  workerReadCut: false,
} satisfies BodyWorkHolders;

const clearWorker = {
  dirtyWatermark: false,
  sentBatch: false,
  reconnectOffer: false,
  queuedBytes: false,
  reconcileBytes: false,
  replayMembership: false,
} satisfies WorkerBodyWorkHolders;

describe("body work custody", () => {
  it.each(Object.keys(clearRoom))("guards when only %s owes", (holder) => {
    expect(bodyOwesWork({ ...clearRoom, [holder]: true })).toBe(true);
  });

  it.each(Object.keys(clearWorker))(
    "guards when only the worker's %s owes",
    (holder) => {
      const workerReadCut = bodyOwesWork({ ...clearWorker, [holder]: true });
      expect(bodyOwesWork({ ...clearRoom, workerReadCut })).toBe(true);
    },
  );

  it("allows an in-place install when every holder is clear", () => {
    expect(
      bodyOwesWork({ ...clearRoom, workerReadCut: bodyOwesWork(clearWorker) }),
    ).toBe(false);
  });
});
