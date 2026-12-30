/**
 * Shared plumbing for the native dev launchers (`dev-ios.ts`,
 * `dev-ios-device.ts`, `dev-android.ts`).
 *
 * Every loop does the same four things - resolve the slot, read that slot's
 * `run.json`, start the phone's own Vite server, and hand Capacitor a
 * live-reload target - and they differ only in how a device is named and what
 * has to happen before the WebView can reach the Mac. Keeping the common part
 * here means the loops cannot drift apart.
 *
 * This module never starts a stack: `make dev-gui-app` (or `make dev-desktop`)
 * in the internal repository owns that, and the launchers only consume it. The
 * stack's own `gui-app` server is the website's shell, not the phone's.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEV_AUTHN_BASE_URL_ENV,
  DEV_CLOUD_UI_BASE_URL_ENV,
  DEV_RELAY_BASE_URL_ENV,
  DEV_SERVER_BASE_URL_ENV,
} from "@traycer-clients/shared/platform/dev-backend-urls";
import { sanitizeDevDesktopSlot } from "@traycer-clients/shared/platform/dev-desktop-slot";

export interface DevRunUrls {
  readonly authnBaseUrl: string;
  readonly cloudUiBaseUrl: string;
  readonly serverBaseUrl: string;
  readonly relayBaseUrl: string;
  /** Where the launcher serves the phone's own bundle. */
  readonly mobileAppBaseUrl: URL;
}

export interface DevRun {
  readonly urls: DevRunUrls;
  /**
   * The loopback TCP ports recorded in `run.json`. The iOS Simulator shares
   * the Mac's loopback and ignores this; the Android emulator does not, and
   * tunnels each one back with `adb reverse`.
   *
   * NOT the live host RPC port - `run.json` only records the one that was
   * current when the stack came up. `readHostRpcPort` is the live source, and
   * has an ordering requirement this does not.
   */
  readonly ports: readonly number[];
}

export const mobileRoot = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
);

export function readFlag(args: readonly string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index === -1) return null;
  const value = args[index + 1];
  if (typeof value !== "string" || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

export function requiredValue(
  args: readonly string[],
  flag: string,
  envName: string,
): string {
  const value = readFlag(args, flag) ?? process.env[envName];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${flag} or ${envName} is required`);
  }
  return value.trim();
}

/** `--slot`/`DEV_DESKTOP_SLOT`, sanitized the same way the orchestrator does. */
export function requireSlot(args: readonly string[]): string {
  const slot = sanitizeDevDesktopSlot(
    requiredValue(args, "--slot", "DEV_DESKTOP_SLOT"),
  );
  if (slot.length === 0) {
    throw new Error("DEV_DESKTOP_SLOT must contain a usable slot name");
  }
  return slot;
}

function devRunDir(slot: string): string {
  return join(homedir(), ".traycer", "host", "dev-runs", slot);
}

function portOf(rawUrl: string): number | null {
  if (!URL.canParse(rawUrl)) return null;
  const port = Number.parseInt(new URL(rawUrl).port, 10);
  return Number.isInteger(port) ? port : null;
}

/**
 * The host's LIVE RPC port, read from `pid.json` rather than `run.json`: the
 * host reallocates it on every restart, and `run.json` records only the port
 * of the run that was current when the stack came up.
 *
 * CALL THIS AFTER `startPhoneVite`, never before. `vite.config.ts` awaits
 * `pid.json` for up to 30s before its server starts listening, so a server
 * that answers is proof the file exists - whereas at launcher startup it
 * routinely does not yet, and this would return `null` for a stack that is
 * merely still coming up.
 *
 * Best-effort by design: a missing or half-written file costs one tunnel, not
 * the whole loop. Callers must SAY SO when this returns `null`, because the
 * symptom otherwise is an app that paints and then silently never reaches a
 * host.
 */
export function readHostRpcPort(slot: string): number | null {
  const pidPath = join(devRunDir(slot), "pid.json");
  if (!existsSync(pidPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(pidPath, "utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const websocketUrl = (parsed as Record<string, unknown>).websocketUrl;
  if (typeof websocketUrl !== "string") return null;
  return portOf(websocketUrl);
}

export function readDevRun(slot: string): DevRun {
  const runMetadataPath = join(devRunDir(slot), "run.json");
  if (!existsSync(runMetadataPath)) {
    throw new Error(
      `No active GUI App dev run found for ${slot}; start make dev-gui-app in the internal repository`,
    );
  }
  const parsed: unknown = JSON.parse(readFileSync(runMetadataPath, "utf8"));
  if (parsed === null || typeof parsed !== "object") {
    throw new Error(`Invalid dev run metadata at ${runMetadataPath}`);
  }
  const metadata = parsed as Record<string, unknown>;
  const urls = metadata.urls;
  if (urls === null || typeof urls !== "object") {
    throw new Error(
      `Dev run ${slot} does not publish its URLs; restart make dev-gui-app`,
    );
  }
  const urlRecord = urls as Record<string, unknown>;
  const authnBaseUrl = urlRecord.authnBaseUrl;
  const cloudUiBaseUrl = urlRecord.cloudUiBaseUrl;
  const serverBaseUrl = urlRecord.traycerServerBaseUrl;
  const relayBaseUrl = urlRecord.relayBaseUrl;
  const mobileAppBaseUrl = urlRecord.mobileAppBaseUrl;
  if (
    typeof authnBaseUrl !== "string" ||
    typeof cloudUiBaseUrl !== "string" ||
    typeof serverBaseUrl !== "string" ||
    typeof relayBaseUrl !== "string" ||
    typeof mobileAppBaseUrl !== "string"
  ) {
    throw new Error(
      `Dev run ${slot} does not publish the phone's development URLs; restart make dev-gui-app`,
    );
  }
  const url = new URL(mobileAppBaseUrl);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.port.length === 0 ||
    url.pathname !== "/" ||
    url.search.length > 0 ||
    url.hash.length > 0
  ) {
    throw new Error(`Invalid mobile app URL in ${runMetadataPath}`);
  }

  const ports = new Set<number>();
  const publishedPorts = metadata.ports;
  if (publishedPorts !== null && typeof publishedPorts === "object") {
    for (const value of Object.values(
      publishedPorts as Record<string, unknown>,
    )) {
      if (typeof value === "number" && Number.isInteger(value)) {
        ports.add(value);
      }
    }
  }
  for (const rawUrl of [
    authnBaseUrl,
    cloudUiBaseUrl,
    serverBaseUrl,
    relayBaseUrl,
    mobileAppBaseUrl,
  ]) {
    const port = portOf(rawUrl);
    if (port !== null) ports.add(port);
  }

  return {
    urls: {
      authnBaseUrl,
      cloudUiBaseUrl,
      serverBaseUrl,
      relayBaseUrl,
      mobileAppBaseUrl: url,
    },
    ports: [...ports].sort((left, right) => left - right),
  };
}

/** The environment `vite.config.ts` reads for a dev build of this run. */
export function phoneViteEnv(
  slot: string,
  urls: DevRunUrls,
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DEV_DESKTOP_SLOT: slot,
    PORT: urls.mobileAppBaseUrl.port,
    [DEV_AUTHN_BASE_URL_ENV]: urls.authnBaseUrl,
    [DEV_CLOUD_UI_BASE_URL_ENV]: urls.cloudUiBaseUrl,
    [DEV_SERVER_BASE_URL_ENV]: urls.serverBaseUrl,
    [DEV_RELAY_BASE_URL_ENV]: urls.relayBaseUrl,
  };
}

/** Bakes `dist/web`, which `cap run` copies into the native project. */
export function buildWebAssets(env: NodeJS.ProcessEnv): void {
  const build = spawnSync("bun", ["run", "build:web"], {
    cwd: mobileRoot,
    env,
    stdio: "inherit",
  });
  if (build.error !== undefined) throw build.error;
  if (build.status !== 0) {
    throw new Error(`web build failed with exit ${build.status}`);
  }
}

export function ensureWebAssets(env: NodeJS.ProcessEnv): void {
  if (existsSync(join(mobileRoot, "dist", "web", "index.html"))) return;
  console.log("[mobile] building initial local web assets for Capacitor");
  buildWebAssets(env);
}

async function waitForServer(url: URL): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const ready = await fetch(url, {
      signal: AbortSignal.timeout(1_000),
    })
      .then((response) => response.ok)
      .catch(() => false);
    if (ready) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error(
    `The phone's dev server did not become ready at ${url.origin}`,
  );
}

/**
 * Starts the phone's own Vite server and resolves once it answers. The app
 * loads everything from it, so the launcher ends when it does, and stops it on
 * the way out.
 */
export async function startPhoneVite(
  env: NodeJS.ProcessEnv,
  url: URL,
): Promise<void> {
  const vite = spawn("bun", ["x", "vite", "--config", "vite.config.ts"], {
    cwd: mobileRoot,
    env,
    stdio: "inherit",
  });
  vite.once("error", (error: Error) => {
    // `spawn` reports an unspawnable binary here, not by throwing: without a
    // listener Node raises it as an uncaught exception and the lane dies with a
    // stack trace instead of the one line that says what to install.
    console.error(`[mobile] could not start vite: ${error.message}`);
    process.exit(1);
  });
  vite.once("exit", (code) => {
    process.exit(code ?? 1);
  });
  const stop = () => {
    vite.kill("SIGINT");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.once("exit", stop);
  await waitForServer(url);
}

/**
 * Hands the platform to Capacitor with live reload pointed at the phone's Vite
 * server. Without a `target` Capacitor lists the devices and asks. A failed
 * run ends the launcher with its exit code.
 */
export async function runCapacitorLiveReload(
  platform: "ios" | "android",
  target: string | null,
  env: NodeJS.ProcessEnv,
  mobileAppBaseUrl: URL,
): Promise<void> {
  const capacitor = spawn(
    "bun",
    [
      "x",
      "cap",
      "run",
      platform,
      ...(target === null ? [] : ["--target", target]),
      "--live-reload",
      "--host",
      mobileAppBaseUrl.hostname,
      "--port",
      mobileAppBaseUrl.port,
    ],
    { cwd: mobileRoot, env, stdio: "inherit" },
  );
  const exitCode = await new Promise<number>((resolveExit, rejectExit) => {
    capacitor.once("error", rejectExit);
    capacitor.once("exit", (code) => resolveExit(code ?? 1));
  });
  if (exitCode !== 0) process.exit(exitCode);
}

/** Holds the launcher open until Ctrl-C: the app loads from its Vite server. */
export async function keepServing(): Promise<never> {
  console.log("[mobile] connected to this server; leave this running.");
  return new Promise<never>(() => undefined);
}
