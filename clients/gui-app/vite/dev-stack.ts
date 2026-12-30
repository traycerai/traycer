/**
 * The local dev stack as a shell's Vite config reads it: the addresses the
 * launcher exports (`make dev-gui-app` in the internal repository) and the
 * stack's own dev host. Development only; a shipped build reads none of it.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Connect, Plugin } from "vite";
import {
  DEV_AUTHN_BASE_URL_ENV,
  DEV_CLOUD_UI_BASE_URL_ENV,
  DEV_RELAY_BASE_URL_ENV,
  DEV_SERVER_BASE_URL_ENV,
  devRelayBaseUrlFromEnv,
} from "../../shared/platform/dev-backend-urls";
import type { DevHost } from "../../shared/platform/dev-host";
import { sanitizeDevDesktopSlot } from "../../shared/platform/dev-desktop-slot";
import { RELAY_BASE_URL } from "./shipped-backends";

// Dev-server endpoint that re-reads the host's pid.json on every request. The
// baked define config only captures the host port as of Vite startup; the dev
// host allocates a fresh port each stack restart and often comes up AFTER
// Vite has read the previous run's file, so the client must be able to ask
// for the current address at runtime.
const DEV_HOST_PATH = "/__traycer/dev-host";

interface DevStack {
  readonly authnBaseUrl: string;
  readonly serverBaseUrl: string;
  readonly signInUrl: string;
  readonly relayBaseUrl: string;
  /** Labelled with the stack's slot. */
  readonly devHost: DevHost;
}

interface DevHostPid {
  readonly hostId: string;
  readonly version: string;
  readonly websocketUrl: string;
}

function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`${name} is required for the GUI App dev server`);
  }
  return value.trim();
}

function parseHttpBaseUrl(name: string, raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must use http or https`);
  }
  return url.origin;
}

function devHostPidPath(slot: string): string {
  return join(homedir(), ".traycer", "host", "dev-runs", slot, "pid.json");
}

async function readDevHost(slot: string): Promise<DevHostPid> {
  const pidPath = devHostPidPath(slot);
  const deadline = Date.now() + 30_000;
  let raw: string | null = null;
  while (raw === null && Date.now() < deadline) {
    try {
      raw = readFileSync(pidPath, "utf8");
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    }
  }
  if (raw === null) {
    throw new Error(`Timed out waiting for host metadata at ${pidPath}`);
  }
  return parseDevHostPid(raw, pidPath);
}

function parseDevHostPid(raw: string, pidPath: string): DevHostPid {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object") {
    throw new Error(`Invalid host metadata at ${pidPath}`);
  }
  const record = parsed as Record<string, unknown>;
  const hostId = record.hostId;
  const version = record.version;
  const websocketUrl = record.websocketUrl;
  if (
    typeof hostId !== "string" ||
    hostId.length === 0 ||
    typeof version !== "string" ||
    version.length === 0 ||
    typeof websocketUrl !== "string" ||
    websocketUrl.length === 0
  ) {
    throw new Error(`Incomplete host metadata at ${pidPath}`);
  }
  const parsedWebsocketUrl = new URL(websocketUrl);
  if (
    parsedWebsocketUrl.protocol !== "ws:" &&
    parsedWebsocketUrl.protocol !== "wss:"
  ) {
    throw new Error(`Host metadata at ${pidPath} has a non-WebSocket URL`);
  }
  return { hostId, version, websocketUrl };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function devHostMiddleware(slot: string): Connect.SimpleHandleFunction {
  return (_request, response) => {
    const pidPath = devHostPidPath(slot);
    let host: DevHostPid;
    try {
      host = parseDevHostPid(readFileSync(pidPath, "utf8"), pidPath);
    } catch {
      response.statusCode = 503;
      response.end();
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(host));
  };
}

export function devHostEndpoint(slot: string): Plugin {
  const middleware = devHostMiddleware(slot);
  return {
    name: "traycer-dev-host-endpoint",
    configureServer(server) {
      server.middlewares.use(DEV_HOST_PATH, middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(DEV_HOST_PATH, middleware);
    },
  };
}

/** The port the launcher allocated for this shell's server. */
export function devStackPort(env: NodeJS.ProcessEnv): number {
  const port = Number.parseInt(requiredEnv(env, "PORT"), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be a valid TCP port");
  }
  return port;
}

export async function readDevStack(env: NodeJS.ProcessEnv): Promise<DevStack> {
  const slot = sanitizeDevDesktopSlot(requiredEnv(env, "DEV_DESKTOP_SLOT"));
  if (slot.length === 0) {
    throw new Error("DEV_DESKTOP_SLOT must contain a usable slot name");
  }
  const authnBaseUrl = parseHttpBaseUrl(
    DEV_AUTHN_BASE_URL_ENV,
    requiredEnv(env, DEV_AUTHN_BASE_URL_ENV),
  );
  const cloudUiBaseUrl = parseHttpBaseUrl(
    DEV_CLOUD_UI_BASE_URL_ENV,
    requiredEnv(env, DEV_CLOUD_UI_BASE_URL_ENV),
  );
  // Not required, unlike the two above: only the sandbox surfaces read it.
  // The dev run sets it to its own traycer-server (`ports.server` in
  // `run.json`); outside a run it falls back to the host's own dev default
  // (`traycer-host/src/config.ts`).
  const serverBaseUrlRaw = env[DEV_SERVER_BASE_URL_ENV];
  const serverBaseUrl = parseHttpBaseUrl(
    DEV_SERVER_BASE_URL_ENV,
    serverBaseUrlRaw === undefined || serverBaseUrlRaw.trim().length === 0
      ? "http://localhost:5010"
      : serverBaseUrlRaw,
  );
  const host = await readDevHost(slot);
  return {
    authnBaseUrl,
    serverBaseUrl,
    signInUrl: new URL("/sign-in", cloudUiBaseUrl).toString(),
    // Same dev-gated posture as the desktop's `config.ts`: the shipped relay
    // endpoint unless this run exports its own. This config only ever builds
    // in dev, so the environment argument is fixed.
    relayBaseUrl: devRelayBaseUrlFromEnv(
      "dev",
      DEV_RELAY_BASE_URL_ENV,
      RELAY_BASE_URL,
      env,
    ),
    devHost: {
      devHostPath: DEV_HOST_PATH,
      host: {
        hostId: host.hostId,
        label: slot,
        // `local`, not `remote`: this entry IS a 127.0.0.1 host the browser
        // dials directly on its own `websocketUrl`, which is what `local` means
        // (`host-client/host-directory.ts`). `remote` denotes the relay path -
        // an authn-minted attach grant plus a Noise-NK handshake against the
        // host's registry-published public key - and never dials this URL, so a
        // local address behind `remote` has no transport to build.
        kind: "local",
        websocketUrl: host.websocketUrl,
        version: host.version,
        status: "available",
      },
    },
  };
}
