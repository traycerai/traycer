import { constants as fsConstants } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const readGate = vi.hoisted(() => ({
  path: "",
  armed: false,
  entered: null as (() => void) | null,
  wait: null as Promise<void> | null,
}));

// Isolate the filesystem boundary before loading the lock issuer. The wrapper
// delegates every operation to the real fs/promises module and pauses only
// readFile on one already-open canonical lock descriptor; `wx` acquisition,
// metadata writes, release reads, and all unrelated filesystem traffic remain
// real and unblocked.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const [path, flags] = args;
      if (
        typeof path === "string" &&
        path === readGate.path &&
        typeof flags === "number" &&
        (flags & (fsConstants.O_WRONLY | fsConstants.O_RDWR)) === 0 &&
        readGate.armed
      ) {
        readGate.armed = false;
        return new Proxy(handle, {
          get(target, property) {
            if (property === "readFile") {
              return async (
                ...readArgs: Parameters<typeof target.readFile>
              ) => {
                readGate.entered?.();
                await readGate.wait;
                return target.readFile(...readArgs);
              };
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }
      return handle;
    }) as typeof actual.open,
  };
});

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import {
  acquireLock,
  readOwnedLockToken,
} from "@traycer-clients/shared/host-lock/cross-process-lock";

const roots: string[] = [];

afterEach(async () => {
  readGate.path = "";
  readGate.armed = false;
  readGate.entered = null;
  readGate.wait = null;
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("issuer-owned lock token reads", () => {
  it("rejects a handle released while its canonical filesystem read is paused", async () => {
    const root = await mkdtemp(join(tmpdir(), "owned-lock-read-race-"));
    roots.push(root);
    const lockPath = join(root, "cli", ".lock");
    await mkdir(dirname(lockPath), { recursive: true });
    const acquired = await acquireLock({
      lockPath,
      reason: "owned-token-read-race",
      waitMs: 0,
      pollIntervalMs: 10,
    });
    if (acquired.kind !== "acquired")
      throw new Error("canonical lock not acquired");

    let signalEntered: (() => void) | null = null;
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    const resumeRead: { current: (() => void) | null } = { current: null };
    readGate.path = lockPath;
    readGate.entered = () => signalEntered?.();
    readGate.wait = new Promise<void>((resolve) => {
      resumeRead.current = resolve;
    });
    readGate.armed = true;

    const pending = readOwnedLockToken(acquired.handle, lockPath);
    await entered;
    await acquired.handle.release();
    resumeRead.current?.();

    await expect(pending).resolves.toBeNull();
  });
});
