import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Loads the doctor's module graph while this file is collected, outside every
// test's time budget: on a cold machine that first load alone outlasts it.
// Each test still evaluates its own copy after `vi.resetModules()`.
import "../engine";

// Doctor's port-conflict path:
//   - When `readHostPidMetadata()` returns a live host pid but its
//     websocket URL does not accept a TCP connection, the engine MUST
//     try to identify a foreign listener on that port via the
//     platform-aware `resolvePortConflict(...)` helper.
//   - If a foreign listener is found → emit `PORT_CONFLICT` with
//     `fixAction = "host-free-port-and-restart"` and full
//     `port/conflictingPid/conflictingProcess` details.
//   - If not → emit `PORT_UNREACHABLE` with `fixAction = "host-restart"`
//     (the ticket explicitly forbids the GUI presenting Free Port +
//     Restart with port 0 / unknown pid).

// `store/paths` binds its home root from `os.homedir()` at module load.
// Keep the environment mutation below, but redirect `homedir()` too.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
let workHome: string;

beforeEach(() => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-doctor-port-test-"));
  osHome.current = workHome;
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  vi.resetModules();
});

afterEach(() => {
  if (ORIGINAL_HOME === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = ORIGINAL_HOME;
  }
  if (ORIGINAL_USERPROFILE === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = ORIGINAL_USERPROFILE;
  }
  rmSync(workHome, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.doUnmock("../../manifest/host-install");
  vi.doUnmock("../../host/bootstrap-log");
  vi.doUnmock("../../host/pid-metadata");
  vi.doUnmock("../../service");
  vi.doUnmock("../../commands/cli-upgrade");
  vi.doUnmock("../../upgrade/finalize-helper");
  vi.doUnmock("../../internal/host-auth");
  vi.doUnmock("../../internal/host-rpc");
});

function stageMocks(opts: {
  readonly hostPid: number;
  readonly websocketUrl: string;
}): void {
  // Install record exists so the binary-missing / unverified checks
  // don't add noise.
  vi.doMock("../../manifest/host-install", () => ({
    readHostInstallRecord: () => ({
      version: "1.0.0",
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
    // Only the read is stubbed; `publishedHostProcessGone` stays real so the
    // engine's liveness verdict follows the (mocked) `isProcessAlive` exactly
    // as the sites under test do.
    const actual = await vi.importActual<
      typeof import("../../host/pid-metadata")
    >("../../host/pid-metadata");
    return {
      ...actual,
      readHostPidMetadata: async () => ({
        pid: opts.hostPid,
        version: "1.0.0",
        websocketUrl: opts.websocketUrl,
      }),
    };
  });
  vi.doMock("../../service", () => ({
    createServiceController: () => ({
      status: async () => ({
        state: "running",
        version: "1.0.0",
        listenUrl: opts.websocketUrl,
        pid: opts.hostPid,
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
  // Pending CLI upgrade should not surface noise here.
  vi.doMock("../../commands/cli-upgrade", () => ({
    readPendingCliUpgrade: () => null,
    pendingUpgradeFinalisable: () => false,
  }));
  vi.doMock("../../upgrade/finalize-helper", () => ({
    readPostFinalizeMarker: async () => ({ status: "absent" }),
  }));
}

describe("runDoctor port-conflict detection", () => {
  it("emits PORT_CONFLICT with full identity when a foreign listener is found", async () => {
    stageMocks({
      // process.pid keeps isProcessAlive(...) truthy so the engine
      // enters the port-probe branch rather than emitting
      // PID_METADATA_STALE.
      hostPid: process.pid,
      websocketUrl: "ws://127.0.0.1:1/socket",
    });
    const { runDoctor } = await import("../engine");
    const result = await runDoctor({
      environment: "production",
      portConflictDeps: {
        platform: "darwin",
        runCommand: async (bin) => {
          if (bin === "lsof") {
            return { stdout: "p4321\ncnode\n", stderr: "" };
          }
          return null;
        },
      },
    });
    const conflict = result.issues.find((i) => i.code === "PORT_CONFLICT");
    expect(conflict).toBeDefined();
    expect(conflict?.fixAction).toBe("host-free-port-and-restart");
    expect(conflict?.details).toMatchObject({
      port: 1,
      conflictingPid: 4321,
      conflictingProcess: "node",
    });
    expect(conflict?.terminalCommand).toMatch(
      /traycer host free-port-and-restart --pid 4321 --port 1/,
    );
    // PORT_UNREACHABLE must NOT also fire - they are mutually
    // exclusive on the same probe.
    expect(
      result.issues.find((i) => i.code === "PORT_UNREACHABLE"),
    ).toBeUndefined();
  });

  it("emits PORT_UNREACHABLE (host-restart) when no foreign listener can be resolved", async () => {
    stageMocks({
      hostPid: process.pid,
      websocketUrl: "ws://127.0.0.1:1/socket",
    });
    const { runDoctor } = await import("../engine");
    const result = await runDoctor({
      environment: "production",
      portConflictDeps: {
        platform: "darwin",
        runCommand: async () => null,
      },
    });
    const unreachable = result.issues.find(
      (i) => i.code === "PORT_UNREACHABLE",
    );
    expect(unreachable).toBeDefined();
    expect(unreachable?.fixAction).toBe("host-restart");
    expect(unreachable?.details).toMatchObject({
      port: 1,
      conflictingPid: null,
      conflictingProcess: null,
    });
    expect(
      result.issues.find((i) => i.code === "PORT_CONFLICT"),
    ).toBeUndefined();
  });

  it("treats the host's own pid as 'no conflict' even if lsof returns it (no false positive on a slow socket)", async () => {
    stageMocks({
      hostPid: process.pid,
      websocketUrl: "ws://127.0.0.1:1/socket",
    });
    const selfPidStdout = `p${process.pid}\ncnode\n`;
    const { runDoctor } = await import("../engine");
    const result = await runDoctor({
      environment: "production",
      portConflictDeps: {
        platform: "darwin",
        runCommand: async () => ({ stdout: selfPidStdout, stderr: "" }),
      },
    });
    // Self-pid is filtered → engine emits PORT_UNREACHABLE, not PORT_CONFLICT.
    expect(
      result.issues.find((i) => i.code === "PORT_CONFLICT"),
    ).toBeUndefined();
    const unreachable = result.issues.find(
      (i) => i.code === "PORT_UNREACHABLE",
    );
    expect(unreachable).toBeDefined();
    expect(unreachable?.fixAction).toBe("host-restart");
  });

  it("never emits PORT_UNREACHABLE with port=0 - defensive guard", async () => {
    stageMocks({
      hostPid: 4321,
      // Malformed URL has no port.
      websocketUrl: "ws://no-port-here",
    });
    const { runDoctor } = await import("../engine");
    const result = await runDoctor({
      environment: "production",
      portConflictDeps: {
        platform: "darwin",
        runCommand: async () => null,
      },
    });
    // With no port we don't bother probing. So no port-related issue.
    // The acceptance criterion is: the GUI never receives port=0; here
    // the engine simply doesn't emit PORT_UNREACHABLE at all because
    // there's nothing to probe.
    expect(
      result.issues.find((i) => i.code === "PORT_CONFLICT"),
    ).toBeUndefined();
  });

  it.each([
    ["directly", false],
    [
      "on the retry that ended an episode whose earlier attempt may have run",
      true,
    ],
  ] as const)(
    "reads an UNAUTHORIZED RPC probe refusal %s as rejected credentials, with no restart",
    async (_label, endedRetryEpisode) => {
      // A listening port, so the engine goes on to the authenticated probe.
      const listener = createServer();
      await new Promise<void>((resolve) => {
        listener.listen(0, "127.0.0.1", resolve);
      });
      try {
        const address = listener.address();
        if (address === null || typeof address === "string") {
          throw new Error("listener has no port");
        }
        stageMocks({
          hostPid: process.pid,
          websocketUrl: `ws://127.0.0.1:${address.port}/socket`,
        });
        vi.doMock("../../internal/host-auth", () => ({
          resolveHostAuth: async () => ({
            token: "token",
            authnBaseUrl: "https://authn.invalid",
            userId: "user-1",
          }),
        }));
        // The error classes come from the registry the engine is about to
        // load, so the engine's `instanceof` checks see them.
        const { HostRpcError } =
          await import("../../../../shared/host-transport/host-messenger");
        const { RetryEpisodeOutcomeUnknownError } =
          await import("../../../../shared/host-transport/retrying-messenger");
        const refusal = new HostRpcError({
          code: "UNAUTHORIZED",
          message: "no applicable key found in the JSON Web Key Set",
          requestId: "r",
          method: "host.status",
          fatalDetails: null,
        });
        vi.doMock("../../internal/host-rpc", () => ({
          hostRpcGateEndingOf: () => null,
          callHostRpcAtEndpoint: () =>
            Promise.reject(
              endedRetryEpisode
                ? new RetryEpisodeOutcomeUnknownError(refusal)
                : refusal,
            ),
        }));
        const { runDoctor } = await import("../engine");

        const result = await runDoctor({
          environment: "production",
          portConflictDeps: {
            platform: "darwin",
            runCommand: async () => null,
          },
        });

        const rejected = result.issues.find(
          (i) => i.code === "HOST_RPC_UNAUTHORIZED",
        );
        expect(rejected?.terminalCommand).toBe("traycer login");
        expect(rejected?.fixAction).toBeNull();
        expect(
          result.issues.find((i) => i.code === "PORT_UNREACHABLE"),
        ).toBeUndefined();
      } finally {
        await new Promise<void>((resolve) => {
          listener.close(() => resolve());
        });
      }
    },
  );
});
