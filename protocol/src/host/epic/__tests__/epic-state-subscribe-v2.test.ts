import { describe, expect, it } from "vitest";
import { epicStateSubscribeV20 } from "@traycer/protocol/host/epic/state-subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";

const line = hostStreamRpcRegistry["epic.state.subscribe"];
const v1 = line[1].versions[7].contract;
const v2 = epicStateSubscribeV20;

it("installs only the whole-list state major", () => {
  expect(Object.keys(line)).toEqual(["1"]);
});

const cursorV1 = { authorityEpoch: "epoch-1", position: 4 } as const;
const cursorV2 = {
  major: 2,
  authorityEpoch: "epoch-1",
  projectedPosition: 4,
} as const;

describe("epic.state.subscribe@2.0", () => {
  it("accepts a cursor only of its own major on open", () => {
    expect(
      v2.openRequestSchema.safeParse({ epicId: "e", resume: cursorV2 }).success,
    ).toBe(true);
    expect(
      v2.openRequestSchema.safeParse({ epicId: "e", resume: cursorV1 }).success,
    ).toBe(false);
    expect(
      v1.openRequestSchema.safeParse({ epicId: "e", resume: cursorV2 }).success,
    ).toBe(false);
    expect(
      v2.openRequestSchema.safeParse({ epicId: "e", resume: null }).success,
    ).toBe(true);
  });

  it("refuses a delta that carries no change", () => {
    const delta = {
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "epoch-1",
      seq: 5,
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: null,
    } as const;
    expect(v2.serverFrameSchema.safeParse(delta).success).toBe(false);
  });

  it("strips the artifact keys @1 carries from a delta", () => {
    const delta = {
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "epoch-1",
      seq: 5,
      commentThreadUpserts: [],
      commentThreadRemovals: [{ artifactId: "a", threadId: "t", revision: 1 }],
      epicMeta: null,
    } as const;
    expect(
      v2.serverFrameSchema.safeParse({ ...delta, artifactUpserts: [] }),
    ).toEqual({ success: true, data: delta });
  });

  it("answers a snapshot with the meta and threads and no artifact rows", () => {
    const snapshot = {
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "epoch-1",
      position: 4,
      basis: "cold",
      reconciledWithCloud: true,
      epicMeta: { revision: 2, meta: { title: "Task", updatedAt: 9 } },
      commentThreads: [],
    } as const;
    expect(
      v2.serverFrameSchema.safeParse({ ...snapshot, artifactRecords: [] }),
    ).toEqual({ success: true, data: snapshot });
  });
});
