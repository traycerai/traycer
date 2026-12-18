import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalGrantRpcSocket } from "../../../../shared/host-transport/__tests__/local-team-grant-test-support";
import type { IWebSocketFactory } from "../../../../shared/host-transport/ws-factory";
// Loads the doctor's module graph while this file is collected, outside every
// test's time budget: on a cold machine that first load alone outlasts it.
// Each test still evaluates its own copy after `vi.resetModules()`.
import "../engine";

// `traycer doctor` on a managed machine (a sandbox) asks the host for
// `host.status` through the managed door. A status check the host never
// answered is an error to try again, not an unconfirmed account.

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
const VERSION = "1.2.0";
const HOST_ID = "host-1";
const LATE_ANSWER =
  "The host is taking longer than expected to answer. Try again in a moment.";
const DROPPED_ANSWER =
  "The host's status could not be read. Try again in a moment.";

let workHome: string;
let server: Server;
const listenerSockets: Socket[] = [];
let port = 0;

/**
 * A managed door that acks every open and never answers a request, or, when
 * `dropAfterRequest` is set, closes the connection once a request arrives.
 */
class SilentDoorSocket extends LocalGrantRpcSocket {
  constructor() {
    super();
    queueMicrotask(() => this.fireOpen());
  }

  override send(data: string): void {
    super.send(data);
    const frame = this.sent[this.sent.length - 1];
    if (frame?.kind === "request" && dropAfterRequest) {
      queueMicrotask(() =>
        this.onclose?.({
          code: 1006,
          reason: "connection lost",
          wasClean: false,
        }),
      );
      return;
    }
    if (frame?.kind !== "open") return;
    const { manifest, optionalManifest } = frame;
    queueMicrotask(() =>
      this.fireMessage({
        kind: "openAck",
        manifest,
        optionalManifest,
        capabilities: [],
      }),
    );
  }
}

let doorSockets: SilentDoorSocket[];
let dropAfterRequest = false;

beforeEach(async () => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-doctor-managed-status-"));
  osHome.current = workHome;
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  vi.resetModules();
  doorSockets = [];
  dropAfterRequest = false;
  server = createServer((socket) => {
    listenerSockets.push(socket);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  port = typeof address === "object" && address !== null ? address.port : 0;
});

afterEach(async () => {
  vi.useRealTimers();
  for (const socket of listenerSockets.splice(0)) socket.destroy();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  if (ORIGINAL_HOME === undefined) delete process.env.HOME;
  else process.env.HOME = ORIGINAL_HOME;
  if (ORIGINAL_USERPROFILE === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = ORIGINAL_USERPROFILE;
  rmSync(workHome, { recursive: true, force: true });
  vi.restoreAllMocks();
  for (const module of [
    "../../manifest/host-install",
    "../../host/bootstrap-log",
    "../../host/pid-metadata",
    "../../service",
    "../../commands/cli-upgrade",
    "../../upgrade/finalize-helper",
    "../../internal/cli-websocket",
    "../../internal/managed-host-auth",
  ])
    vi.doUnmock(module);
});

/** Stages a running managed host whose door is `SilentDoorSocket`. */
function stageManagedHost(websocketUrl: string): void {
  vi.doMock("../../manifest/host-install", () => ({
    readHostInstallRecord: () => ({
      version: VERSION,
      installedAt: "2026-05-01T00:00:00Z",
      executablePath: process.execPath,
      source: { kind: "registry", value: "1.0.0" },
      archiveSha256: "deadbeef",
      signatureKeyId: "stub",
      sizeBytes: 1024,
    }),
  }));
  vi.doMock("../../host/bootstrap-log", () => ({
    readBootstrapMarkers: async () => [],
  }));
  vi.doMock("../../host/pid-metadata", async () => {
    const actual = await vi.importActual<
      typeof import("../../host/pid-metadata")
    >("../../host/pid-metadata");
    return {
      ...actual,
      readHostPidMetadata: async () => ({
        pid: process.pid,
        hostId: HOST_ID,
        version: VERSION,
        websocketUrl,
      }),
    };
  });
  vi.doMock("../../service", () => ({
    createServiceController: () => ({
      status: async () => ({
        state: "running",
        version: VERSION,
        listenUrl: websocketUrl,
        pid: process.pid,
      }),
      install: async () => undefined,
      uninstall: async () => undefined,
      start: async () => undefined,
      stop: async () => undefined,
      restart: async () => undefined,
    }),
    serviceLabelFor: (environment: "production" | "dev") => ({
      id: `ai.traycer.host.${environment}`,
    }),
  }));
  vi.doMock("../../commands/cli-upgrade", () => ({
    readPendingCliUpgrade: () => null,
    pendingUpgradeFinalisable: () => false,
  }));
  vi.doMock("../../upgrade/finalize-helper", () => ({
    readPostFinalizeMarker: async () => ({ status: "absent" }),
  }));
  vi.doMock("../../internal/managed-host-auth", async () => ({
    ...(await vi.importActual<
      typeof import("../../internal/managed-host-auth")
    >("../../internal/managed-host-auth")),
    currentCliAuthMode: () => "managed",
    isManagedCliAuth: () => true,
    isManagedSignIn: () => true,
    readManagedHostCredential: async () => ({
      token: "header.payload.signature",
      expiresAtMs: Date.now() + 3_600_000,
      identity: { kind: "user", id: "owner-1", label: "owner-1" },
      actorId: "owner-1",
    }),
  }));
  vi.doMock("../../internal/cli-websocket", () => {
    const factory: IWebSocketFactory = {
      create: () => {
        const socket = new SilentDoorSocket();
        doorSockets.push(socket);
        return socket;
      },
    };
    return { createCliWebSocketFactory: () => factory };
  });
}

function hostStatusFrames(): number {
  return doorSockets.reduce(
    (count, socket) =>
      count +
      socket.sent.filter(
        (frame) => frame.kind === "request" && frame.method === "host.status",
      ).length,
    0,
  );
}

describe("runDoctor on a managed machine whose host.status answer is late", () => {
  it("reports an error, not an unconfirmed account, when no answer arrives before the deadline", async () => {
    stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
    const { runDoctor } = await import("../engine");
    const { FRAME_TIMEOUT_MS } = await import("../../internal/host-rpc");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = runDoctor({
      environment: "production",
      portConflictDeps: { platform: "darwin", runCommand: async () => null },
    });
    await vi.waitFor(() => expect(hostStatusFrames()).toBe(1));
    await vi.advanceTimersByTimeAsync(FRAME_TIMEOUT_MS + 1);
    // The rest of the run needs no fake clock.
    vi.useRealTimers();
    const result = await pending;

    expect(
      result.issues.find((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
    ).toMatchObject({
      severity: "error",
      message: LATE_ANSWER,
      details: { rpcCode: "E_HOST_REQUEST_OUTCOME_UNKNOWN" },
    });
    expect(
      result.issues.some((issue) => issue.message.includes(DROPPED_ANSWER)),
    ).toBe(false);
    expect(hostStatusFrames()).toBe(1);
  });
});

describe("runDoctor on a managed machine whose host.status connection drops after the request", () => {
  it("reports an error saying the status could not be read, not that the host is slow", async () => {
    stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
    dropAfterRequest = true;
    const { runDoctor } = await import("../engine");

    const result = await runDoctor({
      environment: "production",
      portConflictDeps: { platform: "darwin", runCommand: async () => null },
    });

    expect(
      result.issues.find((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
    ).toMatchObject({
      severity: "error",
      message: DROPPED_ANSWER,
      details: { rpcCode: "E_HOST_REQUEST_OUTCOME_UNKNOWN" },
    });
    expect(
      result.issues.some((issue) => issue.message.includes(LATE_ANSWER)),
    ).toBe(false);
    expect(hostStatusFrames()).toBe(1);
  });
});
