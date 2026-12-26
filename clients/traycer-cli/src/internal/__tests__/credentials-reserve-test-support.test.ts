import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Environment } from "../../runner/environment";
import { createCliCredentialsStore } from "../../store/credentials-store";
import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

vi.hoisted(() => {
  vi.resetModules();
});

interface HeldReserveOpen {
  readonly directory: string;
  readonly entered: Promise<void>;
  readonly markEntered: () => void;
  readonly gate: Promise<void>;
  readonly release: () => void;
  released: boolean;
  landedPath: string | null;
}

const heldReserve = vi.hoisted(() => ({
  current: null as HeldReserveOpen | null,
}));

const credentialsFile = vi.hoisted(() => ({ path: "" }));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    cliCredentialsPath: (_environment: Environment): string => {
      if (credentialsFile.path === "")
        throw new Error("no credentials file under test");
      return credentialsFile.path;
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const [target, flags] = args;
      const path = String(target);
      const held = heldReserve.current;
      if (
        held === null ||
        held.released ||
        flags !== "wx" ||
        !path.endsWith(".reserve.0") ||
        !path.startsWith(held.directory + sep)
      ) {
        return actual.open(...args);
      }
      held.markEntered();
      await held.gate;
      const handle = await actual.open(...args);
      held.landedPath = path;
      return handle;
    },
  };
});

function holdFirstReserveOpen(directory: string): HeldReserveOpen {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const state: HeldReserveOpen = {
    directory,
    entered: entered.promise,
    markEntered: entered.resolve,
    gate: gate.promise,
    release: () => {
      state.released = true;
      gate.resolve();
    },
    released: false,
    landedPath: null,
  };
  heldReserve.current = state;
  return state;
}

describe("disposeAndRemoveCredentialsDirectory", () => {
  const residualDirs: string[] = [];

  afterEach(async () => {
    heldReserve.current?.release();
    heldReserve.current = null;
    credentialsFile.path = "";
    vi.restoreAllMocks();
    for (const dir of residualDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("disposes the store, waits until an in-flight reserve write releases credentials.lock, and removes the directory", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "traycer-cred-teardown-"));
    residualDirs.push(workDir);
    credentialsFile.path = join(workDir, "credentials");
    const held = holdFirstReserveOpen(workDir);
    const store = createCliCredentialsStore();
    await held.entered;
    expect(existsSync(join(workDir, "credentials.lock"))).toBe(true);

    let removed = false;
    const removing = disposeAndRemoveCredentialsDirectory(workDir, [
      store,
    ]).then(() => {
      removed = true;
    });

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25);
    });
    expect(removed).toBe(false);
    expect(existsSync(workDir)).toBe(true);

    held.release();
    await removing;

    expect(held.landedPath).toBe(join(workDir, "credentials.reserve.0"));
    expect(existsSync(workDir)).toBe(false);
  });

  it("throws a clear timeout error naming the directory and remaining lock file when a writer stays wedged", async () => {
    const workDir = await mkdtemp(
      join(tmpdir(), "traycer-cred-teardown-timeout-"),
    );
    residualDirs.push(workDir);
    await writeFile(join(workDir, "credentials.lock"), '{"pid":1}', "utf8");

    let fakeNow = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => {
      const value = fakeNow;
      fakeNow += 6_000;
      return value;
    });

    await expect(
      disposeAndRemoveCredentialsDirectory(workDir, []),
    ).rejects.toThrow(
      `Timed out after 10000ms waiting for credentials writer to finish in ${workDir} (remaining: credentials.lock)`,
    );
    expect(existsSync(join(workDir, "credentials.lock"))).toBe(true);
  });
});
