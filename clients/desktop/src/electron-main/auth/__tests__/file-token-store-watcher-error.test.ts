/**
 * Runtime watcher-error self-healing, driven by SYNTHETIC FSWatcher stream
 * errors (the FSEvents-reset class that cannot be provoked through the real
 * fs - and module-mocking `node:fs` does not reach the store's transitive
 * import under vitest, hence the injected `watchImpl` seam).
 *
 * Policy under test: an errored watcher is closed and reinstalled on a
 * DOUBLING backoff; the backoff resets only after a stable run
 * (WATCHER_STABILITY_MS) - construction success alone must not reset it, or
 * an install-ok/error-later FSEvents loop would hammer at the initial delay
 * forever.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  watch,
  type FSWatcher,
} from "node:fs";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { basename, dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os"; // home-use homedir read Electron data directory fixture
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import type { TokenStoreChange } from "@traycer-clients/shared/platform/runner-host";
import { sandboxHome } from "../../__tests__/sandbox-home";
import { FileTokenStore } from "../file-token-store";
import { log } from "../../app/logger";
import {
  advanceCredentialWatchRetry,
  waitForCredentialReserve,
} from "./credential-watch-test-support";

vi.mock("electron", () => ({
  app: {
    getPath: (): string => join(homedir(), "desktop-userdata"), // home-use homedir read Electron data directory fixture
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: {
      file: { level: "info" },
      console: { level: "info" },
    },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// A 0o000 directory still reads for root, so the read-fault retry case cannot
// be provoked there.
const canForceReadFailure =
  process.platform !== "win32" &&
  !(typeof process.getuid === "function" && process.getuid() === 0);

describe("FileTokenStore watcher self-healing (synthetic stream errors)", () => {
  let homeDir: string;
  const stores: FileTokenStore[] = [];
  const decoyDirs: string[] = [];

  beforeEach(() => {
    // Long form: a Windows temp directory can be an 8.3 short path, and libuv
    // aborts the process on a watch event under one.
    homeDir = realpathSync.native(
      mkdtempSync(join(tmpdir(), "traycer-watcher-error-test-")),
    );
    sandboxHome(homeDir);
  });

  afterEach(() => {
    for (const store of stores) store.dispose();
    stores.length = 0;
    vi.useRealTimers();
    // homeDir stays with the run's temp root: a disposed store can still finish a write into it.
    for (const dir of decoyDirs) rmSync(dir, { recursive: true, force: true });
    decoyDirs.length = 0;
  });

  it("closes into a doubling backoff while unstable, resetting only after a stable run", async () => {
    vi.useFakeTimers();
    // Real watchers on the real sandbox dir; the injection only RECORDS them
    // so the test can drive the `error` event the OS will not produce on cue.
    const created: FSWatcher[] = [];
    const store = new FileTokenStore({
      environment: "development",
      authnBaseUrl: "http://authn.watcher-error.test",
      watchImpl: (dir, listener) => {
        const watcher = watch(dir, listener);
        created.push(watcher);
        return watcher;
      },
    });
    stores.push(store);
    expect(created).toHaveLength(1);

    // Stream error right after install: same incident, delay 1s (doubling arms).
    created[0].emit("error", new Error("stream reset"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(created).toHaveLength(2);

    // Instant failure again: the delay has doubled - 1s is no longer enough.
    created[1].emit("error", new Error("stream reset"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(created).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(created).toHaveLength(3);

    // A stable run, then an error: a FRESH incident - backoff resets, and the
    // reinstall lands after the initial 1s again.
    await vi.advanceTimersByTimeAsync(30_000);
    created[2].emit("error", new Error("stream reset"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(created).toHaveLength(4);
  });

  it("emits a catch-up change for a write that landed while the stream was down", async () => {
    const created: FSWatcher[] = [];
    const store = new FileTokenStore({
      environment: "development",
      authnBaseUrl: "http://authn.watcher-error.test",
      watchImpl: (dir, listener) => {
        const watcher = watch(dir, listener);
        created.push(watcher);
        return watcher;
      },
    });
    stores.push(store);
    expect(await store.get()).toBeNull();
    const credsPath = cliCredentialsPath("development");
    await waitForCredentialReserve(credsPath);
    const changes: TokenStoreChange[] = [];
    const delivered = Promise.withResolvers<TokenStoreChange>();
    store.subscribe((change) => {
      changes.push(change);
      delivered.resolve(change);
    });

    // The stream dies: the watcher is closed, so the write below produces NO
    // filesystem event for this process.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    created[0].emit("error", new Error("stream reset"));
    await writeCredentialsFile(
      credsPath,
      {
        token: "written-while-blind",
        refreshToken: "rt",
        savedAt: new Date().toISOString(),
        user: { id: "u1", email: "a@x", name: "A" },
      },
      0,
    );
    expect(changes).toHaveLength(0);

    await advanceCredentialWatchRetry(1_000);
    expect(created).toHaveLength(2);
    expect((await delivered.promise).present).toBe(true);
  });

  it.runIf(canForceReadFailure).each(["stream reinstall", "credentials event"])(
    "retries an unreadable snapshot after a %s without another filesystem event",
    async (source) => {
      // Written BEFORE the store exists, so no watcher ever saw it land: the
      // catch-up read is the only thing that can surface it.
      const credsPath = cliCredentialsPath("development");
      await writeCredentialsFile(
        credsPath,
        {
          token: "written-while-blind",
          refreshToken: "rt",
          savedAt: new Date().toISOString(),
          user: { id: "u1", email: "a@x", name: "A" },
        },
        0,
      );

      // Watch a DECOY directory nothing ever touches. The store believes it
      // has a healthy watch, but no filesystem event for the credentials file
      // can ever be delivered - so the catch-up retry is the ONLY thing that
      // can surface the snapshot. (Watching the real dir made this vacuous:
      // the chmod that heals the read is itself an event in that dir, and it
      // delivered the change even with the retry deleted.)
      const decoyDir = realpathSync.native(
        mkdtempSync(join(tmpdir(), "traycer-watch-decoy-")),
      );
      decoyDirs.push(decoyDir);
      const created: FSWatcher[] = [];
      const store = new FileTokenStore({
        environment: "development",
        authnBaseUrl: "http://authn.watcher-error.test",
        watchImpl: (_dir, listener) => {
          const watcher = watch(decoyDir, listener);
          created.push(watcher);
          return watcher;
        },
      });
      stores.push(store);
      expect((await store.get())?.token).toBe("written-while-blind");
      await waitForCredentialReserve(credsPath);
      const changes: TokenStoreChange[] = [];
      const delivered = Promise.withResolvers<TokenStoreChange>();
      store.subscribe((change) => {
        changes.push(change);
        delivered.resolve(change);
      });

      const readFailed = Promise.withResolvers<void>();
      const warn = vi.spyOn(log, "warn").mockImplementation((message) => {
        if (
          message ===
          "[file-token-store] credentials read after watch event failed"
        )
          readFailed.resolve();
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        // Only the synthetic signal reaches the watcher on the decoy directory.
        chmodSync(credsPath, 0o000);
        if (source === "stream reinstall") {
          created[0].emit("error", new Error("stream reset"));
          await advanceCredentialWatchRetry(1_000);
          expect(created).toHaveLength(2);
        } else {
          created[0].emit("change", "rename", basename(credsPath));
          await vi.advanceTimersByTimeAsync(50);
        }
        await readFailed.promise;
        expect(warn).toHaveBeenCalledWith(
          "[file-token-store] credentials read after watch event failed",
          expect.any(Object),
        );
        expect(changes).toHaveLength(0);

        chmodSync(credsPath, 0o600);
        await advanceCredentialWatchRetry(1_000);
        expect((await delivered.promise).present).toBe(true);
      } finally {
        chmodSync(credsPath, 0o600);
        warn.mockRestore();
      }
    },
  );
});

describe("FileTokenStore watched directory spelling", () => {
  // The directory remains under Vitest's owned temp root until its workers stop.
  let tempDir: string;
  const stores: FileTokenStore[] = [];

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "traycer-watch-spelling-test-"));
  });

  afterEach(() => {
    for (const store of stores) store.dispose();
    stores.length = 0;
  });

  it("watches the real directory of a data root reached through a symlinked parent", async () => {
    const real = join(tempDir, "real");
    const alias = join(tempDir, "alias");
    mkdirSync(real);
    symlinkSync(real, alias, "junction");
    sandboxHome(alias);
    const watched: string[] = [];
    const store = new FileTokenStore({
      environment: "development",
      authnBaseUrl: "http://authn.watch-spelling.test",
      watchImpl: (dir, listener) => {
        watched.push(dir);
        return watch(dir, listener);
      },
    });
    stores.push(store);

    const configured = dirname(cliCredentialsPath("development"));
    const canonical = realpathSync.native(configured);
    expect(canonical).not.toBe(configured);
    expect(watched).toEqual([canonical]);
  });

  it("retries after native path resolution fails and catches up", async () => {
    sandboxHome(tempDir);
    const credentialsDir = dirname(cliCredentialsPath("development"));
    mkdirSync(credentialsDir, { recursive: true, mode: 0o700 });
    const canonical = realpathSync.native(credentialsDir);
    const nativeRealpath = realpathSync.native;
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const resolve = vi
      .spyOn(realpathSync, "native")
      .mockImplementationOnce(() => {
        throw new Error("temporary native lookup failure");
      })
      .mockImplementation(nativeRealpath);
    const watched: string[] = [];
    const retry = Promise.withResolvers<() => void>();
    const setTimeout = globalThis.setTimeout;
    let placeholder: NodeJS.Timeout | undefined;
    const timerSpy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((callback, delay, ...args) => {
        if (delay === 1_000 && typeof callback === "function") {
          retry.resolve(() => callback(...args));
          placeholder = setTimeout(() => undefined, 60_000);
          return placeholder;
        }
        return setTimeout(callback, delay, ...args);
      });
    const clearPlaceholder = (): void => {
      if (placeholder !== undefined) {
        clearTimeout(placeholder);
        placeholder = undefined;
      }
    };
    let store: FileTokenStore;
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "win32",
    });
    try {
      store = new FileTokenStore({
        environment: "development",
        authnBaseUrl: "http://authn.watch-spelling.test",
        watchImpl: (dir, listener) => {
          watched.push(dir);
          return watch(dir, listener);
        },
      });
    } catch (error) {
      clearPlaceholder();
      throw error;
    } finally {
      timerSpy.mockRestore();
      resolve.mockRestore();
      if (platform === undefined) Reflect.deleteProperty(process, "platform");
      else Object.defineProperty(process, "platform", platform);
    }
    stores.push(store);
    const delivered = Promise.withResolvers<TokenStoreChange>();
    try {
      expect(watched).toEqual([]);
      store.subscribe(delivered.resolve);
      await writeCredentialsFile(
        cliCredentialsPath("development"),
        {
          token: "written-during-resolution-failure",
          refreshToken: "rt",
          savedAt: new Date().toISOString(),
          user: { id: "u1", email: "a@x", name: "A" },
        },
        0,
      );
      expect(watched).toEqual([]);
      const reinstall = await retry.promise;
      clearPlaceholder();
      reinstall();
      expect(watched).toEqual([canonical]);
      expect((await delivered.promise).present).toBe(true);
    } finally {
      clearPlaceholder();
    }
  });

  // Without the long spelling, libuv aborts the whole process on the first
  // event under a short (8.3) directory name.
  it.runIf(process.platform === "win32")(
    "survives a watch event under a verified short temp path",
    async () => {
      const result = spawnSync(
        "cmd.exe",
        ["/d", "/c", "for %I in (.) do @echo %~fsI"],
        {
          cwd: tempDir,
          encoding: "utf8",
          windowsVerbatimArguments: true,
        },
      );
      expect(result.status, result.stderr).toBe(0);
      const shortTempDir = result.stdout.trim();
      const canonicalTempDir = realpathSync.native(tempDir);
      expect(
        shortTempDir.toLowerCase() !== canonicalTempDir.toLowerCase() &&
          /~\d/u.test(shortTempDir),
        `Windows must provide a usable short path alias for ${canonicalTempDir}`,
      ).toBe(true);
      expect(realpathSync.native(shortTempDir).toLowerCase()).toBe(
        canonicalTempDir.toLowerCase(),
      );
      sandboxHome(shortTempDir);
      const store = new FileTokenStore({
        environment: "development",
        authnBaseUrl: "http://authn.watch-spelling.test",
        watchImpl: undefined,
      });
      stores.push(store);
      expect(await store.get()).toBeNull();
      const delivered = Promise.withResolvers<TokenStoreChange>();
      store.subscribe(delivered.resolve);

      await writeCredentialsFile(
        cliCredentialsPath("development"),
        {
          token: "written-under-watch",
          refreshToken: "rt",
          savedAt: new Date().toISOString(),
          user: { id: "u1", email: "a@x", name: "A" },
        },
        0,
      );

      expect((await delivered.promise).present).toBe(true);
    },
  );
});
