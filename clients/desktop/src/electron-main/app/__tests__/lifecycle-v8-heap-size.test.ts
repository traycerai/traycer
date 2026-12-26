import { beforeEach, describe, expect, it, vi } from "vitest";

const commandLine = vi.hoisted(() => ({
  appendSwitch: vi.fn<(name: string, value: string) => void>(),
}));

vi.mock("electron", () => ({
  app: { commandLine },
  powerMonitor: {},
  session: {},
}));

vi.mock("../logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { configureV8HeapSize } from "../lifecycle";

function runOnPlatform(platform: NodeJS.Platform): string[] {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: platform,
  });
  try {
    configureV8HeapSize();
  } finally {
    if (originalPlatform === undefined) {
      Reflect.deleteProperty(process, "platform");
    } else {
      Object.defineProperty(process, "platform", originalPlatform);
    }
  }
  expect(commandLine.appendSwitch).toHaveBeenCalledTimes(1);
  const call = commandLine.appendSwitch.mock.calls[0];
  expect(call[0]).toBe("js-flags");
  return call[1].split(" ");
}

describe("configureV8HeapSize", () => {
  beforeEach(() => {
    commandLine.appendSwitch.mockClear();
  });

  it("sets ordered V8 heap flags with --no-memory-pool on darwin", () => {
    expect(runOnPlatform("darwin")).toEqual([
      "--max-old-space-size=4096",
      "--no-memory-pool",
      "--heap-growing-percent=50",
      "--flush-baseline-code",
    ]);
  });

  it("omits --no-memory-pool while preserving flag order on linux", () => {
    expect(runOnPlatform("linux")).toEqual([
      "--max-old-space-size=4096",
      "--heap-growing-percent=50",
      "--flush-baseline-code",
    ]);
  });
});
