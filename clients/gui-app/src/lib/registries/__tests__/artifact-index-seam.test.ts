import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import { artifactIndexLaneServed } from "@/lib/registries/artifact-index-seam";
import type { EpicArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import type { EpicAdapterArm } from "@/stores/epics/open-epic/runtime/epic-adapter-selection";

// The pin itself is not under test: the constant is moved per case.
const pin = vi.hoisted(() => ({ supported: true }));
vi.mock("@traycer-clients/shared/host-transport/served-stream-majors", () => ({
  CLIENT_SERVED_STREAM_MAJORS: {},
  get TASK_STATE_SELECTION_SUPPORTED() {
    return pin.supported;
  },
}));

/** A transport client whose index lane's support is as named. */
function clientWith(
  lane: StreamMethodSupport,
): IHostStreamClient<HostStreamRpcRegistry> {
  fakeDurableStreamTransports().opener("host-a");
  const record = fakeDurableStreamTransports().records.at(-1);
  if (record === undefined) throw new Error("expected a transport");
  const client = record.wsStreamClient;
  vi.spyOn(client, "getMethodSupport").mockImplementation((method) =>
    method === "epic.index.subscribe" ? lane : "unknown",
  );
  return client;
}

/** The task state the worker published: the arm it installed and its authorized pair. */
function taskState(
  installedArm: EpicAdapterArm | null,
  pair: EpicArtifactPair | null,
) {
  return {
    installedArm,
    artifactRecordMode:
      pair === null
        ? null
        : { pair, authorityEpoch: "epoch-1", replicaGeneration: 1, cycle: 1 },
  };
}

describe("artifactIndexLaneServed", () => {
  beforeEach(() => {
    pin.supported = true;
    resetFakeDurableStreamTransports();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is false whatever the computer serves while the app offers state@1 only", () => {
    pin.supported = false;
    expect(
      artifactIndexLaneServed(
        clientWith("supported"),
        taskState("lanes", "state2Index1"),
      ),
    ).toBe(false);
  });

  it("waits for the worker's task mode: no mode yet is not proof the index is absent", () => {
    expect(artifactIndexLaneServed(clientWith("supported"), null)).toBeNull();
    expect(
      artifactIndexLaneServed(
        clientWith("supported"),
        taskState("lanes", null),
      ),
    ).toBeNull();
  });

  it("is false for a task whose state line carries the artifact rows itself", () => {
    expect(
      artifactIndexLaneServed(
        clientWith("supported"),
        taskState("lanes", "state1"),
      ),
    ).toBe(false);
    expect(
      artifactIndexLaneServed(
        clientWith("supported"),
        taskState("legacy", null),
      ),
    ).toBe(false);
  });

  it("serves an indexed task when the computer supports the lane", () => {
    expect(
      artifactIndexLaneServed(
        clientWith("supported"),
        taskState("lanes", "state2Index1"),
      ),
    ).toBe(true);
  });

  it("keeps waiting on an indexed task until the lane's support is positively known", () => {
    for (const lane of ["unknown", "unsupported"] as const) {
      expect(
        artifactIndexLaneServed(
          clientWith(lane),
          taskState("lanes", "state2Index1"),
        ),
      ).toBeNull();
    }
  });
});
