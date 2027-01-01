import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { supervisorRecordPath } from "@traycer/protocol/config/supervisor-record";

const loginItemMocks = vi.hoisted(() => ({
  register: vi.fn(),
  unregister: vi.fn(),
  retire: vi.fn(),
  readLegacy: vi.fn(async () => ({ kind: "absent" })),
}));

vi.mock("../../app/host-login-item", () => ({
  registerHostLoginItem: loginItemMocks.register,
  unregisterHostLoginItemGuarded: loginItemMocks.unregister,
  retireCompetingCliRegistrationAtLaunchGuarded: loginItemMocks.retire,
  readLegacyHostLaunchdJobTarget: loginItemMocks.readLegacy,
}));

// Seam for the tombstone-flush findings (2 + 6): only `open()`/`rm()` calls
// whose path contains `.stop-intent.` are intercepted, and only while
// `tombstoneHook.behavior` is set - every other `open`/`rm`/`rename`/`mkdir`
// call in this file (including the real fixture setup below) passes
// straight through to the real `node:fs/promises`.
//
// `close` deliberately awaits the most recent `sync()` promise before
// resolving, mirroring Node's documented `FileHandle.close()` contract (it
// waits for pending operations on the handle). That coupling is what makes
// a stuck flush hold the attempt lock if production ever awaits close on
// the deadline arm. The test releases the flush only after that arm returns
// and awaits the detached close before discarding the real file handle.
//
// `log` and `lastClosePromise` exist so a test can make POSITIVE
// observations (an event actually happened, in a known order, on a promise
// it can directly await) instead of an absence claim ("nothing bad
// happened") - an absence claim would pass just as green if the seam were
// never reached at all.
const tombstoneHook = vi.hoisted(() => ({
  behavior: null as null | (() => Promise<void>),
  log: [] as string[],
  lastClosePromise: null as Promise<void> | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  // Explicit `| undefined` rather than `flags?:` / `mode?:` - this repo's
  // lint bans optional parameters, in tests as well as production, and the
  // seam must pass the same gate as the code it wraps.
  const wrappedOpen = async (
    path: Parameters<typeof actual.open>[0],
    flags: Parameters<typeof actual.open>[1] | undefined,
    mode: Parameters<typeof actual.open>[2] | undefined,
  ) => {
    const handle = await actual.open(path, flags, mode);
    if (
      typeof path !== "string" ||
      !path.includes(".stop-intent.") ||
      tombstoneHook.behavior === null
    ) {
      return handle;
    }
    const behavior = tombstoneHook.behavior;
    let pendingSync: Promise<void> | null = null;
    return {
      writeFile: (data: string, encoding: BufferEncoding) =>
        handle.writeFile(data, encoding),
      sync: () => {
        const flush = behavior();
        pendingSync = flush.catch(() => undefined);
        return flush;
      },
      close: () => {
        const settlement = (async () => {
          if (pendingSync !== null) await pendingSync;
          await handle.close();
          tombstoneHook.log.push("close-settled");
        })();
        tombstoneHook.lastClosePromise = settlement;
        return settlement;
      },
    };
  };
  const wrappedRm = async (
    path: Parameters<typeof actual.rm>[0],
    opts: Parameters<typeof actual.rm>[1],
  ) => {
    const result = await actual.rm(path, opts);
    if (typeof path === "string" && path.includes(".stop-intent.")) {
      tombstoneHook.log.push("rm-settled");
    }
    return result;
  };
  const mocked = { ...actual, open: wrappedOpen, rm: wrappedRm };
  return { ...mocked, default: mocked };
});

import {
  consumeUpdateAttemptAdoption,
  updateAttemptLockPath,
  withUpdateContender,
  type UpdateMutationCapability,
} from "@traycer-clients/shared/host-update";
import { hostStopIntentPath } from "@traycer/protocol/config/host-stop-intent";
import type { RestartTargetPublished } from "@traycer-clients/shared/host-lock/restart-target";
import {
  DesktopAttemptCapabilityError,
  publishRestartTombstoneWithAttempt,
  registerHostLoginItemWithAttempt,
  unregisterHostLoginItemWithAttempt,
  withMintedAdoption,
} from "../update-mutation";
import type { HostFsLayout } from "../host-paths";
import { freshHostFsLayout } from "./host-fs-layout-test-support";

const roots: string[] = [];

async function freshHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "desktop-final-actuator-test-"));
  roots.push(root);
  return join(root, "host-home");
}

/**
 * `withMintedAdoption` needs a full `HostFsLayout`, not just a `hostHomeDir`
 * string — mirrors the sibling `update-mutation-capability-edges.test.ts`
 * fixture.
 */
function freshLayout(): Promise<HostFsLayout> {
  return freshHostFsLayout(roots, "desktop-minted-adoption-test-");
}

/** Every proof file this module ever writes is named under this prefix. */
async function adoptionFiles(rootDir: string): Promise<string[]> {
  const entries = await readdir(rootDir).catch(() => [] as string[]);
  return entries.filter((name) => name.startsWith(".update-attempt-adoption"));
}

/** Every scratch file the tombstone publish ever writes is named under this prefix. */
async function stopIntentTempFiles(rootDir: string): Promise<string[]> {
  const entries = await readdir(rootDir).catch(() => [] as string[]);
  return entries.filter((name) => name.startsWith(".stop-intent."));
}

afterEach(async () => {
  loginItemMocks.register.mockReset();
  loginItemMocks.unregister.mockReset();
  loginItemMocks.retire.mockReset();
  loginItemMocks.readLegacy.mockReset();
  loginItemMocks.readLegacy.mockResolvedValue({ kind: "absent" });
  tombstoneHook.behavior = null;
  tombstoneHook.log = [];
  tombstoneHook.lastClosePromise = null;
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("Desktop guarded final actuators", () => {
  it("protects team recovery before a login item can boot out the running host", async () => {
    const hostHomeDir = await freshHome();
    await mkdir(hostHomeDir, { recursive: true });
    await writeFile(
      join(hostHomeDir, "team-recovery.json"),
      JSON.stringify({ state: { kind: "departing" } }),
    );
    const bootout = vi.fn();
    loginItemMocks.register.mockImplementation(
      async (
        revalidate: () => Promise<boolean>,
        confirm: (() => Promise<boolean>) | null,
      ) => {
        if ((await revalidate()) && (confirm === null || (await confirm())))
          bootout();
        return "enabled";
      },
    );
    const result = await withUpdateContender(
      {
        hostHomeDir,
        reason: "desktop-register-final-actuator-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "desktop-activation-maintenance",
      },
      async (capability) => {
        await expect(
          registerHostLoginItemWithAttempt(
            capability,
            hostHomeDir,
            async () => true,
            null,
          ),
        ).rejects.toThrow("cannot read this computer's data");
      },
    );
    expect(result.kind).toBe("ran");
    expect(bootout).not.toHaveBeenCalled();
  });

  it("refuses registration completion when the verifier is lost between composite steps", async () => {
    const hostHomeDir = await freshHome();
    const lockPath = join(hostHomeDir, "cli-lock");
    await mkdir(hostHomeDir, { recursive: true });
    let callback: (() => Promise<boolean>) | undefined;
    loginItemMocks.register.mockImplementation(
      async (revalidate: () => Promise<boolean>) => {
        callback = revalidate;
        expect(await revalidate()).toBe(true);
        await unlink(updateAttemptLockPath(hostHomeDir));
        expect(await revalidate()).toBe(false);
        return "enabled";
      },
    );

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: "desktop-register-final-actuator-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "desktop-activation-maintenance",
      },
      async (capability) => {
        await expect(
          registerHostLoginItemWithAttempt(
            capability,
            hostHomeDir,
            async () => true,
            null,
          ),
        ).rejects.toMatchObject({
          verdict: "lost",
        });
        return "must-not-report-ran";
      },
    );

    expect(callback).toBeTypeOf("function");
    expect(outcome).toMatchObject({
      kind: "lock-not-live",
      verdict: { kind: "lost" },
    });
  });

  it("refuses unregistration when the verifier is lost between bootout and unregister steps", async () => {
    const hostHomeDir = await freshHome();
    await mkdir(hostHomeDir, { recursive: true });
    loginItemMocks.unregister.mockImplementation(
      async (revalidate: () => Promise<boolean>) => {
        expect(await revalidate()).toBe(true);
        await unlink(updateAttemptLockPath(hostHomeDir));
        expect(await revalidate()).toBe(false);
        return true;
      },
    );

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: "desktop-unregister-final-actuator-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "uninstall-maintenance",
      },
      async (capability) => {
        await expect(
          unregisterHostLoginItemWithAttempt(
            capability,
            hostHomeDir,
            { kind: "pid-file", path: join(hostHomeDir, "pid.json") },
            "production",
          ),
        ).rejects.toMatchObject({
          verdict: "lost",
        });
        return "must-not-report-ran";
      },
    );

    expect(outcome).toMatchObject({
      kind: "lock-not-live",
      verdict: { kind: "lost" },
    });
  });

  it.each(["live", "unreadable", "stale"])(
    "rechecks a %s data writer at native deregistration",
    async (state) => {
      const layout = await freshLayout();
      const holder = join(layout.rootDir, "holder.json");
      loginItemMocks.readLegacy.mockResolvedValue({ kind: "absent" });
      let guardedAnswer: boolean | null = null;
      loginItemMocks.unregister.mockImplementation(
        async (revalidate: () => Promise<boolean>) => {
          await writeFile(
            holder,
            state === "unreadable"
              ? "{"
              : JSON.stringify({
                  pid: state === "live" ? process.pid : 2147483647,
                  processStartIdentity: null,
                }),
          );
          guardedAnswer = await revalidate();
          return guardedAnswer;
        },
      );
      const onBootout = vi.fn();

      const outcome = await withUpdateContender(
        {
          hostHomeDir: layout.rootDir,
          reason: "desktop-removal-holder-test",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "uninstall-maintenance",
        },
        async (capability) =>
          unregisterHostLoginItemWithAttempt(
            capability,
            layout.rootDir,
            {
              kind: "pid-file",
              path: layout.pidMetadataFile,
              removal: {
                readJob: async () => ({ kind: "absent" }),
                onBootout,
              },
            },
            "production",
          ),
      );

      expect(outcome).toEqual({
        kind: "ran",
        result: state === "stale" ? "unregistered" : "removal-run-unconfirmed",
      });
      expect(guardedAnswer).toBe(state === "stale");
      expect(loginItemMocks.unregister).toHaveBeenCalledOnce();
      expect(onBootout).toHaveBeenCalledTimes(state === "stale" ? 1 : 0);
    },
  );

  it("reaches the guarded callback and refuses a legacy-only running job without a pid file", async () => {
    const layout = await freshLayout();
    const legacyTarget: RestartTargetPublished = {
      kind: "published",
      pid: 4242,
      startIdentity: "linux:fixture-boot 44",
    };
    loginItemMocks.readLegacy.mockResolvedValue(legacyTarget);
    let guardedAnswer: boolean | null = null;
    loginItemMocks.unregister.mockImplementation(
      async (revalidate: () => Promise<boolean>) => {
        guardedAnswer = await revalidate();
        return guardedAnswer;
      },
    );
    const onBootout = vi.fn();

    const outcome = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "desktop-removal-legacy-cli-job-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "uninstall-maintenance",
      },
      async (capability) =>
        unregisterHostLoginItemWithAttempt(
          capability,
          layout.rootDir,
          {
            kind: "pid-file",
            path: layout.pidMetadataFile,
            removal: {
              readJob: async () => ({ kind: "absent" }),
              onBootout,
            },
          },
          "production",
        ),
    );

    expect(outcome).toEqual({
      kind: "ran",
      result: "removal-run-unconfirmed",
    });
    expect(guardedAnswer).toBe(false);
    expect(loginItemMocks.unregister).toHaveBeenCalledOnce();
    expect(onBootout).not.toHaveBeenCalled();
  });

  it("distinguishes an unreadable native removal target from missing exit evidence", async () => {
    const layout = await freshLayout();
    let guardedAnswer: boolean | null = null;
    loginItemMocks.unregister.mockImplementation(
      async (revalidate: () => Promise<boolean>) => {
        guardedAnswer = await revalidate();
        return guardedAnswer;
      },
    );
    const onBootout = vi.fn();

    const outcome = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "desktop-removal-unreadable-native-target-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "uninstall-maintenance",
      },
      async (capability) =>
        unregisterHostLoginItemWithAttempt(
          capability,
          layout.rootDir,
          {
            kind: "pid-file",
            path: layout.pidMetadataFile,
            removal: {
              readJob: async () => ({ kind: "unreadable" }),
              onBootout,
            },
          },
          "production",
        ),
    );

    expect(outcome).toEqual({
      kind: "ran",
      result: "removal-run-unconfirmed",
    });
    expect(guardedAnswer).toBe(false);
    expect(loginItemMocks.unregister).toHaveBeenCalledOnce();
    expect(onBootout).not.toHaveBeenCalled();
  });

  it("rechecks both removal jobs after the first bootout before allowing the next one", async () => {
    const layout = await freshLayout();
    const onBootout = vi.fn(() => {
      const successorTarget: RestartTargetPublished = {
        kind: "published",
        pid: 4243,
        startIdentity: "linux:fixture-boot 45",
      };
      loginItemMocks.readLegacy.mockResolvedValue(successorTarget);
    });
    let jobReads = 0;
    let firstAnswer: boolean | null = null;
    let secondAnswer: boolean | null = null;
    loginItemMocks.unregister.mockImplementation(
      async (revalidate: () => Promise<boolean>) => {
        firstAnswer = await revalidate();
        secondAnswer = await revalidate();
        return secondAnswer;
      },
    );

    const outcome = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "desktop-removal-second-job-fresh-check-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "uninstall-maintenance",
      },
      async (capability) =>
        unregisterHostLoginItemWithAttempt(
          capability,
          layout.rootDir,
          {
            kind: "pid-file",
            path: layout.pidMetadataFile,
            removal: {
              readJob: async () => {
                jobReads += 1;
                return { kind: "absent" };
              },
              onBootout,
            },
          },
          "production",
        ),
    );

    expect(outcome).toEqual({
      kind: "ran",
      result: "host-not-confirmed-stopped",
    });
    expect(firstAnswer).toBe(true);
    expect(secondAnswer).toBe(false);
    expect(jobReads).toBe(2);
    expect(loginItemMocks.readLegacy).toHaveBeenCalledTimes(2);
    expect(onBootout).toHaveBeenCalledOnce();
  });

  it.each(["supervisor.json", "supervisor-run.json"] as const)(
    "reaches the guarded callback and refuses when %s is unreadable",
    async (name) => {
      const layout = await freshLayout();
      const recordPath =
        name === "supervisor.json"
          ? supervisorRecordPath(layout.rootDir)
          : join(layout.rootDir, name);
      await writeFile(recordPath, "{");
      let guardedAnswer: boolean | null = null;
      loginItemMocks.unregister.mockImplementation(
        async (revalidate: () => Promise<boolean>) => {
          guardedAnswer = await revalidate();
          return guardedAnswer;
        },
      );
      const onBootout = vi.fn();

      const outcome = await withUpdateContender(
        {
          hostHomeDir: layout.rootDir,
          reason: `desktop-removal-${name}-unreadable-test`,
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "uninstall-maintenance",
        },
        async (capability) =>
          unregisterHostLoginItemWithAttempt(
            capability,
            layout.rootDir,
            {
              kind: "pid-file",
              path: layout.pidMetadataFile,
              removal: {
                readJob: async () => ({ kind: "absent" }),
                onBootout,
              },
            },
            "production",
          ),
      );

      expect(outcome).toEqual({
        kind: "ran",
        result: "removal-run-unconfirmed",
      });
      expect(guardedAnswer).toBe(false);
      expect(loginItemMocks.unregister).toHaveBeenCalledOnce();
      expect(onBootout).not.toHaveBeenCalled();
    },
  );

  it("does not accept a forged capability for a guarded Desktop actuator", async () => {
    const hostHomeDir = await freshHome();
    const forged = { hostHomeDir } as UpdateMutationCapability;
    await expect(
      unregisterHostLoginItemWithAttempt(
        forged,
        hostHomeDir,
        { kind: "pid-file", path: join(hostHomeDir, "pid.json") },
        "production",
      ),
    ).rejects.toMatchObject({ verdict: "not-issued" });
    expect(loginItemMocks.unregister).not.toHaveBeenCalled();
  });
});

describe("withMintedAdoption", () => {
  it("seam: freshLayout resolves under a real temp dir, never the real host home", async () => {
    const layout = await freshLayout();
    expect(layout.rootDir.length).toBeGreaterThan(0);
    expect(layout.rootDir).not.toBe(process.cwd());
    expect(layout.rootDir).not.toBe("");
    const [realRoot, realTmp] = await Promise.all([
      realpath(layout.rootDir),
      realpath(tmpdir()),
    ]);
    expect(realRoot.startsWith(realTmp)).toBe(true);
  });

  it("calls run with exactly [--attempt-adoption, <nonce>] and cancels the proof once run resolves", async () => {
    const layout = await freshLayout();
    let capturedArgs: readonly string[] | undefined;

    const outcome = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "minted-adoption-argv-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "desktop-activation-maintenance",
      },
      async (capability) =>
        withMintedAdoption(capability, layout, async (args) => {
          capturedArgs = args;
          // The proof must exist WHILE run is executing - this is the whole
          // point of minting before invoking run.
          expect(await adoptionFiles(layout.rootDir)).toHaveLength(1);
          return "run-result";
        }),
    );

    expect(outcome).toMatchObject({ kind: "ran", result: "run-result" });
    expect(capturedArgs).toHaveLength(2);
    expect(capturedArgs?.[0]).toBe("--attempt-adoption");
    const nonce = capturedArgs?.[1] ?? "";
    expect(typeof nonce).toBe("string");
    expect(nonce.length).toBeGreaterThan(0);

    // cancel() ran in `finally`, so nothing is left behind after return.
    expect(await adoptionFiles(layout.rootDir)).toHaveLength(0);
  });

  it("cancels the proof and re-throws the same error when run throws", async () => {
    const layout = await freshLayout();
    const boom = new Error("run blew up");
    let thrown: unknown;

    const outcome = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "minted-adoption-throw-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "desktop-activation-maintenance",
      },
      async (capability) => {
        try {
          await withMintedAdoption(capability, layout, async () => {
            expect(await adoptionFiles(layout.rootDir)).toHaveLength(1);
            throw boom;
          });
        } catch (err) {
          thrown = err;
        }
        return "handled";
      },
    );

    expect(outcome).toMatchObject({ kind: "ran", result: "handled" });
    // The exact same error object propagates - cancel() must not swallow or
    // replace it.
    expect(thrown).toBe(boom);
    expect(await adoptionFiles(layout.rootDir)).toHaveLength(0);
  });

  it("mints a proof consumed exactly once by the real consumer, matching hostHomeDir and holder", async () => {
    const layout = await freshLayout();
    let firstAdoptedHostHomeDir: string | undefined;
    let firstAdoptedHolderPid: number | undefined;

    const outcome = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "minted-adoption-consume-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "desktop-activation-maintenance",
      },
      async (capability) =>
        withMintedAdoption(capability, layout, async (args) => {
          const nonce = args[1] ?? "";
          expect(nonce.length).toBeGreaterThan(0);

          const first = await consumeUpdateAttemptAdoption(
            layout.rootDir,
            nonce,
            Date.now(),
          );
          expect(first.kind).toBe("adopted");
          if (first.kind === "adopted") {
            firstAdoptedHostHomeDir = first.adoption.hostHomeDir;
            firstAdoptedHolderPid = first.adoption.holder.pid;
          }

          // Consumed on read: a second read of the SAME nonce finds nothing,
          // because the file is deleted before validation even runs.
          const second = await consumeUpdateAttemptAdoption(
            layout.rootDir,
            nonce,
            Date.now(),
          );
          expect(second).toMatchObject({
            kind: "absent",
            cause: "unreadable",
          });

          return "consumed";
        }),
    );

    expect(outcome).toMatchObject({ kind: "ran", result: "consumed" });
    expect(firstAdoptedHostHomeDir).toBe(layout.rootDir);
    expect(firstAdoptedHolderPid).toBe(process.pid);
    // Already consumed inside `run`; `cancel()` in `finally` is a safe
    // double-remove and must not resurrect or error on a missing file.
    expect(await adoptionFiles(layout.rootDir)).toHaveLength(0);
  });

  it("cleans up an unconsumed proof after run returns without ever reading it", async () => {
    const layout = await freshLayout();

    const outcome = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "minted-adoption-unconsumed-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "desktop-activation-maintenance",
      },
      async (capability) =>
        withMintedAdoption(capability, layout, async () => {
          // Simulates a spawn that exited before ever reading the proof -
          // nothing here calls `consumeUpdateAttemptAdoption`.
          return "spawn-never-read";
        }),
    );

    expect(outcome).toMatchObject({
      kind: "ran",
      result: "spawn-never-read",
    });
    // `cancel()` in `finally` must remove it anyway - an unconsumed proof
    // must not sit in the host home waiting to be found.
    expect(await adoptionFiles(layout.rootDir)).toHaveLength(0);
  });

  it("guards before minting: a not-live capability throws DesktopAttemptCapabilityError and writes no proof", async () => {
    const layout = await freshLayout();
    const runSpy = vi.fn(async (_args: readonly string[]) => "unreachable");

    const outcome = await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "minted-adoption-guard-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "desktop-activation-maintenance",
      },
      async (capability) => {
        // Reuse the sibling suite's technique for killing a live capability
        // mid-flight: delete the lock file out from under it.
        await unlink(updateAttemptLockPath(layout.rootDir));

        await expect(
          withMintedAdoption(capability, layout, runSpy),
        ).rejects.toBeInstanceOf(DesktopAttemptCapabilityError);

        return "guard-checked";
      },
    );

    expect(outcome).toMatchObject({
      kind: "lock-not-live",
      verdict: { kind: "lost" },
    });
    expect(runSpy).not.toHaveBeenCalled();
    // Minting never started - no proof file exists to prove it did.
    expect(await adoptionFiles(layout.rootDir)).toHaveLength(0);
  });
});

// FileHandle.close() waits for pending fsync. On timeout, detach close so it
// cannot extend the deadline, and clean up the temp file because this return
// bypasses the outer catch.
describe("publishRestartTombstoneWithAttempt - flush deadline (findings 2 + 6)", () => {
  async function runWithCapability<T>(
    layout: HostFsLayout,
    fn: (capability: UpdateMutationCapability) => Promise<T>,
  ): Promise<T> {
    let captured: T | undefined;
    await withUpdateContender(
      {
        hostHomeDir: layout.rootDir,
        reason: "tombstone-flush-deadline-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "desktop-activation-maintenance",
      },
      async (capability) => {
        captured = await fn(capability);
        return "ran";
      },
    );
    // `withUpdateContender` always resolves once the callback does - the
    // capability is only usable inside it, so `captured` is always set by
    // the time we get here.
    return captured as T;
  }

  // Use real timers because fake time can advance past the 5s deadline before
  // real file I/O lets the test arm it. Extend the test timeout for that wait.
  it(
    "bounds the flush wait, reports the timeout and unlinks the temp before the detached close settles",
    { timeout: 8_000 },
    async () => {
      const flush = Promise.withResolvers<void>();
      let syncSeamHit = false;
      const layout = await freshLayout();
      tombstoneHook.behavior = () => {
        syncSeamHit = true;
        return flush.promise;
      };
      try {
        const result = await runWithCapability(layout, (capability) =>
          publishRestartTombstoneWithAttempt(capability, layout),
        );
        assert(result.kind === "not-published");
        expect(syncSeamHit).toBe(true);
        expect(existsSync(hostStopIntentPath(layout.rootDir))).toBe(false);
        expect(result.cause).toContain("exceeded");
        expect(result.cause).toContain("5000ms");
        expect(result.cause).not.toContain("EIO");

        // Close must already have started, but it cannot settle until
        // the flush does. The temporary name must be gone in the meantime.
        expect(tombstoneHook.lastClosePromise).not.toBeNull();
        expect(tombstoneHook.log).toEqual(["rm-settled"]);
      } finally {
        tombstoneHook.behavior = null;
        flush.resolve();
        await tombstoneHook.lastClosePromise;
      }
      expect(tombstoneHook.log).toEqual(["rm-settled", "close-settled"]);
      expect(await readdir(layout.rootDir)).toEqual([]);
    },
  );

  it("finding 6: a rejecting fsync reports not-published and leaves no leaked temp file behind", async () => {
    const layout = await freshLayout();
    tombstoneHook.behavior = () =>
      Promise.reject(new Error("simulated fsync failure"));
    try {
      const result = await runWithCapability(layout, (capability) =>
        publishRestartTombstoneWithAttempt(capability, layout),
      );

      expect(result.kind).toBe("not-published");
      expect(existsSync(hostStopIntentPath(layout.rootDir))).toBe(false);
      expect(await stopIntentTempFiles(layout.rootDir)).toHaveLength(0);
    } finally {
      tombstoneHook.behavior = null;
    }
  });

  // A rejected fsync must record the disk error without timeout text. Check
  // expiry separately so one message mentioning both cannot pass both tests.
  it("a fsync that rejects immediately reports the real disk error, not a fabricated timeout", async () => {
    const layout = await freshLayout();
    tombstoneHook.behavior = () =>
      Promise.reject(
        Object.assign(new Error("input/output error"), { code: "EIO" }),
      );
    try {
      const result = await runWithCapability(layout, (capability) =>
        publishRestartTombstoneWithAttempt(capability, layout),
      );

      expect(result.kind).toBe("not-published");
      if (result.kind !== "not-published") return;
      // Positive: the real cause survives into the diagnostic.
      expect(result.cause).toContain("EIO");
      expect(result.cause).toContain("input/output error");
      // Negative half, load-bearing on its own: a string containing BOTH the
      // real error and the timeout vocabulary would pass the assertion
      // above while still being the bug (a rejection dressed up as a
      // timeout). This is what actually distinguishes "fixed" from
      // "half-fixed".
      expect(result.cause).not.toContain("exceeded");
      expect(result.cause).not.toContain("5000ms");
    } finally {
      tombstoneHook.behavior = null;
    }
  });

  it("reports not-published/stale, and cleans up the temp file, when a backward clock step during the flush makes requestedAtMs FUTURE-dated beyond the deadline", async () => {
    const layout = await freshLayout();
    // `requestedAtMs` is stamped (production line, before this callback ever
    // runs) at very close to this value.
    const stampedAroundMs = Date.now();
    // A holder object rather than a `let`: the assignment happens inside the
    // hook closure, so control-flow narrowing would type the local as still-
    // `null` (then `never` under `?.`) at the `finally` below.
    const dateNowSpy = { current: null as MockInstance<() => number> | null };
    tombstoneHook.behavior = () => {
      // Simulate the wall clock stepping BACKWARD during the flush: by the
      // time the freshness re-check reads `Date.now()` again, it is more
      // than the 5000ms deadline behind `requestedAtMs` - equivalently,
      // `requestedAtMs` now looks FUTURE-dated from the re-check's point of
      // view. Symmetric with the ordinary "too old" case: `Math.abs()`
      // treats both directions identically, so this must go stale exactly
      // like a clock that stepped forward would.
      dateNowSpy.current = vi
        .spyOn(Date, "now")
        .mockReturnValue(stampedAroundMs - 5_000 - 10_000);
      return Promise.resolve();
    };
    try {
      const result = await runWithCapability(layout, (capability) =>
        publishRestartTombstoneWithAttempt(capability, layout),
      );

      expect(result.kind).toBe("not-published");
      if (result.kind !== "not-published") return;
      expect(result.cause).toContain("went stale during flush");
      expect(existsSync(hostStopIntentPath(layout.rootDir))).toBe(false);
      expect(await stopIntentTempFiles(layout.rootDir)).toHaveLength(0);
    } finally {
      tombstoneHook.behavior = null;
      dateNowSpy.current?.mockRestore();
    }
  });
});
