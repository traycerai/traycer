import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  ClientFrame,
  FatalErrorDetails,
  HostFrame,
} from "@traycer/protocol/framework/ws-protocol";
import type { ResponseOfMethod } from "../../../../shared/host-transport/host-messenger";
import { LocalGrantRpcSocket } from "../../../../shared/host-transport/__tests__/local-team-grant-test-support";
import type { DoctorResult } from "../issues";
import type { IWebSocketFactory } from "../../../../shared/host-transport/ws-factory";
// Loads the doctor's module graph while this file is collected, outside every
// test's time budget: on a cold machine that first load alone outlasts it.
// Each test still evaluates its own copy after `vi.resetModules()`.
import "../engine";
import "@traycer/protocol/host/registry";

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
const ACCOUNT_SENTENCE = "Could not confirm this machine's Traycer account";
const DROPPED_ANSWER =
  "The host's status could not be read. Try again in a moment.";

type HostStatusResponse = ResponseOfMethod<HostRpcRegistry, "host.status">;

const READY_STATUS: HostStatusResponse = {
  ready: true,
  hostVersion: VERSION,
  protocolVersion: { major: 1, minor: 2 },
  busy: false,
  busySessionCount: null,
  updateProgress: null,
  busyBreakdown: null,
  updateOperation: null,
  updateTransaction: null,
  storeFormats: null,
  install: null,
  processMemory: null,
  crossHostMessaging: null,
  sessions: null,
  updatesExternallyManaged: null,
  previousExit: null,
  recordsHub: false,
};

let workHome: string;
let server: Server;
const listenerSockets: Socket[] = [];
let port = 0;

type RequestFrame = Extract<ClientFrame, { kind: "request" }>;

/**
 * A managed door that acks every open and never answers a request, or, when
 * `dropAfterRequest` is set, closes the connection once a request arrives.
 * When `answerRequest` is set it answers a request with that frame instead,
 * when `errorAfterOpen` is set it errors the connection after the open
 * frame, before any `openAck`, and while `openRefusalsLeft` is above zero it
 * answers an open with the `openRefusal` fatal instead of an `openAck`. While `refusalsLeft` is above zero it instead answers a request with a
 * retryable fatal, and once it reaches zero it answers with `READY_STATUS`.
 */
class SilentDoorSocket extends LocalGrantRpcSocket {
  constructor() {
    super();
    queueMicrotask(() => this.fireOpen());
  }

  override send(data: string): void {
    super.send(data);
    const frame = this.sent[this.sent.length - 1];
    if (frame?.kind === "request" && answerRequest !== null) {
      const answer = answerRequest(frame);
      queueMicrotask(() => this.fireMessage(answer));
      return;
    }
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
    if (frame?.kind === "request" && refusalsLeft !== null) {
      const { requestId, method, schemaVersion } = frame;
      if (refusalsLeft > 0) {
        refusalsLeft -= 1;
        queueMicrotask(() =>
          this.fireMessage({
            kind: "fatalError",
            details: {
              code: "RPC_ERROR",
              reason: "Host is starting",
              incompatibleMethods: null,
              upgradeGuidance: null,
              retryable: true,
            },
          }),
        );
      } else {
        queueMicrotask(() =>
          this.fireMessage({
            kind: "response",
            requestId,
            method,
            schemaVersion,
            result: READY_STATUS,
            error: null,
          }),
        );
      }
      return;
    }
    if (frame?.kind !== "open") return;
    noteOpen();
    if (openRefusal !== null && openRefusalsLeft > 0) {
      const details = openRefusal;
      openRefusalsLeft -= 1;
      queueMicrotask(() => this.fireMessage({ kind: "fatalError", details }));
      return;
    }
    if (errorAfterOpen) {
      queueMicrotask(() => this.onerror?.({ message: "connection failed" }));
      return;
    }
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
let errorAfterOpen = false;
let openRefusal: FatalErrorDetails | null = null;
let openRefusalsLeft = 0;
let answerRequest: ((request: RequestFrame) => HostFrame) | null = null;
// Counts across sockets, because every retry dials a new one. Infinity means
// the door refuses every request; null means it never answers.
let refusalsLeft: number | null = null;
// Open frames the door has received across sockets, and who waits for a count.
let opensSeen = 0;
let openWaiters: ReadonlyArray<{
  readonly count: number;
  readonly resolve: () => void;
}> = [];

/** Records an open frame and wakes whoever waits for that many. */
function noteOpen(): void {
  opensSeen += 1;
  const due = openWaiters.filter((waiter) => waiter.count <= opensSeen);
  openWaiters = openWaiters.filter((waiter) => waiter.count > opensSeen);
  for (const waiter of due) waiter.resolve();
}

/** Resolves once the door has received `count` open frames. */
function opened(count: number): Promise<void> {
  if (opensSeen >= count) return Promise.resolve();
  return new Promise((resolve) => {
    openWaiters = [...openWaiters, { count, resolve }];
  });
}

beforeEach(async () => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-doctor-managed-status-"));
  osHome.current = workHome;
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  vi.resetModules();
  // The first call loads it, and fake time would run on while it does.
  await (await import("../../internal/host-contract")).loadHostContract();
  doorSockets = [];
  dropAfterRequest = false;
  errorAfterOpen = false;
  openRefusal = null;
  openRefusalsLeft = 0;
  answerRequest = null;
  refusalsLeft = null;
  opensSeen = 0;
  openWaiters = [];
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

function openFrames(): number {
  return doorSockets.reduce(
    (count, socket) =>
      count + socket.sent.filter((frame) => frame.kind === "open").length,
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

/**
 * Runs the doctor through `tries` status probes. Once the door has the open
 * of a try, the fake clock moves past that try's "not ready yet" wait; nothing
 * after the last try waits on the clock, so the run then ends on the real one.
 */
async function runDoctorOnFakeClock(tries: number): Promise<DoctorResult> {
  const { runDoctor } = await import("../engine");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const pending = runDoctor({
    environment: "production",
    portConflictDeps: { platform: "darwin", runCommand: async () => null },
  });
  const ended = pending.then(
    () => true,
    () => true,
  );
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    // A run that tries fewer times ends first; its count assertion says so.
    const done = await Promise.race([opened(attempt).then(() => false), ended]);
    if (done) break;
    await vi.advanceTimersByTimeAsync(500);
  }
  vi.useRealTimers();
  return pending;
}

describe("runDoctor on a managed machine whose host keeps answering not yet", () => {
  it("reports an error saying the status could not be read once the ten tries are spent", async () => {
    stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
    refusalsLeft = Infinity;

    const result = await runDoctorOnFakeClock(10);

    expect(
      result.issues.find((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
    ).toMatchObject({
      severity: "error",
      message: DROPPED_ANSWER,
      details: { rpcCode: "RPC_ERROR" },
    });
    expectNoAccountOrLateSentence(result);
    expect(hostStatusFrames()).toBe(10);
  });

  it("reports nothing when one refusal is followed by an answer", async () => {
    stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
    refusalsLeft = 1;

    const result = await runDoctorOnFakeClock(2);

    expect(
      result.issues.some((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
    ).toBe(false);
    for (const sentence of [
      "Could not confirm this machine's Traycer account",
      LATE_ANSWER,
      DROPPED_ANSWER,
    ])
      expect(
        result.issues.some((issue) => issue.message.includes(sentence)),
      ).toBe(false);
    expect(hostStatusFrames()).toBe(2);
  });
});

describe("runDoctor on a managed machine whose host fails the host.status request itself", () => {
  const failures: ReadonlyArray<{
    readonly name: string;
    readonly answer: (request: RequestFrame) => HostFrame;
    readonly rpcCode: string;
  }> = [
    {
      name: "a fatal error the host does not mark retryable",
      answer: () => ({
        kind: "fatalError",
        details: {
          code: "RPC_ERROR",
          reason: "Host failed the request",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
        },
      }),
      rpcCode: "RPC_ERROR",
    },
    {
      name: "an error answer of its own",
      answer: ({ requestId, method, schemaVersion }) => ({
        kind: "response",
        requestId,
        method,
        schemaVersion,
        result: null,
        error: { code: "RPC_ERROR", message: "Host failed the request" },
      }),
      rpcCode: "RPC_ERROR",
    },
    {
      name: "its attestation that it timed out waiting for the request",
      answer: () => ({
        kind: "fatalError",
        details: {
          code: "RPC_REQUEST_TIMEOUT",
          reason: "Timed out waiting for 'request' frame after openAck",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
        },
      }),
      rpcCode: "E_HOST_UNREACHABLE",
    },
    {
      name: "the managed door's refusal of the method",
      answer: ({ requestId, method, schemaVersion }) => ({
        kind: "response",
        requestId,
        method,
        schemaVersion,
        result: null,
        error: {
          code: "MANAGED_NOT_AVAILABLE",
          message: "This command is not available on a managed machine",
        },
      }),
      rpcCode: "E_AUTH_REJECTED",
    },
  ];

  it.each(failures)(
    "reports an error saying the status could not be read after $name",
    async ({ answer, rpcCode }) => {
      stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
      answerRequest = answer;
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
        details: { rpcCode },
      });
      for (const sentence of [ACCOUNT_SENTENCE, LATE_ANSWER])
        expect(
          result.issues.some((issue) => issue.message.includes(sentence)),
        ).toBe(false);
      expect(hostStatusFrames()).toBe(1);
    },
  );

  it("keeps the error's own words when the door fails before any request is written", async () => {
    stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
    errorAfterOpen = true;
    const { runDoctor } = await import("../engine");

    const result = await runDoctor({
      environment: "production",
      portConflictDeps: { platform: "darwin", runCommand: async () => null },
    });

    expect(
      result.issues.find((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
    ).toMatchObject({
      severity: "error",
      message: `${ACCOUNT_SENTENCE}. Try again.`,
    });
    expect(hostStatusFrames()).toBe(0);
  });
});

const SHUTDOWN_CODES = ["HOST_RESTARTING", "HOST_SHUTTING_DOWN"] as const;

function expectNoAccountOrLateSentence(result: DoctorResult): void {
  for (const sentence of [ACCOUNT_SENTENCE, LATE_ANSWER])
    expect(
      result.issues.some((issue) => issue.message.includes(sentence)),
    ).toBe(false);
}

describe("runDoctor on a managed machine whose host is restarting or stopping", () => {
  it.each(SHUTDOWN_CODES)(
    "retries the ten tries and reports an error saying the status could not be read when each host.status answer is %s",
    async (code) => {
      stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
      answerRequest = ({ requestId, method, schemaVersion }) => ({
        kind: "response",
        requestId,
        method,
        schemaVersion,
        result: null,
        error: { code, message: "Host is restarting", retryable: true },
      });

      const result = await runDoctorOnFakeClock(10);

      expect(
        result.issues.find((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
      ).toMatchObject({
        severity: "error",
        message: DROPPED_ANSWER,
        details: { rpcCode: "E_HOST_UNREACHABLE" },
      });
      expectNoAccountOrLateSentence(result);
      expect(hostStatusFrames()).toBe(10);
    },
  );

  it.each(SHUTDOWN_CODES)(
    "retries the ten tries and reports an error saying the status could not be read when each open is refused with %s",
    async (code) => {
      stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
      openRefusal = {
        code,
        reason: "Host is restarting",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
      };
      openRefusalsLeft = Infinity;

      const result = await runDoctorOnFakeClock(10);

      expect(
        result.issues.find((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
      ).toMatchObject({
        severity: "error",
        message: DROPPED_ANSWER,
        details: { rpcCode: "E_HOST_UNREACHABLE" },
      });
      expectNoAccountOrLateSentence(result);
      expect(hostStatusFrames()).toBe(0);
      expect(openFrames()).toBe(10);
    },
  );

  it("asks again when one open is refused with HOST_RESTARTING and the next is answered", async () => {
    stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
    openRefusal = {
      code: "HOST_RESTARTING",
      reason: "Host is restarting",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
    };
    openRefusalsLeft = 1;
    answerRequest = ({ requestId, method, schemaVersion }) => ({
      kind: "response",
      requestId,
      method,
      schemaVersion,
      result: READY_STATUS,
      error: null,
    });

    const result = await runDoctorOnFakeClock(2);

    expect(
      result.issues.some((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
    ).toBe(false);
    for (const sentence of [ACCOUNT_SENTENCE, LATE_ANSWER, DROPPED_ANSWER])
      expect(
        result.issues.some((issue) => issue.message.includes(sentence)),
      ).toBe(false);
    expect(openFrames()).toBe(2);
    expect(hostStatusFrames()).toBe(1);
  });

  it("keeps the error's own words when the open is refused with another retryable fatal", async () => {
    stageManagedHost(`ws://127.0.0.1:${port}/rpc`);
    openRefusal = {
      code: "RPC_ERROR",
      reason: "Not now",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
    };
    openRefusalsLeft = Infinity;
    const { runDoctor } = await import("../engine");

    const result = await runDoctor({
      environment: "production",
      portConflictDeps: { platform: "darwin", runCommand: async () => null },
    });

    expect(
      result.issues.find((issue) => issue.code === "HOST_RPC_UNVERIFIED"),
    ).toMatchObject({
      severity: "error",
      message: `${ACCOUNT_SENTENCE}. Try again.`,
    });
    expect(openFrames()).toBe(1);
    expect(hostStatusFrames()).toBe(0);
  });
});
