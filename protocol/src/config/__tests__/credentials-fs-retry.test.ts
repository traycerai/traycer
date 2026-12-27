/**
 * `credentials-fs.ts`'s `windowsRenameRetryDelayMs`: the one policy every
 * retrying rename (the credentials-file writer's own `renameWithWindowsRetry`,
 * and the cross-process lock's `rewriteLockLivenessIfToken` loop covered in
 * `clients/shared/host-lock/__tests__/cross-process-lock-win32-rename.test.ts`)
 * shares to decide whether, and how long, to wait before the next attempt.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const renameHarness = vi.hoisted(() => ({
  calls: 0,
  failures: [] as string[],
  firstAttempt: null as PromiseWithResolvers<void> | null,
}));

vi.mock("node:fs/promises", async (importActual) => {
  const actual = await importActual<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (source: string, target: string) => {
      renameHarness.calls += 1;
      const code = renameHarness.failures.shift();
      if (code !== undefined) {
        renameHarness.firstAttempt?.resolve();
        throw Object.assign(
          new Error("simulated " + code + " sharing violation"),
          {
            code,
          },
        );
      }
      await actual.rename(source, target);
    },
  };
});

import {
  renameWithWindowsRetryChecked,
  windowsRenameRetryDelayMs,
} from "../credentials-fs";

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`simulated ${code}`), { code });
}

// `process.platform` has an own, configurable property descriptor in every
// Node runtime this suite targets; captured once so the win32 simulation
// below restores the exact original rather than guessing a value.
const ORIGINAL_PLATFORM_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  process,
  "platform",
);
if (ORIGINAL_PLATFORM_DESCRIPTOR === undefined) {
  throw new Error("process.platform has no own property descriptor");
}

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  });
}

// Unconditional: a test that never stubbed the platform leaves it already
// equal to the original descriptor, so redefining it here is a no-op for
// that test and a genuine restore for one that did.
let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "credentials-fs-retry-"));
  renameHarness.calls = 0;
  renameHarness.failures = [];
  renameHarness.firstAttempt = null;
});

afterEach(async () => {
  vi.useRealTimers();
  Object.defineProperty(process, "platform", ORIGINAL_PLATFORM_DESCRIPTOR);
  expect(process.platform).toBe(ORIGINAL_PLATFORM_DESCRIPTOR.value);
  await rm(tempRoot, { recursive: true, force: true });
});

describe("windowsRenameRetryDelayMs", () => {
  const transientCodes = ["EPERM", "EACCES", "EBUSY"] as const;
  const schedule = [10, 25, 50, 100, 200] as const;

  for (const code of transientCodes) {
    it(`returns the scheduled delay for ${code} at every retry index on win32`, () => {
      stubPlatform("win32");
      schedule.forEach((delay, retryIndex) => {
        expect(windowsRenameRetryDelayMs(errnoError(code), retryIndex)).toBe(
          delay,
        );
      });
    });
  }

  it("returns null once the schedule is spent (index 5)", () => {
    stubPlatform("win32");
    expect(windowsRenameRetryDelayMs(errnoError("EPERM"), 5)).toBeNull();
  });

  it("returns null for a non-transient code (ENOENT) on win32", () => {
    stubPlatform("win32");
    expect(windowsRenameRetryDelayMs(errnoError("ENOENT"), 0)).toBeNull();
  });

  it("returns null for an error with no code on win32", () => {
    stubPlatform("win32");
    expect(windowsRenameRetryDelayMs(new Error("no code"), 0)).toBeNull();
  });

  it("returns null off win32, even for a transient code at retry index 0", () => {
    stubPlatform("linux");
    expect(windowsRenameRetryDelayMs(errnoError("EPERM"), 0)).toBeNull();
  });
});

describe("renameWithWindowsRetryChecked", () => {
  it("does not retry after the abort guard changes during the Windows delay", async () => {
    stubPlatform("win32");
    vi.useFakeTimers();
    renameHarness.failures = ["EPERM"];
    const firstAttempt = Promise.withResolvers<void>();
    renameHarness.firstAttempt = firstAttempt;

    const source = join(tempRoot, "source.json");
    const target = join(tempRoot, "target.json");
    await writeFile(source, "complete credentials");
    let allowed = true;
    let guardCalls = 0;
    const beforeAttempt = () => {
      guardCalls += 1;
      if (!allowed) throw new Error("rename cancelled");
    };

    const pending = expect(
      renameWithWindowsRetryChecked(source, target, 0, beforeAttempt),
    ).rejects.toThrow("rename cancelled");
    await firstAttempt.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    allowed = false;
    await vi.advanceTimersByTimeAsync(10);
    await pending;

    expect(guardCalls).toBe(2);
    expect(renameHarness.calls).toBe(1);
    expect(await readFile(source, "utf8")).toBe("complete credentials");
    await expect(readFile(target, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readdir(tempRoot)).toEqual(["source.json"]);
  });

  it("makes the second Windows attempt when beforeAttempt still allows it", async () => {
    stubPlatform("win32");
    vi.useFakeTimers();
    renameHarness.failures = ["EPERM"];
    const firstAttempt = Promise.withResolvers<void>();
    renameHarness.firstAttempt = firstAttempt;

    const source = join(tempRoot, "source.json");
    const target = join(tempRoot, "target.json");
    await writeFile(source, "complete credentials");
    let guardCalls = 0;
    const beforeAttempt = () => {
      guardCalls += 1;
    };

    const pending = renameWithWindowsRetryChecked(
      source,
      target,
      0,
      beforeAttempt,
    );
    await firstAttempt.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(10);
    await pending;

    expect(guardCalls).toBe(2);
    expect(renameHarness.calls).toBe(2);
    expect(await readFile(target, "utf8")).toBe("complete credentials");
    expect(await readdir(tempRoot)).toEqual(["target.json"]);
  });
});
