/**
 * On a task a computer serves, a status snapshot of a deleted task carries no
 * role and says deleted in one frame. The window closes the task on the first
 * of `accessLost` and `epicDeleted` it reads, and words the close by it, so
 * the store must never be seen with the access lost while the deletion is not
 * yet known.
 */
import { afterEach, describe, expect, it } from "vitest";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  EDITOR_OF_LIVE_TASK,
  openLaneRig,
  type LaneRig,
  type LaneStatusFacts,
} from "../test-support/lane-arm-rig";
import type { OpenEpicState } from "../store";

const DANA = {
  deletedByDisplayName: "Dana",
  deletedByTraycerUserId: "user-dana",
};
const DELETED_BY_DANA: LaneStatusFacts = {
  permissionRole: null,
  deletion: { state: "deleted", attribution: DANA },
};

interface Observed {
  readonly accessLost: boolean;
  readonly epicDeleted: OpenEpicState["epicDeleted"];
}

/** Every state the store is seen in from here on, in order. */
function recordStates(rig: LaneRig): Observed[] {
  const seen: Observed[] = [];
  rig.handle.store.subscribe((state) => {
    seen.push({
      accessLost: state.accessLost,
      epicDeleted: state.epicDeleted,
    });
  });
  return seen;
}

function neverLostBeforeDeleted(seen: readonly Observed[]): Observed[] {
  return seen.filter((state) => state.accessLost && state.epicDeleted === null);
}

async function settle(rig: LaneRig): Promise<void> {
  await rig.handle.flush();
  await rig.handle.flush();
  await rig.handle.flush();
}

describe("a computer-served window's store reads a deleted snapshot as deleted", () => {
  let rig: LaneRig | null = null;

  afterEach(() => {
    rig?.handle.dispose();
    rig = null;
  });

  function openRig(): LaneRig {
    rig = openLaneRig({ unaries: absentLaneUnaries() });
    return rig;
  }

  it("never has the access lost without the deletion on a first open that finds the task deleted by Dana", async () => {
    const opened = openRig();
    const seen = recordStates(opened);
    opened.openLaneSockets();

    opened.deliverStatusSnapshot("epoch-1", DELETED_BY_DANA);
    await settle(opened);

    expect(neverLostBeforeDeleted(seen)).toEqual([]);
    expect(seen.at(-1)).toEqual({ accessLost: true, epicDeleted: DANA });
  });

  it("never has the access lost without the deletion when a live session is sent the deleted snapshot under the same epoch", async () => {
    const opened = openRig();
    opened.openLaneSockets();
    opened.deliverStatusSnapshot("epoch-1", EDITOR_OF_LIVE_TASK);
    opened.deliverStateSnapshot("epoch-1", "cold", 1);
    await settle(opened);
    const seen = recordStates(opened);

    opened.deliverStatusSnapshot("epoch-1", DELETED_BY_DANA);
    await settle(opened);

    expect(neverLostBeforeDeleted(seen)).toEqual([]);
    expect(seen.at(-1)).toEqual({ accessLost: true, epicDeleted: DANA });
  });

  it("never has the access lost without the deletion when the deleted snapshot comes under a fresh authority epoch", async () => {
    const opened = openRig();
    opened.openLaneSockets();
    opened.deliverStatusSnapshot("epoch-1", EDITOR_OF_LIVE_TASK);
    opened.deliverStateSnapshot("epoch-1", "cold", 1);
    await settle(opened);
    const seen = recordStates(opened);

    opened.deliverStatusSnapshot("epoch-2", DELETED_BY_DANA);
    await settle(opened);

    expect(neverLostBeforeDeleted(seen)).toEqual([]);
    expect(seen.at(-1)).toEqual({ accessLost: true, epicDeleted: DANA });
  });

  it("has the access lost and no deletion when the role is gone and the task is not deleted", async () => {
    const opened = openRig();
    const seen = recordStates(opened);
    opened.openLaneSockets();

    opened.deliverStatusSnapshot("epoch-1", {
      permissionRole: null,
      deletion: { state: "none" },
    });
    await settle(opened);

    expect(seen.at(-1)).toEqual({ accessLost: true, epicDeleted: null });
  });

  it("keeps the role and the sync state of an ordinary snapshot", async () => {
    const opened = openRig();
    opened.openLaneSockets();

    opened.deliverStatusSnapshot("epoch-1", EDITOR_OF_LIVE_TASK);
    opened.deliverStateSnapshot("epoch-1", "cold", 1);
    await settle(opened);

    const state = opened.handle.store.getState();
    expect(state).toMatchObject({
      accessLost: false,
      epicDeleted: null,
      snapshotLoaded: true,
      hostTransportStatus: "open",
      cloudSyncStatus: "connected",
      permissionRole: "editor",
    });
  });
});
