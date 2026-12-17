/**
 * The store's lane writes: what its `enqueueWriteCommand` attaches to a
 * rename, status change or move on a task whose rows come from the index
 * lane, what it draws meanwhile, and the evidence it sends the worker.
 */
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import type { RuntimeCommand } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RuntimeWorkerPort } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import {
  ROOT_LEVEL,
  entryOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { createOpenEpicStore } from "@/stores/epics/open-epic/store";
import type {
  EpicRuntimeBinding,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";
import { openLaneRecords, type LaneRecords } from "./lane-write-rig";

const ARTIFACT = "doc-1";

interface Rig {
  readonly handle: OpenEpicStoreHandle;
  readonly records: LaneRecords;
  readonly commands: RuntimeCommand[];
  readonly call: Mock<RuntimeWorkerPort["call"]>;
}

const rigs: Rig[] = [];

function openRig(): Rig {
  const records = openLaneRecords([entryOf(ARTIFACT, { title: "base" })]);
  const commands: RuntimeCommand[] = [];
  const call = vi.fn<RuntimeWorkerPort["call"]>();
  call.mockResolvedValue({ outcome: "enqueued", commandId: "c1" });
  const binding: EpicRuntimeBinding = {
    port: { call },
    command: (command) => {
      commands.push(command);
    },
    awarenessOut: () => undefined,
    currentUser: () => undefined,
    detach: () => undefined,
    dispose: () => undefined,
  };
  const handle = createOpenEpicStore({
    epicId: "epic-lane-writes",
    userId: null,
    hostId: "test-host",
    onWakeTransport: () => undefined,
    runtime: binding,
    accounting: createProcessBackedAccountingPort({
      hostId: "test-host",
      epicId: "epic-lane-writes",
      environment: createRendererRuntimeEnvironment(),
    }),
    artifactRecords: records.port,
  });
  const rig: Rig = { handle, records, commands, call };
  rigs.push(rig);
  return rig;
}

afterEach(() => {
  for (const rig of rigs.splice(0)) {
    rig.handle.dispose();
    rig.records.dispose();
  }
});

function enterMode(rig: Rig, authorityEpoch: string, cycle: number): void {
  rig.handle.projection.apply(
    {
      artifactRecordMode: {
        pair: "state2Index1",
        authorityEpoch,
        replicaGeneration: 0,
        cycle,
      },
    },
    1,
  );
}

function record(
  commandId: string,
  intent: EpicWriteCommandIntent,
  state: CommandRecord<EpicWriteCommandIntent>["state"],
  delivery: CommandRecord<EpicWriteCommandIntent>["delivery"],
): CommandRecord<EpicWriteCommandIntent> {
  return {
    commandId,
    intent,
    state,
    delivery,
    issuedAtMs: 0,
    attempts: 1,
    expectedEntityVersion: null,
    resolution: null,
  };
}

const RENAME: EpicWriteCommandIntent = {
  kind: "rename-artifact",
  artifactId: ARTIFACT,
  title: "new",
};

function sentIntent(rig: Rig): unknown {
  const request = rig.call.mock.calls.at(0)?.[1];
  return request === undefined ? null : Reflect.get(request, "intent");
}

describe("enqueueWriteCommand on a state@2 index session", () => {
  it("attaches the lane admission, with the baseline from the artifact's pinned row", async () => {
    const rig = openRig();
    enterMode(rig, rig.records.authority(), 1);
    rig.records.pin(ARTIFACT);

    await rig.handle.store.getState().enqueueWriteCommand(RENAME);

    expect(sentIntent(rig)).toEqual({
      ...RENAME,
      lane: {
        pair: "state2Index1",
        authorityEpoch: rig.records.authority(),
        baseline: { identity: { kind: "spec", createdAt: 1 }, value: "base" },
        identity: { kind: "spec", createdAt: 1 },
        destinationChain: null,
      },
    });
  });

  it("takes the baseline from a listed row when the pin has no answer", async () => {
    const rig = openRig();
    enterMode(rig, rig.records.authority(), 1);
    rig.records.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    rig.records.settle();

    await rig.handle.store.getState().enqueueWriteCommand(RENAME);

    expect(sentIntent(rig)).toMatchObject({
      lane: {
        baseline: { identity: { kind: "spec", createdAt: 1 }, value: "base" },
      },
    });
  });

  it.each([
    ["a state@1 session", "state1", null],
    ["a port whose epoch differs from the mode's", "state2Index1", "elsewhere"],
  ])("attaches no lane on %s", async (_label, pair, epoch) => {
    const rig = openRig();
    rig.handle.projection.apply(
      {
        artifactRecordMode: {
          pair: pair === "state1" ? "state1" : "state2Index1",
          authorityEpoch: epoch ?? rig.records.authority(),
          replicaGeneration: 0,
          cycle: 1,
        },
      },
      1,
    );

    await rig.handle.store.getState().enqueueWriteCommand(RENAME);

    expect(sentIntent(rig)).toEqual(RENAME);
    expect(rig.handle.store.getState().indexWrites.overlay.size).toBe(0);
  });

  it("draws nothing and releases the pin when the queue refuses the write", async () => {
    const rig = openRig();
    enterMode(rig, rig.records.authority(), 1);
    rig.call.mockResolvedValue({ outcome: "refused" });

    await expect(
      rig.handle.store.getState().enqueueWriteCommand(RENAME),
    ).resolves.toBeNull();
    rig.records.settle();

    expect(rig.handle.store.getState().indexWrites.overlay.size).toBe(0);
    expect(
      indexPinOf(rig.records.session.store.getState(), ARTIFACT),
    ).toBeNull();
  });

  it("draws nothing and releases the pin when the runtime throws", async () => {
    const rig = openRig();
    enterMode(rig, rig.records.authority(), 1);
    rig.call.mockRejectedValue(new Error("worker gone"));

    await expect(
      rig.handle.store.getState().enqueueWriteCommand(RENAME),
    ).rejects.toThrow();
    rig.records.settle();

    expect(rig.handle.store.getState().indexWrites.overlay.size).toBe(0);
    expect(
      indexPinOf(rig.records.session.store.getState(), ARTIFACT),
    ).toBeNull();
  });
});

describe("indexWrites from the store", () => {
  async function drawn(rig: Rig): Promise<void> {
    enterMode(rig, rig.records.authority(), 1);
    rig.records.pin(ARTIFACT);
    await rig.handle.store.getState().enqueueWriteCommand(RENAME);
    rig.records.settle();
  }

  it("draws a rename at once, and keeps it drawn on an unknown outcome", async () => {
    const rig = openRig();
    await drawn(rig);
    expect(
      rig.handle.store.getState().indexWrites.overlay.get("c1"),
    ).toMatchObject({
      kind: "rename",
      title: "new",
    });

    rig.handle.projection.apply(
      {
        writeCommands: [record("c1", RENAME, "pending", "unknown-outcome")],
      },
      1,
    );

    expect(
      rig.handle.store.getState().indexWrites.overlay.get("c1"),
    ).toMatchObject({
      landed: true,
    });
  });

  it.each<readonly [string, CommandRecord<EpicWriteCommandIntent>["state"]]>([
    ["rejected", "rejected"],
    ["abandoned", "abandoned"],
    ["superseded", "superseded"],
  ])("drops a %s write", async (_label, state) => {
    const rig = openRig();
    await drawn(rig);

    rig.handle.projection.apply(
      {
        writeCommands: [record("c1", RENAME, state, "settled")],
      },
      1,
    );

    expect(rig.handle.store.getState().indexWrites.overlay.size).toBe(0);
  });

  it("keeps a committed write drawn until the pin moves off its value", async () => {
    const rig = openRig();
    await drawn(rig);

    rig.handle.projection.apply(
      {
        writeCommands: [record("c1", RENAME, "committed", "settled")],
      },
      1,
    );
    expect(rig.handle.store.getState().indexWrites.overlay.size).toBe(1);
    rig.records.lane.upsert([entryOf(ARTIFACT, { title: "peer" })]);
    rig.records.settle();

    expect(rig.handle.store.getState().indexWrites.overlay.size).toBe(0);
  });
});

describe("a record mode change", () => {
  it("sends every held pin's answer again under the new cycle", async () => {
    const rig = openRig();
    enterMode(rig, rig.records.authority(), 1);
    rig.records.pin(ARTIFACT);
    await rig.handle.store.getState().enqueueWriteCommand(RENAME);
    rig.records.settle();
    rig.commands.length = 0;

    enterMode(rig, rig.records.authority(), 2);

    expect(rig.commands).toMatchObject([
      {
        kind: "observe-lane-pins",
        payload: {
          authorityEpoch: rig.records.authority(),
          cycle: 2,
          pins: [
            { artifactId: ARTIFACT, answer: { state: "live", title: "base" } },
          ],
        },
      },
    ]);
  });

  it("sends every answer as unanswered, under its first number, while the port's epoch differs from the mode's", async () => {
    const rig = openRig();
    enterMode(rig, rig.records.authority(), 1);
    rig.records.pin(ARTIFACT);
    await rig.handle.store.getState().enqueueWriteCommand(RENAME);
    rig.records.settle();
    const first = rig.commands.at(-1);
    rig.commands.length = 0;

    enterMode(rig, "elsewhere", 2);

    expect(first).toMatchObject({
      payload: { pins: [{ artifactId: ARTIFACT, seq: 1 }] },
    });
    expect(rig.commands).toMatchObject([
      {
        kind: "observe-lane-pins",
        payload: {
          authorityEpoch: "elsewhere",
          cycle: 2,
          pins: [
            { artifactId: ARTIFACT, seq: 1, answer: { state: "unanswered" } },
          ],
        },
      },
    ]);
  });
});
