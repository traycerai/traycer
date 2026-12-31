import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kernelUuid } from "../kernel-uuid";

const NODE_UUID = "11111111-1111-4111-8111-111111111111";
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Node's generator as two copies of one process have it: the same next value.
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomUUID: () => NODE_UUID };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", { value: platform });
}

beforeEach(() => {
  vi.mocked(readFileSync).mockClear();
});

afterEach(() => {
  if (originalPlatform !== undefined) {
    Object.defineProperty(process, "platform", originalPlatform);
  }
});

describe("kernelUuid", () => {
  it.runIf(process.platform === "linux")(
    "differs between calls while node's randomUUID repeats",
    () => {
      const first = kernelUuid();
      const second = kernelUuid();

      expect(first).toMatch(UUID_V4);
      expect(second).toMatch(UUID_V4);
      expect(second).not.toBe(first);
    },
  );

  it("off Linux, returns node's value and reads no file", () => {
    stubPlatform("darwin");

    expect(kernelUuid()).toBe(NODE_UUID);
    expect(readFileSync).not.toHaveBeenCalled();
  });

  it("on Linux without the kernel file, returns node's value", () => {
    stubPlatform("linux");
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw new Error("ENOENT: no such file or directory");
    });

    expect(kernelUuid()).toBe(NODE_UUID);
  });
});
