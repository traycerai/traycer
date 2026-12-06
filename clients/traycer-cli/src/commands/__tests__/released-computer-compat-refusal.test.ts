import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  checkCompatibility,
  connectionManifestSchema,
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import type { ConnectionManifest } from "@traycer/protocol/framework/ws-protocol";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { isJsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  encodeManagedCliOpen,
  MANAGED_CLI_AUTH_PATH,
  MANAGED_CLI_HOST_HEADER,
  readManagedCliOpen,
} from "@traycer/protocol/host/managed-cli-auth";
import { releasedCliFloorManifests } from "../../../../../protocol/src/host/__tests__/__fixtures__/released-cli-floor-manifests";
import {
  ANSWERS_AT_ONCE,
  STORED_SIGN_IN,
  openWorld,
  type HomeRef,
  type World,
} from "./expired-host-token-harness";
import { UnaryDoor } from "./expired-host-token-unary-door";
import { liveUnary } from "./expired-host-token-seams";
import {
  callHostRpc,
  callHostUpdateRpcAtEndpoint,
  resolveEndpoint,
} from "../../internal/host-rpc";
import { HostRpcError } from "../../../../shared/host-transport/host-messenger";
import { HOST_UPDATE_COMPATIBILITY_HINT } from "../../host/compat-recovery";
import { routeIncompatibleRecovery } from "../../doctor/engine";
import { createCliCredentialsStore } from "../../store/credentials-store";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { buildAgentListCommand } from "../agent-list";
import { requireCooperativeShutdown } from "../../service/platforms/required-cooperative-stop";
import {
  requestCooperativeShutdown,
  requestStrictCooperativeShutdown,
} from "../../service/platforms/desktop-agent-shutdown";
import {
  GUARDED_HOST_STOP_CAPABILITY,
  withGuardedHostStop,
} from "../../service/guarded-host-stop";
import { runHostUpdate, type HostUpdateRunArgs } from "../../host/update-run";
import {
  hostHomeDir,
  hostInstallDir,
  hostPidMetadataPath,
  hostStagedDir,
} from "../../store/paths";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  readHostStagedRecord,
  writeHostStagedRecordAt,
} from "../../manifest/host-staged";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { readUpdateAttemptRecord } from "@traycer-clients/shared/host-update";
import { readHostPidMetadata } from "../../host/pid-metadata";
import { config } from "../../config";
import type { Environment } from "../../runner/environment";

const home = vi.hoisted((): HomeRef => ({ path: null }));
const computer = vi.hoisted(() => ({
  version: "1.5.4",
  live: true,
  busy: false,
  startIdentity: "linux:fixture-boot 44",
  relaunch: vi.fn<() => Promise<void>>(),
}));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    hostHomeDir: (environment: Parameters<typeof actual.hostHomeDir>[0]) => {
      const directory = actual.hostHomeDir(environment);
      if (home.path === null || !directory.startsWith(home.path + sep)) {
        throw new Error("the update fixture must use its temporary host home");
      }
      return directory;
    },
  };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => home.path ?? actual.homedir(),
    userInfo: () => {
      const info = actual.userInfo();
      return { ...info, homedir: home.path ?? info.homedir };
    },
  };
});
vi.mock(
  "@traycer-clients/shared/auth/host-token-file",
  async (importOriginal) =>
    (await import("./expired-host-token-seams")).hostTokenFileModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/auth/host-token-file")
      >(),
    ),
);
vi.mock("../../internal/cli-host-tokens", async (importOriginal) =>
  (await import("./expired-host-token-seams")).cliHostTokensModule(
    await importOriginal<typeof import("../../internal/cli-host-tokens")>(),
  ),
);
vi.mock("../../logger", async () =>
  (await import("./expired-host-token-seams")).loggerModule(),
);
vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const seam = (await import("./expired-host-token-seams")).pidMetadataModule(
    await importOriginal<typeof import("../../host/pid-metadata")>(),
  );
  const metadata = async () => ({
    ...(await seam.readHostPidMetadata()),
    version: computer.version,
    processStartIdentity: computer.startIdentity,
    processStartIdentityRead: "present",
  });
  return {
    ...seam,
    readHostPidMetadata: metadata,
    publishedHostProcessGone: () => !computer.live,
    readHostPidMetadataEvidence: async () => ({
      kind: "read",
      metadata: await metadata(),
    }),
  };
});
vi.mock("../../store/process-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/process-identity")>()),
  verifyProcessIdentityAsync: async ({ pid }: { readonly pid: number }) =>
    pid === process.pid && computer.live ? "alive-same" : "dead",
  getPublishedProcessIdentityVerdict: async (
    pid: number,
    stamp: string | null,
  ) =>
    pid !== process.pid || stamp !== computer.startIdentity
      ? "mismatch"
      : computer.live
        ? "current"
        : "dead",
}));
vi.mock("../../service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service")>()),
  createServiceController: () => ({
    status: async () => ({ state: "running" }),
    relaunchRegistration: async () => ({ kind: "registered" }),
    hostStartAdoptionLabel: async (label: { readonly id: string }) => label.id,
    stopForRestart: async (
      label: import("../../service").ServiceLabel,
      options: import("../../service").StopServiceOptions,
    ) => {
      if (options.force || options.shutdownMode !== "require-cooperative") {
        throw new Error("expected the cooperative stop");
      }
      const stopped = await requireCooperativeShutdown(
        label.environment,
        "restart",
        options,
      );
      return {
        forcedRecycle: false,
        cooperativeExit: stopped === "stopped",
        shutdownMode: options.shutdownMode,
      };
    },
    relaunchAfterRestart: () => computer.relaunch(),
  }),
}));
vi.mock("../../host/update-service-unstartable", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../host/update-service-unstartable")
  >()),
  refuseUpdateOverUnstartableService: async () => null,
}));
vi.mock("../../host/update-origin-binding", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../host/update-origin-binding")
  >()),
  // The fixture owns the service registration. The strict stop still checks
  // the published process before the exchange and again before commit.
  checkUpdateOrigin: async () => "eligible",
}));
vi.mock(
  "@traycer-clients/shared/host-client/host-activity-probe",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-activity-probe")
    >()),
    // The host can still admit work after the preflight. Its claim decides.
    probeHostActivityBusy: async () => false,
  }),
);
vi.mock("../../internal/sign-in-environments", async (importOriginal) =>
  (await import("./expired-host-token-seams")).signInEnvironmentsModule(
    await importOriginal<
      typeof import("../../internal/sign-in-environments")
    >(),
  ),
);
vi.mock(
  "@traycer-clients/shared/host-client/host-ownership",
  async (importOriginal) =>
    (await import("./expired-host-token-seams")).hostOwnershipModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-ownership")
      >(),
    ),
);
vi.mock(
  "../../../../shared/host-transport/whatwg-stream-ws-factory",
  async () =>
    (await import("./expired-host-token-seams")).streamFactoryModule(),
);
vi.mock("../../../../shared/host-transport/whatwg-ws-factory", async () =>
  (await import("./expired-host-token-seams")).unaryFactoryModule(),
);

/**
 * A person who updated the `traycer` command while their computer still runs
 * 1.5.4. The stand-in computer refuses the app's host-only token with no
 * reason, and for the stored sign-in runs the version check 1.5.4 runs on the
 * list the command sent (`ws-connection-handler.ts` at internal `859bbcb2b052`:
 * `checkCompatibility(registry, <its own list>, frame.manifest, "host")`). The
 * registry is today's: it only decides how methods both sides still have are
 * bridged, and the refusal below comes from methods the 1.5.4 list requires and
 * the command no longer sends.
 */

const COMPUTER_1_5_4 = (() => {
  const recorded = releasedCliFloorManifests.find(
    (entry) => entry.release === "cli-v1.5.4",
  );
  if (recorded === undefined) throw new Error("no recorded 1.5.4 list");
  return recorded.manifest;
})();

const TODAYS_LIST = splitConnectionManifest(
  hostRpcRegistry,
  RELEASED_FLOOR_METHOD_NAMES,
  SERVES_EVERY_INSTALLED_MAJOR,
).manifest;

const RELEASED_SHUTDOWN_METHODS: ConnectionManifest = {
  "lifecycle.claimShutdown": { major: 1, minor: 1 },
  "lifecycle.commitShutdown": { major: 1, minor: 0 },
  "lifecycle.releaseShutdown": { major: 1, minor: 0 },
};

/** The computer's door: the sign-in is admitted or refused by the version check on `list`. */
class ComputerDoor extends UnaryDoor {
  readonly signInManifests: ConnectionManifest[] = [];
  readonly claimShutdowns: { schemaVersion: unknown; params: unknown }[] = [];
  optionalManifest: ConnectionManifest | null = null;
  managedGuardedDispatch = false;

  constructor(
    mint: ConstructorParameters<typeof UnaryDoor>[0],
    expiredHeld: string,
    private readonly list: ConnectionManifest,
  ) {
    super(mint, expiredHeld);
  }

  override heard(...args: Parameters<UnaryDoor["heard"]>): void {
    const [socket, frame] = args;
    if (
      frame.kind === "request" &&
      frame.method === "lifecycle.claimShutdown"
    ) {
      this.claimShutdowns.push({
        schemaVersion: frame.schemaVersion,
        params: frame.params,
      });
    }
    if (
      frame.kind === "open" &&
      typeof frame.token === "string" &&
      readManagedCliOpen(frame.token) !== null
    ) {
      this.opens[socket.index] = {
        index: socket.index,
        token: frame.token,
        mintStillOut: false,
      };
      queueMicrotask(() => {
        socket.fireMessage({
          kind: "openAck",
          manifest: this.servedManifest(
            connectionManifestSchema.parse(frame.manifest),
          ),
          optionalManifest: frame.optionalManifest,
          capabilities: this.managedGuardedDispatch
            ? [GUARDED_HOST_STOP_CAPABILITY]
            : [],
        });
      });
      return;
    }
    if (frame.kind === "open" && frame.token === STORED_SIGN_IN) {
      const manifest = connectionManifestSchema.parse(frame.manifest);
      this.signInManifests.push(manifest);
      const verdict = checkCompatibility(
        hostRpcRegistry,
        this.list,
        manifest,
        "host",
      );
      if (!verdict.ok) {
        this.opens[socket.index] = {
          index: socket.index,
          token: frame.token,
          mintStillOut: false,
        };
        queueMicrotask(() => {
          socket.fireMessage({ kind: "fatalError", details: verdict.details });
        });
        return;
      }
      if (this.optionalManifest !== null) {
        super.heard(socket, {
          ...frame,
          optionalManifest: this.optionalManifest,
        });
        return;
      }
    }
    super.heard(...args);
  }
}

let world: World;
let door: ComputerDoor;

function computerAt(list: ConnectionManifest): void {
  computer.version = list === COMPUTER_1_5_4 ? "1.5.4" : "2.0.0";
  door = new ComputerDoor(world.mint, world.expiredHeld, list);
  door.servedManifest = () => list;
  door.expired = ANSWERS_AT_ONCE("released");
  door.serve = (method) => {
    if (method === "agent.list")
      return {
        caller: { agentId: "agent-1", canSendMessages: true },
        scope: "user",
        agents: [],
      };
    throw new Error(`unexpected host RPC ${method}`);
  };
  liveUnary.door = door;
}

beforeEach(async () => {
  world = await openWorld(home, null);
  computer.live = true;
  computer.busy = false;
  computer.relaunch.mockReset();
});

function serveUpdateCalls(
  peer: ComputerDoor,
  intent: "restart" | "shutdown",
  claimResponse: { readonly denied: string } | null,
): void {
  peer.serve = (method, params) => {
    switch (method) {
      case "host.status":
        return {
          ready: true,
          hostVersion: computer.version,
          protocolVersion: { major: 1, minor: 11 },
          busy: computer.busy,
          busySessionCount: computer.busy ? 1 : 0,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: { kind: "none" },
          updateTransaction: { recordSchemaVersion: 2, authority: "attempt" },
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: false,
          previousExit: null,
        };
      case "lifecycle.claimShutdown":
        expect(params).toMatchObject({ intent });
        return (
          claimResponse ??
          (computer.busy
            ? { denied: "busy" }
            : { granted: { token: "claim-token" } })
        );
      case "lifecycle.commitShutdown":
        expect(params).toEqual({ token: "claim-token" });
        computer.live = false;
        return { committed: true };
      case "lifecycle.releaseShutdown":
        expect(params).toEqual({ token: "claim-token" });
        return { released: true };
      default:
        throw new Error(`unexpected update RPC ${method}`);
    }
  };
}

function releasedUpdatePeer(): ComputerDoor {
  computerAt(COMPUTER_1_5_4);
  door.optionalManifest = RELEASED_SHUTDOWN_METHODS;
  world.mint.respond("unavailable");
  serveUpdateCalls(door, "restart", null);
  return door;
}

async function publishComputer(environment: Environment): Promise<void> {
  const metadata = await readHostPidMetadata(environment);
  await writeFile(hostPidMetadataPath(environment), JSON.stringify(metadata));
}

async function installedUpdate(
  environment: Environment,
  activateInstalled: boolean,
): Promise<HostUpdateRunArgs> {
  const { logger } = world.ctx.runtime;
  const installDir = hostInstallDir(environment);
  if (!installDir.startsWith(hostHomeDir(environment) + sep)) {
    throw new Error(
      "the update fixture must use its temporary install directory",
    );
  }
  await mkdir(installDir, { recursive: true });
  const executable = "verified update bytes";
  const executablePath = join(installDir, "traycer-host");
  await writeFile(executablePath, executable, { mode: 0o755 });
  const installed: HostInstallRecord = {
    installId: "installed-update",
    version: "2.0.0",
    runtimeVersion: "2.0.0",
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: "2.0.0" },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "fixture-key",
    sizeBytes: executable.length,
    executablePath,
    executableSha256: createHash("sha256").update(executable).digest("hex"),
  };
  await writeHostInstallRecord(environment, installed);
  await publishComputer(environment);
  computer.relaunch.mockImplementation(async () => {
    computerAt(TODAYS_LIST);
    computer.live = true;
    serveUpdateCalls(door, "restart", null);
    await publishComputer(environment);
  });
  return {
    environment,
    logger,
    onProgress: () => undefined,
    onUpdateLockWait: () => undefined,
    lockWaitMs: null,
    versionRequest: installed.version,
    ...(activateInstalled
      ? {
          desktopActivation: {
            installGeneration: encodeInstallGeneration(installed),
            hostCurrent: async () => computer.live,
            onParked: () => undefined,
          },
        }
      : {}),
    allowDowngrade: false,
    force: false,
    acceptStoreFormatLoss: false,
    ackNonce: null,
    intent: null,
    expectAttempt: null,
    expectGeneration: null,
    expectSequence: null,
    registryClient: null,
    verifyBudgetMs: 2_000,
    verifyPollIntervalMs: 20,
  };
}

describe("cooperative update of a running 1.5.4 computer", () => {
  it("activates the installed 2.0.0 update after the released host grants and commits the claim", async () => {
    const released = releasedUpdatePeer();
    const args = await installedUpdate(world.ctx.runtime.environment, true);

    await expect(runHostUpdate(args, {})).resolves.toMatchObject({
      legacy: {
        version: "2.0.0",
        serviceLifecycle: { postSwapAction: "restart" },
      },
    });
    expect(released.signInManifests).toContainEqual(COMPUTER_1_5_4);
    expect(
      released.requests
        .filter(({ method }) => method.startsWith("lifecycle."))
        .map(({ method }) => method),
    ).toEqual(["lifecycle.claimShutdown", "lifecycle.commitShutdown"]);
    expect(computer.relaunch).toHaveBeenCalledOnce();
    expect(
      await readUpdateAttemptRecord(hostHomeDir(args.environment)),
    ).toMatchObject({
      kind: "valid",
      value: { phase: "complete", targetVersion: "2.0.0" },
    });
  });

  it("defers on the released host's busy answer and resumes the parked update once idle", async () => {
    const released = releasedUpdatePeer();
    const args = await installedUpdate(world.ctx.runtime.environment, true);
    computer.busy = true;

    await expect(runHostUpdate(args, {})).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });
    expect(computer.relaunch).not.toHaveBeenCalled();
    expect(
      released.requests.some(
        ({ method }) => method === "lifecycle.commitShutdown",
      ),
    ).toBe(false);
    const parked = await readUpdateAttemptRecord(hostHomeDir(args.environment));
    if (
      parked.kind !== "valid" ||
      parked.value.phase !== "waiting-to-activate"
    ) {
      throw new Error("expected the update to be parked");
    }
    computer.busy = false;
    await expect(
      runHostUpdate(
        {
          ...args,
          intent: "activate",
          expectAttempt: parked.value.attemptId,
          expectGeneration: String(parked.value.generation),
          expectSequence: String(parked.value.sequence),
        },
        {},
      ),
    ).resolves.toMatchObject({
      legacy: {
        version: "2.0.0",
        serviceLifecycle: { postSwapAction: "restart" },
      },
    });
    expect(computer.relaunch).toHaveBeenCalledOnce();
  });

  it("keeps an unknown claim denial on the historical busy waiting path", async () => {
    const released = releasedUpdatePeer();
    serveUpdateCalls(released, "restart", { denied: "future-denial" });
    const base = await installedUpdate(world.ctx.runtime.environment, false);
    const unexpectedTransfer = async (): Promise<never> => {
      throw new Error("the installed update should need no transfer");
    };
    const args: HostUpdateRunArgs = {
      ...base,
      registryClient: {
        fetchManifest: async () => ({
          schemaVersion: 1,
          generatedAt: "2026-01-01T00:00:00.000Z",
          latest: "2.0.0",
          versions: [],
        }),
        resolveAsset: unexpectedTransfer,
        downloadAndVerify: unexpectedTransfer,
      },
    };

    await expect(runHostUpdate(args, {})).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: "The host isn't ready to restart. The update is still waiting.",
    });
    expect(
      released.requests
        .filter(({ method }) => method.startsWith("lifecycle."))
        .map(({ method }) => method),
    ).toEqual(["lifecycle.claimShutdown"]);
    expect(computer.relaunch).not.toHaveBeenCalled();
    await expect(
      readUpdateAttemptRecord(hostHomeDir(args.environment)),
    ).resolves.toMatchObject({
      kind: "valid",
      value: {
        phase: "waiting-to-activate",
        targetVersion: "2.0.0",
      },
    });
  });

  it("releases a granted claim on the frozen floor when authorization is withdrawn before commit", async () => {
    const released = releasedUpdatePeer();
    await expect(
      requestStrictCooperativeShutdown(
        world.ctx.runtime.environment,
        "restart",
        null,
        async () => {
          throw new Error("fixture withdrew permission");
        },
        undefined,
      ),
    ).resolves.toMatchObject({ kind: "unreachable" });
    expect(released.requests.map(({ method }) => method)).toEqual([
      "lifecycle.claimShutdown",
      "lifecycle.releaseShutdown",
    ]);
    expect(released.signInManifests).toEqual([COMPUTER_1_5_4, COMPUTER_1_5_4]);
  });

  it.each(["2.0.0", "unreadable"])(
    "offers today's manifest for update status when the discovered version is %s",
    async (version) => {
      computerAt(TODAYS_LIST);
      computer.version = version;
      world.mint.respond("unavailable");
      serveUpdateCalls(door, "restart", null);
      await expect(
        callHostUpdateRpcAtEndpoint(
          "host.status",
          {},
          await resolveEndpoint(),
          null,
        ),
      ).resolves.toMatchObject({ hostVersion: version });
      expect(door.signInManifests).toEqual([TODAYS_LIST]);
    },
  );
});

async function installManagedAuth(hostHome: string): Promise<string> {
  await mkdir(hostHome, { recursive: true });
  await writeFile(join(hostHome, "cli-auth-mode"), "managed\n");
  const identity = join(hostHome, "identity");
  await mkdir(identity);
  const payload = Buffer.from(
    JSON.stringify({
      aud: "host",
      hostId: world.hostId,
      id: world.userId,
      exp: Math.floor(Date.now() / 1_000) + 60,
    }),
  ).toString("base64url");
  const bearer = `fixture.${payload}.signature`;
  await writeFile(
    join(identity, "device-credentials.json"),
    JSON.stringify({ token: bearer, refreshToken: null }),
  );
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    if (input.pathname !== MANAGED_CLI_AUTH_PATH || init.method !== "HEAD")
      throw new Error("expected local managed door discovery");
    return new Response(null, {
      status: 204,
      headers: { [MANAGED_CLI_HOST_HEADER]: world.hostId },
    });
  });
  return encodeManagedCliOpen({ token: bearer, taskCapability: null });
}

it("requires guarded dispatch proof on the managed claim for an unforced stop", async () => {
  computerAt(TODAYS_LIST);
  const incumbent = door;
  serveUpdateCalls(incumbent, "shutdown", null);
  await installManagedAuth(hostHomeDir(config.environment));
  await publishComputer(config.environment);
  const metadata = await readHostPidMetadata(config.environment);
  if (metadata === null) throw new Error("expected the test host publication");
  const refuse = (): Error => new Error("guarded dispatch proof required");
  const stop = () =>
    withGuardedHostStop(
      config.environment,
      metadata,
      refuse,
      async () => {},
      false,
      () => requestCooperativeShutdown(config.environment, "stop", "shutdown"),
    );

  await expect(stop()).rejects.toThrow("guarded dispatch proof required");
  expect(incumbent.requests).toEqual([]);

  incumbent.managedGuardedDispatch = true;
  await expect(stop()).resolves.toMatchObject({ kind: "stopped" });
  expect(incumbent.requests.map(({ method }) => method)).toEqual([
    "lifecycle.claimShutdown",
    "lifecycle.commitShutdown",
  ]);
});

it("resumes a managed machine's staged update through cooperative stop", async () => {
  computerAt(TODAYS_LIST);
  const incumbent = door;
  serveUpdateCalls(incumbent, "restart", null);
  const base = await installedUpdate(config.environment, false);
  const { environment } = base;
  const hostHome = hostHomeDir(environment);
  const stage = hostStagedDir(environment);
  const target = "2.1.0";
  const executable = "verified staged bytes";
  await mkdir(stage, { recursive: true });
  await writeFile(join(stage, "traycer-host"), executable, { mode: 0o755 });
  await writeHostStagedRecordAt(stage, {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: "managed-update-stage",
    version: target,
    runtimeVersion: target,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    source: { kind: "registry", value: target },
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "fixture-key",
    archiveSha256: "b".repeat(64),
    sizeBytes: executable.length,
    executablePath: "traycer-host",
    executableSha256: createHash("sha256").update(executable).digest("hex"),
  });
  const managedOpen = await installManagedAuth(hostHome);
  computer.relaunch.mockImplementation(async () => {
    computerAt(TODAYS_LIST);
    computer.version = target;
    computer.live = true;
    serveUpdateCalls(door, "restart", null);
    await publishComputer(environment);
  });
  const unexpectedTransfer = async (): Promise<never> => {
    throw new Error("the staged update should need no transfer");
  };
  const args: HostUpdateRunArgs = {
    ...base,
    versionRequest: target,
    registryClient: {
      fetchManifest: async () => ({
        schemaVersion: 1,
        generatedAt: "2026-01-01T00:00:00.000Z",
        latest: target,
        versions: [],
      }),
      resolveAsset: unexpectedTransfer,
      downloadAndVerify: unexpectedTransfer,
    },
  };
  const env = { TRAYCER_HOST_UPDATE_TRIGGER: "automatic" };
  computer.busy = true;
  await expect(runHostUpdate(args, env)).rejects.toMatchObject({
    code: CLI_ERROR_CODES.HOST_BUSY,
  });
  const parked = await readUpdateAttemptRecord(hostHome);
  if (parked.kind !== "valid" || parked.value.phase !== "waiting-for-work") {
    throw new Error("expected the staged update to park for work");
  }
  const priorRequests = incumbent.requests.length;
  computer.busy = false;
  await expect(
    runHostUpdate(
      {
        ...args,
        intent: "continue",
        expectAttempt: parked.value.attemptId,
        expectGeneration: String(parked.value.generation),
        expectSequence: String(parked.value.sequence),
        originBindingArgs: {
          pid: String(process.pid),
          startIdentity: computer.startIdentity,
        },
      },
      env,
    ),
  ).resolves.toMatchObject({
    legacy: { version: target, serviceLifecycle: { postSwapAction: "start" } },
  });
  expect(
    incumbent.requests
      .slice(priorRequests)
      .filter(({ method }) => method.startsWith("lifecycle."))
      .map(({ method, index }) => ({
        method,
        managed: incumbent.opens[index]?.token === managedOpen,
      })),
  ).toEqual([
    { method: "lifecycle.claimShutdown", managed: true },
    { method: "lifecycle.commitShutdown", managed: true },
  ]);
  await expect(readUpdateAttemptRecord(hostHome)).resolves.toMatchObject({
    kind: "valid",
    value: {
      attemptId: parked.value.attemptId,
      phase: "complete",
      targetVersion: target,
    },
  });
});

describe("a staged update whose running host refuses the claim", () => {
  const refusals = [
    {
      denied: "update-unverified",
      code: CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED,
      message:
        "The update wasn't installed: its signature could not be verified.",
    },
    {
      denied: "update-unchecked",
      code: CLI_ERROR_CODES.HOST_UPDATE_UNCHECKED,
      message:
        "The update wasn't installed: its signature could not be checked now. Try again later.",
    },
  ] as const;

  it.each(refusals)(
    "$denied ends the real apply failed with its sentence after one @1.3 claim",
    async ({ denied, code, message }) => {
      computerAt(TODAYS_LIST);
      const incumbent = door;
      serveUpdateCalls(incumbent, "restart", { denied });
      const base = await installedUpdate(config.environment, false);
      const { environment } = base;
      const hostHome = hostHomeDir(environment);
      const stage = hostStagedDir(environment);
      const target = "2.1.0";
      const executable = "verified staged bytes";
      await mkdir(stage, { recursive: true });
      await writeFile(join(stage, "traycer-host"), executable, { mode: 0o755 });
      await writeHostStagedRecordAt(stage, {
        schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
        stageId: "refused-update-stage",
        version: target,
        runtimeVersion: target,
        platform: currentInstallPlatform(),
        arch: currentInstallArch(),
        source: { kind: "registry", value: target },
        signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
        signatureKeyId: "fixture-key",
        archiveSha256: "c".repeat(64),
        sizeBytes: executable.length,
        executablePath: "traycer-host",
        executableSha256: createHash("sha256").update(executable).digest("hex"),
      });
      await installManagedAuth(hostHome);
      const unexpectedTransfer = async (): Promise<never> => {
        throw new Error("the staged update should need no transfer");
      };
      const args: HostUpdateRunArgs = {
        ...base,
        versionRequest: target,
        registryClient: {
          fetchManifest: async () => ({
            schemaVersion: 1,
            generatedAt: "2026-01-01T00:00:00.000Z",
            latest: target,
            versions: [],
          }),
          resolveAsset: unexpectedTransfer,
          downloadAndVerify: unexpectedTransfer,
        },
      };

      await expect(
        runHostUpdate(args, { TRAYCER_HOST_UPDATE_TRIGGER: "automatic" }),
      ).rejects.toMatchObject({ code, message });

      expect(await readHostInstallRecord(environment)).toMatchObject({
        installId: "installed-update",
        version: "2.0.0",
      });
      expect(await readHostStagedRecord(environment)).toMatchObject({
        stageId: "refused-update-stage",
        version: target,
      });

      expect(
        incumbent.requests
          .filter(({ method }) => method.startsWith("lifecycle."))
          .map(({ method }) => method),
      ).toEqual(["lifecycle.claimShutdown"]);
      expect(incumbent.claimShutdowns).toHaveLength(1);
      const claim = incumbent.claimShutdowns[0];
      if (claim === undefined) throw new Error("expected the shutdown claim");
      expect(claim.schemaVersion).toEqual({ major: 1, minor: 3 });
      expect(claim.params).toMatchObject({
        intent: "restart",
        restartCause: "update",
      });
      expect(computer.relaunch).not.toHaveBeenCalled();

      const recorded = await readUpdateAttemptRecord(hostHome);
      if (
        recorded.kind !== "valid" ||
        recorded.value.phase !== "failed" ||
        recorded.value.error === null
      ) {
        throw new Error("expected the attempt to fail");
      }
      expect(recorded.value.error).toMatchObject({ code, message });
      expect(recorded.value.error.message.includes("--force")).toBe(false);

      const { hostStatusCommand } = await import("../host-status");
      const status = await hostStatusCommand({
        runtime: {
          json: false,
          quiet: false,
          noProgress: true,
          noBootstrap: true,
          nonInteractive: true,
          environment,
          logger: world.ctx.runtime.logger,
        },
        output: {
          progress: vi.fn(),
          human: vi.fn(),
          humanRequired: vi.fn(),
          emitResult: vi.fn(),
          emitError: vi.fn(),
        },
        progress: vi.fn(),
      });
      expect(status.human).toContain("Last update");
      expect(status.human).toMatch(/Result\s+failed/);
      expect(
        (status.human ?? "")
          .split("\n")
          .some((line) => /^\s*Detail\s/.test(line) && line.endsWith(message)),
      ).toBe(true);
      expect(status.human).not.toContain("--force");
      expect(status.data).toMatchObject({
        lastUpdateAttempt: { outcome: "failed", code, message },
      });
      expect(JSON.stringify(status.data)).not.toContain("--force");
    },
  );

  describe("a second process reading that refused apply", () => {
    const testDir = dirname(fileURLToPath(import.meta.url));
    const cliDir = resolve(testDir, "../../..");
    let scratch = "";
    let bundlePath = "";

    beforeAll(async () => {
      scratch = await mkdtemp(join(tmpdir(), "traycer-host-status-"));
      bundlePath = join(scratch, "traycer");
      await build({
        entryPoints: [join(cliDir, "src/index.ts")],
        outfile: bundlePath,
        bundle: true,
        platform: "node",
        format: "cjs",
        target: "node22",
        tsconfig: join(cliDir, "tsconfig.json"),
        external: ["bun:sqlite"],
        define: {
          "process.env.TRAYCER_CLI_VERSION": '"0.0.0-test"',
          "process.env.TRAYCER_CLI_SENTRY_DSN": '""',
        },
      });
    }, 60_000);

    afterAll(async () => {
      if (scratch.length > 0) {
        await rm(scratch, { recursive: true, force: true });
      }
    });

    it("reports both refused applies from host status with their code and sentence and names no --force", async () => {
      for (let index = 0; index < refusals.length; index += 1) {
        const refusal = refusals[index];
        if (refusal === undefined) throw new Error("expected a refusal");
        if (index > 0) {
          await world.close();
          world = await openWorld(home, null);
          computer.live = true;
          computer.busy = false;
          computer.relaunch.mockReset();
        }
        const homePath = home.path;
        if (homePath === null) throw new Error("expected the temporary home");
        const { denied, code, message } = refusal;
        computerAt(TODAYS_LIST);
        const incumbent = door;
        serveUpdateCalls(incumbent, "restart", { denied });
        const base = await installedUpdate(config.environment, false);
        const { environment } = base;
        const hostHome = hostHomeDir(environment);
        const stage = hostStagedDir(environment);
        const target = "2.1.0";
        const executable = "verified staged bytes";
        await mkdir(stage, { recursive: true });
        await writeFile(join(stage, "traycer-host"), executable, {
          mode: 0o755,
        });
        await writeHostStagedRecordAt(stage, {
          schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
          stageId: "refused-update-stage",
          version: target,
          runtimeVersion: target,
          platform: currentInstallPlatform(),
          arch: currentInstallArch(),
          source: { kind: "registry", value: target },
          signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
          signatureKeyId: "fixture-key",
          archiveSha256: "c".repeat(64),
          sizeBytes: executable.length,
          executablePath: "traycer-host",
          executableSha256: createHash("sha256")
            .update(executable)
            .digest("hex"),
        });
        await installManagedAuth(hostHome);
        const unexpectedTransfer = async (): Promise<never> => {
          throw new Error("the staged update should need no transfer");
        };
        const args: HostUpdateRunArgs = {
          ...base,
          versionRequest: target,
          registryClient: {
            fetchManifest: async () => ({
              schemaVersion: 1,
              generatedAt: "2026-01-01T00:00:00.000Z",
              latest: target,
              versions: [],
            }),
            resolveAsset: unexpectedTransfer,
            downloadAndVerify: unexpectedTransfer,
          },
        };

        await expect(
          runHostUpdate(args, { TRAYCER_HOST_UPDATE_TRIGGER: "automatic" }),
        ).rejects.toMatchObject({ code, message });

        const reported = await readHostStatusProcess(homePath, bundlePath);
        expect(reported.code, reported.stderr.slice(0, 500)).toBe(0);
        expect(reported.stdout.includes("--force")).toBe(false);
        expect(lastUpdateFromStatus(reported.stdout)).toEqual({
          outcome: "failed",
          code,
          message,
        });
      }
    }, 40_000);
  });
});

// The child does not see this file's homedir mock. HOME is the apply's
// temporary home. A dev slot, when this process has one, is what moves the
// host directory under that home, so the child must be given that same slot.
function statusProcessEnv(homePath: string): { [key: string]: string } {
  const env: { [key: string]: string } = {
    HOME: homePath,
    USERPROFILE: homePath,
    PATH: process.env.PATH ?? "/usr/bin:/bin",
  };
  const slot = process.env.DEV_DESKTOP_SLOT;
  if (typeof slot === "string" && slot.length > 0) {
    env.DEV_DESKTOP_SLOT = slot;
  }
  return env;
}

function lastUpdateFromStatus(stdout: string): {
  readonly outcome: string;
  readonly code: string | null;
  readonly message: string | null;
} {
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      !isJsonObject(parsed) ||
      parsed.type !== "result" ||
      parsed.status !== "ok" ||
      !isJsonObject(parsed.data)
    ) {
      continue;
    }
    const attempt = parsed.data.lastUpdateAttempt;
    if (!isJsonObject(attempt)) {
      throw new Error("host status result has no last update");
    }
    const { outcome, code, message } = attempt;
    if (typeof outcome !== "string") {
      throw new Error("host status outcome is not text");
    }
    if (typeof code !== "string" && code !== null) {
      throw new Error("host status code is not text");
    }
    if (typeof message !== "string" && message !== null) {
      throw new Error("host status message is not text");
    }
    return { outcome, code, message };
  }
  throw new Error("host status printed no result");
}

function readHostStatusProcess(
  homePath: string,
  cliBundle: string,
): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(
      process.execPath,
      [cliBundle, "host", "status", "--json"],
      {
        env: statusProcessEnv(homePath),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const deadline = setTimeout(() => {
      child.kill("SIGKILL");
    }, 15_000);
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolveResult({ code, stdout, stderr });
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      reject(error);
    });
    child.once("close", (code) => {
      finish(code);
    });
  });
}

afterEach(async () => {
  liveUnary.door = null;
  await world.close();
});

const LIST_AGENTS = {
  epicId: "epic-1",
  senderAgentId: "agent-1",
  scope: "user",
} as const;

/** `traycer agent list`, as the person ran it, and what it ended with. */
async function runAgentList(): Promise<CliError> {
  const running = buildAgentListCommand({
    epicId: "epic-1",
    senderAgentId: "agent-1",
    all: false,
    live: false,
    compact: false,
  })(world.ctx);
  const mintAsked = vi.waitFor(
    () => expect(world.mint.requests.length).toBeGreaterThan(0),
    { timeout: 5_000, interval: 5 },
  );
  await mintAsked;
  world.mint.respond("unavailable");
  try {
    await running;
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error("agent list was expected to fail");
}

describe("traycer agent list against a computer still on 1.5.4", () => {
  it("tells the person to update the computer with traycer host update, not the command line", async () => {
    computerAt(COMPUTER_1_5_4);

    const ended = await runAgentList();

    expect(ended.code).toBe(CLI_ERROR_CODES.HOST_INCOMPATIBLE);
    expect(ended.exitCode).toBe(1);
    expect(ended.message, ended.message).toContain("traycer host update");
    expect(ended.message, ended.message).not.toContain("CLI is out of date");
  });

  it("does not ask for a sign-in, and leaves the stored one in place", async () => {
    computerAt(COMPUTER_1_5_4);

    const ended = await runAgentList();

    expect(ended.code).not.toBe(CLI_ERROR_CODES.AUTH_NO_CREDENTIALS);
    expect(ended.code).not.toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(ended.message).not.toContain("traycer login");
    const store = createCliCredentialsStore();
    try {
      expect((await store.read())?.token).toBe(STORED_SIGN_IN);
    } finally {
      store.dispose();
    }
  });

  it.each([
    { version: "1.5.4", live: true, code: CLI_ERROR_CODES.HOST_INCOMPATIBLE },
    { version: "2.0.0", live: true, code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS },
    {
      version: "unreadable",
      live: true,
      code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
    },
    {
      version: "1.5.4",
      live: false,
      code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
    },
  ])(
    "chooses the refusal before RPC inside an agent session with no capability (host $version, live $live)",
    async ({ version, live, code }) => {
      computerAt(COMPUTER_1_5_4);
      computer.version = version;
      computer.live = live;
      vi.stubEnv("TRAYCER_EPIC_ID", "epic-1");
      vi.stubEnv("TRAYCER_AGENT_ID", "agent-1");
      vi.stubEnv("TRAYCER_AGENT_SESSION_CAPABILITY", undefined);
      try {
        await expect(
          buildAgentListCommand({
            epicId: null,
            senderAgentId: null,
            all: false,
            live: false,
            compact: false,
          })(world.ctx),
        ).rejects.toMatchObject({
          code,
          exitCode: 1,
          message: expect.stringContaining(
            code === CLI_ERROR_CODES.HOST_INCOMPATIBLE
              ? HOST_UPDATE_COMPATIBILITY_HINT
              : "traycer login",
          ),
        });
        expect(world.mint.requests).toEqual([]);
        expect(door.opens).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("gives traycer host doctor the computer as the side to update", async () => {
    computerAt(COMPUTER_1_5_4);
    const running = callHostRpc("agent.list", LIST_AGENTS).catch(
      (error: unknown) => error,
    );
    await vi.waitFor(
      () => expect(world.mint.requests.length).toBeGreaterThan(0),
      { timeout: 5_000, interval: 5 },
    );
    world.mint.respond("unavailable");
    const refused = await running;
    if (!(refused instanceof HostRpcError))
      throw new Error("the call was expected to be refused by the computer");

    const advice = routeIncompatibleRecovery(
      refused.code,
      refused.fatalDetails?.upgradeGuidance ?? null,
      "manual",
      computer.version,
    );

    expect(advice.terminalCommand, advice.plan.summary).toBe(
      "traycer host update",
    );
    expect(advice.plan.reinstallHost).toBe(true);
  });

  it("control: a computer whose list is today's admits the same sign-in and the command works", async () => {
    computerAt(TODAYS_LIST);

    const running = buildAgentListCommand({
      epicId: "epic-1",
      senderAgentId: "agent-1",
      all: false,
      live: false,
      compact: false,
    })(world.ctx);
    await vi.waitFor(
      () => expect(world.mint.requests.length).toBeGreaterThan(0),
      { timeout: 5_000, interval: 5 },
    );
    world.mint.respond("unavailable");

    expect(await running).toMatchObject({ exitCode: 0 });
    expect(door.requests.map((request) => request.method)).toEqual([
      "agent.list",
    ]);
  });
});
