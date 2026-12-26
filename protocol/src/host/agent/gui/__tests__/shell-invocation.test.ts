import { describe, expect, it } from "vitest";

import {
  shellScriptIndexOfInvocation,
  typedCommand,
} from "@traycer/protocol/host/agent/gui/shell-invocation";

describe("typedCommand", () => {
  it("keeps a backslash that double quotes do not let it escape", () => {
    expect(
      typedCommand("command", {
        command: `bash -lc "printf '%s' '\\d' \\"x\\""`,
      }),
    ).toBe(`printf '%s' '\\d' "x"`);
  });
});

/** The least of three readings of this thread's processor time, in ms. */
function threadMs(word: string, calls: number): number {
  const readings = [0, 1, 2].map(() => {
    const before = process.threadCpuUsage();
    for (let call = 0; call < calls; call += 1) {
      shellScriptIndexOfInvocation([word, "-c", "x"]);
    }
    const spent = process.threadCpuUsage(before);
    return (spent.user + spent.system) / 1000;
  });
  return Math.min(...readings);
}

describe("shellScriptIndexOfInvocation", () => {
  it.each([
    ["/bin/bash///", 2],
    ["//usr//bin//zsh", 2],
    ["////", null],
  ])("reads the shell name of %s by its last segment", (word, index) => {
    expect(shellScriptIndexOfInvocation([word, "-c", "x"])).toBe(index);
  });

  it("reads a run of slashes in time that grows with its length", () => {
    // Both sides read about 32,000 characters.
    const small = threadMs(`${"/".repeat(2_000)}a`, 16);
    const large = threadMs(`${"/".repeat(32_000)}a`, 1);
    // The 50 ms cover a coarse processor-time counter and a garbage collection.
    expect(large).toBeLessThan(4 * small + 50);
  });
});
