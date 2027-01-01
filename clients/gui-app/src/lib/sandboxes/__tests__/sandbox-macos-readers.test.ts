import { describe, expect, it } from "vitest";
import { parseStagedTarget } from "@/lib/sandboxes/returned-sandbox-target";
import { sandboxOsLabel } from "@/lib/sandboxes/sandbox-strings";

const TARGET = {
  kind: "new",
  configuration: { kind: "personal" },
  name: "mac-box",
  wakeString: null,
  shape: {
    os: "macos",
    cpus: 8,
    memoryMb: 16_384,
    diskMb: null,
    region: "us",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
};

describe("macOS outside the picker", () => {
  it("reads a kept target that names macOS", () => {
    expect(parseStagedTarget(TARGET)).toMatchObject({
      shape: { os: "macos" },
    });
  });

  it("still drops a target naming a system nobody has", () => {
    expect(
      parseStagedTarget({
        ...TARGET,
        shape: { ...TARGET.shape, os: "plan9" },
      }),
    ).toBeNull();
  });

  it("labels the system", () => {
    expect(sandboxOsLabel("macos")).toBe("macOS");
    expect(sandboxOsLabel("windows")).toBe("Windows");
    expect(sandboxOsLabel("linux")).toBe("Linux");
  });
});
