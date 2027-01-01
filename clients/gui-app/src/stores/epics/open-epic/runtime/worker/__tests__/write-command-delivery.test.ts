/**
 * A write command enqueued on the worker actually REACHES main.
 *
 * ## Why this suite exists
 *
 * The relocation put the write-command queue in the worker and left the
 * requester on main, so a command now travels: store -> worker queue -> the
 * queue's send gate -> `main/write-command` -> the dispatcher. The gate reads
 * `writeCommandSender.currentHostId()` and refuses with
 * `EpicWriteCommandTransportUnavailableError` when it is null, BEFORE calling
 * `send`.
 *
 * Writes cannot pass this gate while the sender reports a null host.
 *
 * ## Why a green tree missed it
 *
 * Command IDs, records and optimistic overlays are local. Check delivery
 * on main to prove the command passed the gate.
 */
import { describe, expect, it } from "vitest";
import type { EpicWriteCommandIntent } from "../../epic-write-command";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-write-delivery";

/** The host id main answers, distinct from the harness's bootstrap value. */
const ANSWERING_HOST = "host-that-answered";

const ARTIFACT_ID = "spec-1";

interface DeliveryRig {
  readonly handle: OpenedStoreForTest;
  /** What main's `main/write-command` handler actually received. */
  readonly received: { commandId: string; intent: EpicWriteCommandIntent }[];
}

function openRig(): DeliveryRig {
  const received: { commandId: string; intent: EpicWriteCommandIntent }[] = [];
  const driver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic test",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: driver.factories,
    // MAIN's half of the leg under test. Recording rather than dispatching:
    // this suite is about whether the command arrives, not about what the
    // dispatcher maps it to - that mapping has its own coverage.
    writeCommand: (commandId, intent) => {
      received.push({ commandId, intent });
      return Promise.resolve({ hostId: ANSWERING_HOST });
    },
  });
  driver.serve(
    laneTask({
      title: "Epic test",
      artifactRecords: [
        laneArtifactRecord({
          id: ARTIFACT_ID,
          kind: "spec",
          title: "New spec",
          parentId: null,
          revision: 1,
        }),
      ],
    }),
  );
  return { handle, received };
}

async function settle(handle: OpenedStoreForTest): Promise<void> {
  // Three drains rather than one: the command crosses the pipe to the queue,
  // the queue's send crosses BACK for `main/write-command`, and the answer
  // crosses again to resolve the record. Named as three hops rather than
  // looped, so a change in the hop count is visible here.
  await handle.flush();
  await handle.flush();
  await handle.flush();
}

describe("a write command enqueued on the worker reaches main", () => {
  it("passes the send gate, arrives at main/write-command, and leaves queued", async () => {
    const rig = openRig();
    const artifactId = ARTIFACT_ID;

    const commandId = await rig.handle.store.getState().enqueueWriteCommand({
      kind: "rename-artifact",
      artifactId,
      title: "Delivered title",
    });
    expect(commandId).not.toBeNull();
    await settle(rig.handle);

    // 1. Check delivery on main.
    expect(rig.received).toHaveLength(1);
    expect(rig.received[0].commandId).toBe(commandId);
    expect(rig.received[0].intent).toEqual({
      kind: "rename-artifact",
      artifactId,
      title: "Delivered title",
    });

    // 2. The command LEAVES `queued`. Asserted separately from delivery
    // because they failed together and can be fixed apart: a send that runs
    // but whose answer never resolves the record leaves the queue holding a
    // command main has already acted on, which is the worse of the two.
    const record = rig.handle.store
      .getState()
      .writeCommands.find((candidate) => candidate.commandId === commandId);
    if (record === undefined) throw new Error("the command record vanished");
    expect(record.delivery).not.toBe("queued");
    expect(record.state).toBe("committed");

    rig.handle.dispose();
  });

  it("attributes the committed command to the host main answered with", async () => {
    const rig = openRig();
    const artifactId = ARTIFACT_ID;

    const commandId = await rig.handle.store.getState().enqueueWriteCommand({
      kind: "rename-artifact",
      artifactId,
      title: "Attributed title",
    });
    await settle(rig.handle);

    // The gate does two things with the host id and only one of them is the
    // refusal: it also records `attemptedHostByCommandId`, which is what a
    // retry reads to know where the previous attempt went. `ANSWERING_HOST` is
    // deliberately NOT the harness's bootstrap `"test-host"`, so an
    // implementation that echoed the gate's own value instead of the answer
    // main returned would read as equal here and does not.
    const record = rig.handle.store
      .getState()
      .writeCommands.find((candidate) => candidate.commandId === commandId);
    if (record === undefined) throw new Error("the command record vanished");
    expect(record.state).toBe("committed");
    // Only a committed resolution carries hostId.
    const resolution = record.resolution;
    if (resolution === null || resolution.kind !== "committed") {
      throw new Error(
        `expected a committed resolution, got ${resolution?.kind ?? "null"}`,
      );
    }
    expect(resolution.hostId).toBe(ANSWERING_HOST);

    // RuntimeWorkerBootstrap requires hostId, ruling out an absent ID in typed
    // callers.
    rig.handle.dispose();
  });
});
