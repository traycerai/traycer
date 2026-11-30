import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { setTaskKindRequestSchema } from "@traycer/protocol/host/epic/task-kind";

describe("epic.setTaskKind", () => {
  it("is the one task-kind write the host serves", () => {
    expect(hostRpcRegistry["epic.setTaskKind"][1].latestMinor).toBe(0);
    expect(Object.hasOwn(hostRpcRegistry, "epic.setTaskStatusLine")).toBe(
      false,
    );
  });

  it("carries look names a reader has no art for, as written", () => {
    const request = {
      epicId: "epic-1",
      kind: "factory",
      appearance: {
        color: "a-colour-added-later",
        mascot: { kind: "mascot", shape: "a-shape-added-later" },
      },
    };
    expect(setTaskKindRequestSchema.parse(request)).toEqual(request);
  });

  it("refuses a kind it does not know and a colour name past its bound", () => {
    expect(
      setTaskKindRequestSchema.safeParse({
        epicId: "epic-1",
        kind: "workshop",
        appearance: null,
      }).success,
    ).toBe(false);
    expect(
      setTaskKindRequestSchema.safeParse({
        epicId: "epic-1",
        kind: "factory",
        appearance: { color: "x".repeat(33), mascot: null },
      }).success,
    ).toBe(false);
  });
});
