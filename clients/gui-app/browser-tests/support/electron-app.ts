import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserType, Page } from "@playwright/test";
import type { Box } from "./fixtures.ts";

// A fixture page in the engine the desktop app ships: the desktop package's own
// Electron binary, running the one-window app in
// `src/__tests__/browser/electron-page-app/`. For claims Playwright's Chrome
// cannot make: Electron's own zoom, and faults of that Chromium version.
//
// The test process writes commands to the app's stdin and Playwright drives the
// app's window over its DevTools port. The display and Chromium's sandbox are
// decided as `make dev-desktop` decides them, so no display is needed.
//
// Tests that only read share one app: a worker-scoped fixture (`test.extend`
// with `{ scope: "worker" }`) in a file that says
// `test.describe.configure({ mode: "default" })`. A test that could stop the
// page, or whose page keeps state in the storage they share, has its own.

const GUI_APP_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const DESKTOP_ROOT = path.resolve(GUI_APP_ROOT, "../desktop");
const ELECTRON_APP_DIR = path.join(
  GUI_APP_ROOT,
  "src/__tests__/browser/electron-page-app",
);
/** How long Electron may take to download, start and show the page. */
export const ELECTRON_STARTUP_TIMEOUT_MS = 60_000;
const ACKNOWLEDGEMENT_TIMEOUT_MS = 20_000;
/** The line Chromium prints once its DevTools listen, whole with its end. */
const DEVTOOLS_URL = /^DevTools listening on (ws:\/\/\S+)[\r\n]/m;

type PrepareElectronBinary = (
  defaultBinary: string,
  workspaceRoot: string,
  displayName: string,
) => string;

interface ElectronBinaryHelpers {
  readonly prepareElectronBinary: PrepareElectronBinary;
  /** Whether this machine's kernel refuses that binary Chromium's own sandbox. */
  readonly shouldDisableChromiumSandbox: (binary: string) => boolean;
  /** The platform to force with `--ozone-platform`; `null` leaves it to Electron. */
  readonly decideOzonePlatform: (options: {
    readonly platform: NodeJS.Platform;
    readonly ozonePlatformOverride: string | undefined;
    readonly display: string | undefined;
    readonly waylandDisplay: string | undefined;
  }) => string | null;
}

function isElectronBinaryHelpers(
  value: unknown,
): value is ElectronBinaryHelpers {
  return (
    typeof value === "object" &&
    value !== null &&
    "prepareElectronBinary" in value &&
    typeof value.prepareElectronBinary === "function" &&
    "shouldDisableChromiumSandbox" in value &&
    typeof value.shouldDisableChromiumSandbox === "function" &&
    "decideOzonePlatform" in value &&
    typeof value.decideOzonePlatform === "function"
  );
}

/**
 * The loopback port whose listener is the Electron prepare lock: one per
 * checkout, since each checkout's `node_modules` and desktop `dist/` hold
 * their own binary, and below both Linux's and macOS's ephemeral ranges, so
 * no outgoing connection is ever handed it.
 */
const PREPARE_LOCK_PORT =
  20_000 +
  (createHash("sha256").update(DESKTOP_ROOT).digest().readUInt32BE(0) % 10_000);

/** Listens on the prepare-lock port; `null` while another process holds it. */
async function tryHoldPrepareLock(): Promise<Server | null> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve(null);
      else reject(error);
    });
    server.listen({ port: PREPARE_LOCK_PORT, host: "127.0.0.1" }, () => {
      resolve(server);
    });
  });
}

/**
 * Runs `work` holding an exclusive lock, so two workers never prepare the
 * Electron binary at once. Two first calls race in two places:
 * `require("electron")` downloads the binary when it is missing (every fresh
 * CI runner, since bun runs no postinstall) into the package's own `dist/`,
 * and on macOS `prepareElectronBinary` then builds a signed dev bundle in the
 * desktop package. Once both are current the lock is held for an instant.
 *
 * The lock is a listening socket, not a file: the kernel closes it when its
 * holder exits, however it exits, so a worker killed mid-preparation cannot
 * leave it held, and nothing ever has to guess whether a holder is still
 * alive.
 */
async function withPrepareLock<T>(work: () => T): Promise<T> {
  const deadline = Date.now() + ELECTRON_STARTUP_TIMEOUT_MS;
  for (;;) {
    const lock = await tryHoldPrepareLock();
    if (lock !== null) {
      try {
        return work();
      } finally {
        await new Promise<void>((resolve) => {
          lock.close(() => {
            resolve();
          });
        });
      }
    }
    if (Date.now() > deadline) {
      throw new Error(
        `127.0.0.1:${String(PREPARE_LOCK_PORT)}, the Electron prepare lock, was still held after ${String(ELECTRON_STARTUP_TIMEOUT_MS)}ms: another worker is still preparing Electron, or another program listens there`,
      );
    }
    await delay(100);
  }
}

interface ElectronBinary {
  readonly executable: string;
  /** What this machine needs on the command line. */
  readonly args: readonly string[];
}

/** The desktop package's Electron binary, prepared as `make dev-desktop` does. */
async function electronBinary(): Promise<ElectronBinary> {
  const requireFromDesktop = createRequire(
    path.join(DESKTOP_ROOT, "package.json"),
  );
  const helpers: unknown = requireFromDesktop(
    "./scripts/dev/electron-binary.cjs",
  );
  if (!isElectronBinaryHelpers(helpers)) {
    throw new Error("electron-binary.cjs does not export its three helpers");
  }
  return withPrepareLock(() => {
    // Inside the lock: resolving `electron` is what downloads a missing
    // binary. Two workers doing that at once on a fresh runner left one
    // launching a half-written binary ("Electron exited before it was
    // ready"); here the second finds it complete.
    const defaultBinary: unknown = requireFromDesktop("electron");
    if (typeof defaultBinary !== "string") {
      throw new Error(
        "the desktop package's electron did not resolve to a path",
      );
    }
    const executable = helpers.prepareElectronBinary(
      defaultBinary,
      DESKTOP_ROOT,
      "Traycer Page Test",
    );
    const ozonePlatform = helpers.decideOzonePlatform({
      platform: process.platform,
      ozonePlatformOverride: process.env.TRAYCER_DESKTOP_OZONE_PLATFORM,
      display: process.env.DISPLAY,
      waylandDisplay: process.env.WAYLAND_DISPLAY,
    });
    return {
      executable,
      args: [
        ...(ozonePlatform === null
          ? []
          : [`--ozone-platform=${ozonePlatform}`]),
        ...(helpers.shouldDisableChromiumSandbox(executable)
          ? ["--no-sandbox"]
          : []),
      ],
    };
  });
}

type ElectronProcess = ChildProcessByStdio<Writable, Readable, Readable>;

function hasExited(child: ElectronProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/** Asks the app to quit, then takes the whole process group down if it will not. */
async function terminateElectron(child: ElectronProcess): Promise<void> {
  if (hasExited(child)) return;
  child.stdin.write(`${JSON.stringify({ quit: true })}\n`);
  const deadline = Date.now() + 2_000;
  while (!hasExited(child) && Date.now() < deadline) {
    await delay(50);
  }
  if (hasExited(child) || child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // The Electron process group already exited.
  }
}

interface WaitForValue<T> {
  readonly read: () => T | Promise<T>;
  readonly isReady: (value: T) => boolean;
  readonly label: string;
  /** What to print when the wait times out: the app's stderr. */
  readonly describe: () => string;
  readonly timeoutMs: number;
}

/** Polls `read` until `isReady` accepts its value, or fails with `describe()`. */
async function waitForValue<T>(wait: WaitForValue<T>): Promise<T> {
  const deadline = Date.now() + wait.timeoutMs;
  for (;;) {
    const value = await wait.read();
    if (wait.isReady(value)) return value;
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for ${wait.label}:\n${wait.describe()}`,
      );
    }
    await delay(50);
  }
}

export interface ElectronPageApp {
  readonly page: Page;
  /** Applies a zoom factor in the app and resolves once it has been painted. */
  setZoom(zoom: number): Promise<void>;
  /** Pixel hashes of CSS boxes cropped from one native Electron frame. */
  captureRegions(regions: readonly Box[]): Promise<readonly string[]>;
  close(): Promise<void>;
}

/**
 * Keeps the page's frames coming. A window nobody sees gets one frame a second
 * or none at all; a page that is filmed gets each one.
 */
async function film(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  session.on("Page.screencastFrame", ({ sessionId }) => {
    session.send("Page.screencastFrameAck", { sessionId }).catch(() => {
      // The app has quit.
    });
  });
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 1,
    maxWidth: 16,
    maxHeight: 16,
  });
}

/** Starts the app on `pageUrl` and resolves once `isReady` does. */
export async function launchElectronPageApp(options: {
  readonly chromium: BrowserType;
  readonly pageUrl: string;
  readonly isReady: (page: Page) => Promise<unknown>;
}): Promise<ElectronPageApp> {
  const { chromium, pageUrl, isReady } = options;
  const { executable, args } = await electronBinary();
  const profilePath = await mkdtemp(
    path.join(tmpdir(), "traycer-electron-page-"),
  );
  const electronEnv = { ...process.env };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  const electronArgs = [
    "--headless",
    ...args,
    // Electron takes a free port itself and prints it. One picked here could
    // go to another worker's Electron before this one listens on it.
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    `--user-data-dir=${profilePath}`,
    ELECTRON_APP_DIR,
    // The app reads its page from the last argument.
    pageUrl,
  ];
  const child = spawn(executable, electronArgs, {
    cwd: GUI_APP_ROOT,
    env: electronEnv,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  const failIfExited = (): void => {
    if (hasExited(child)) {
      throw new Error(`Electron exited before it was ready:\n${stderr}`);
    }
  };

  let browser: Browser | null = null;
  const close = async (): Promise<void> => {
    await browser?.close();
    await terminateElectron(child);
    await rm(profilePath, { recursive: true, force: true, maxRetries: 3 });
  };

  try {
    const devtoolsUrl = await waitForValue({
      read: () => {
        failIfExited();
        return DEVTOOLS_URL.exec(stderr)?.[1];
      },
      isReady: (url) => url !== undefined,
      label: "Electron DevTools",
      describe: () => stderr,
      timeoutMs: ELECTRON_STARTUP_TIMEOUT_MS,
    });
    if (devtoolsUrl === undefined) throw new Error("Electron has no DevTools");
    browser = await chromium.connectOverCDP(devtoolsUrl);
    const connected = browser;
    const page = await waitForValue({
      read: () => {
        failIfExited();
        return connected
          .contexts()
          .flatMap((context) => context.pages())
          .find((candidate) => candidate.url() === pageUrl);
      },
      isReady: (candidate) => candidate !== undefined,
      label: "the Electron fixture page",
      describe: () => stderr,
      timeoutMs: ELECTRON_STARTUP_TIMEOUT_MS,
    });
    if (page === undefined)
      throw new Error("the Electron fixture page is gone");
    await film(page);
    await isReady(page);

    let requests = 0;
    return {
      page,
      close,
      captureRegions: async (regions) => {
        requests += 1;
        const id = `capture-${String(requests)}`;
        child.stdin.write(`${JSON.stringify({ id, regions })}\n`);
        const line = await waitForValue({
          read: () => {
            failIfExited();
            return stdout
              .split("\n")
              .slice(0, -1)
              .find((row) => row.includes(`"id":"${id}"`));
          },
          isReady: (row) => row !== undefined,
          label: `Electron frame ${id} for ${String(regions.length)} regions`,
          describe: () => stderr,
          timeoutMs: 5_000,
        });
        const result: unknown = JSON.parse(line ?? "null");
        if (
          typeof result !== "object" ||
          result === null ||
          !("hashes" in result) ||
          !Array.isArray(result.hashes) ||
          result.hashes.length !== regions.length ||
          !result.hashes.every((value: unknown) => typeof value === "string")
        ) {
          throw new Error(`Invalid Electron frame: ${String(line)}`);
        }
        return result.hashes;
      },
      setZoom: async (zoom) => {
        requests += 1;
        const id = `zoom-${String(requests)}`;
        child.stdin.write(`${JSON.stringify({ id, zoom })}\n`);
        await waitForValue({
          read: () => stdout,
          isReady: (output) => output.includes(`"id":"${id}"`),
          label: `Electron zoom acknowledgement for ${String(zoom)}`,
          describe: () => stderr,
          timeoutMs: ACKNOWLEDGEMENT_TIMEOUT_MS,
        });
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
