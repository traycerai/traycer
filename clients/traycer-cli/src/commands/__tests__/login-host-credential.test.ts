import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  pollDeviceToken,
  startDeviceAuthorization,
  type DeviceAuthorizationResult,
  type DevicePollSchedule,
} from "../../../../shared/auth/device-auth";
import { validateAuthTokenIdentityAccessOnly } from "../../../../shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { runDeviceAuthFlow } from "../../auth/login-flow";
import { buildLoginCommand, loginCommand } from "../login";
import { logoutCommand } from "../logout";
import * as cliHostTokens from "../../internal/cli-host-tokens";
import { createCliCredentialsStore } from "../../store/credentials-store";
import {
  disposeAndRemoveCredentialsDirectory,
  waitForCredentialsDirectorySettled,
} from "../../internal/__tests__/credentials-reserve-test-support";
import { runHostStart } from "../host-start";
import { runHostStartCommand } from "../host-start-command";
import { config } from "../../config";
import type {
  HostCredentialProvisionOutcome,
  ProvisionHostCredentialOptions,
} from "../../host/credential-provisioning";
import { noopLogger } from "../../logger";
import type { CommandContext, CommandResult } from "../../runner/runner";
import type { RuntimeContext } from "../../runner/runtime";
import { __setProcessStartIdentityReaderForTest } from "@traycer-clients/shared/host-lock/process-identity";
import { isProcessAlive } from "../../store/cli-lock";
import { cliChatPartCacheDir, hostPidMetadataPath } from "../../store/paths";
import {
  createHostTokenFilePersistence,
  hostTokensPath,
} from "@traycer-clients/shared/auth/host-token-file";
import { createHostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import { hostTokenSessionKey } from "@traycer-clients/shared/auth/host-token-store";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { readCredentialsFile } from "@traycer/protocol/config/credentials";
import { quarantinePath } from "@traycer/protocol/config/credentials-mutation";
import { MINIMUM_HOST_VERSION } from "@traycer/protocol/host/minimum-host-version";
import type { StreamWebSocketMessageEvent } from "@traycer/protocol/host-transport/stream-websocket";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "@traycer/protocol/host-transport/websocket";

// `traycer login` persists the sign-in, then hands a host that is already
// running its credential. The device poll, the access-token probe, and the
// browser open are stubbed (they leave the machine). The credentials store
// and the pid-metadata read stay real, so a pid.json in this file's temp
// home is what decides whether anything is dialed. The dial itself is
// `provisionInstalledHostCredential`; most cases stub that function to focus
// on login wiring, while the recovery cases below drive the real stream client
// and provisioning loop over a scripted socket.

const mocks = vi.hoisted(() => ({
  provisionInstalledHostCredential: vi.fn(),
  fetch: vi.fn(),
  home: { path: null as string | null },
  rejectNextCredentialsRead: false,
  refuseSidecarFinalize: "",
  refuseCacheRemoval: "",
  heldTeam: false,
  useActualProvisioning: false,
  skipFinalHostPassMint: false,
  hostCredentialProvisioned: false,
  hostCredentialCapability: true,
  hostCredentialAckCount: 0,
  hostCredentialActiveAfterAcks: Number.POSITIVE_INFINITY,
  stateCarryingIncompatibleManifest: false,
  streamSockets: [] as Array<{
    onopen: ((event: WebSocketOpenEvent) => void) | null;
    onmessage: ((event: StreamWebSocketMessageEvent) => void) | null;
    onerror: ((event: WebSocketErrorEvent) => void) | null;
    onclose: ((event: WebSocketCloseEvent) => void) | null;
    send: (data: string | Uint8Array) => void;
    close: (_code: number, _reason: string) => void;
  }>,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const rename: typeof actual.rename = async (from, to) => {
    if (to === mocks.refuseSidecarFinalize) {
      const contents: unknown = JSON.parse(await actual.readFile(from, "utf8"));
      if (
        contents !== null &&
        typeof contents === "object" &&
        Reflect.get(contents, "pending") === null
      ) {
        throw new Error("sidecar finalization refused");
      }
    }
    await actual.rename(from, to);
  };
  const rm: typeof actual.rm = async (path, options) => {
    if (path === mocks.refuseCacheRemoval)
      throw new Error("cache removal refused");
    await actual.rm(path, options);
  };
  return { ...actual, rename, rm };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => mocks.home.path ?? actual.homedir() }; // home-use homedir read fallback before the mock home is set
});

vi.mock("../host-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../host-start")>();
  return { ...actual, runHostStart: vi.fn() };
});

vi.mock("../../host/credential-provisioning", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/credential-provisioning")>();
  return {
    ...actual,
    provisionInstalledHostCredential: (
      options: ProvisionHostCredentialOptions,
    ): Promise<HostCredentialProvisionOutcome> =>
      mocks.useActualProvisioning
        ? actual.provisionInstalledHostCredential(options)
        : mocks.provisionInstalledHostCredential(options),
  };
});

vi.mock("../../internal/cli-host-tokens", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/cli-host-tokens")>();
  return {
    ...actual,
    openCliHostSession: (
      auth: Parameters<typeof actual.openCliHostSession>[0],
      hostId: string,
      fresh: boolean,
      signal: AbortSignal | null,
    ) =>
      mocks.skipFinalHostPassMint && fresh
        ? Promise.resolve({
            kind: "failed" as const,
            failure: {
              kind: "unavailable" as const,
              detail: "post-login pass mint is outside this handshake test",
            },
          })
        : actual.openCliHostSession(auth, hostId, fresh, signal),
  };
});

vi.mock("../../../../shared/host-transport/whatwg-stream-ws-factory", () => ({
  createWhatwgStreamWebSocketFactory: () => ({
    create: () => {
      const socket = {
        onopen: null as ((event: WebSocketOpenEvent) => void) | null,
        onmessage: null as
          | ((event: StreamWebSocketMessageEvent) => void)
          | null,
        onerror: null as ((event: WebSocketErrorEvent) => void) | null,
        onclose: null as ((event: WebSocketCloseEvent) => void) | null,
        send(data: string | Uint8Array): void {
          if (typeof data !== "string") return;
          const frame: unknown = JSON.parse(data);
          if (typeof frame !== "object" || frame === null) return;
          if (Reflect.get(frame, "kind") === "hostCredentialProvision") {
            mocks.hostCredentialProvisioned = true;
            return;
          }
          if (Reflect.get(frame, "kind") !== "open") return;
          const manifest = Reflect.get(frame, "manifest");
          const optionalManifest = Reflect.get(frame, "optionalManifest");
          mocks.hostCredentialAckCount += 1;
          if (mocks.heldTeam) {
            queueMicrotask(() =>
              socket.onmessage?.({
                type: "text",
                data: JSON.stringify({
                  kind: "fatalError",
                  details: {
                    code: "UNAUTHORIZED",
                    reason:
                      "This computer does not know its owner yet. Reconnect in a moment.",
                    incompatibleMethods: null,
                    upgradeGuidance: null,
                    retryable: true,
                    doorReason: "not_admitted",
                  },
                }),
              }),
            );
            return;
          }
          queueMicrotask(() => {
            socket.onmessage?.({
              type: "text",
              data: JSON.stringify({
                kind: "openAck",
                manifest: mocks.stateCarryingIncompatibleManifest
                  ? {}
                  : manifest,
                optionalManifest,
                capabilities: mocks.hostCredentialCapability
                  ? ["hostCredentialProvision"]
                  : [],
                hostCredentialState:
                  mocks.hostCredentialProvisioned ||
                  mocks.hostCredentialAckCount >=
                    mocks.hostCredentialActiveAfterAcks
                    ? "active"
                    : "missing",
              }),
            });
          });
        },
        close(_code: number, _reason: string): void {},
      };
      mocks.streamSockets.push(socket);
      queueMicrotask(() => socket.onopen?.({ type: "open" }));
      return socket;
    },
  }),
}));

vi.mock("../../internal/cli-websocket", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/cli-websocket")>();
  const { scriptedLocalWebSocketFactories } =
    await import("../../__tests__/support/scripted-local-websocket-factories");
  return {
    ...actual,
    createCliLocalStreamWebSocketFactory:
      scriptedLocalWebSocketFactories.createCliLocalStreamWebSocketFactory,
  };
});

vi.mock("../../../../shared/host-transport/whatwg-ws-factory", () => ({
  createWhatwgWebSocketFactory: () => ({
    create: () => {
      const socket = {
        onopen: null as ((event: WebSocketOpenEvent) => void) | null,
        onmessage: null as ((event: WebSocketMessageEvent) => void) | null,
        onerror: null as ((event: WebSocketErrorEvent) => void) | null,
        onclose: null as ((event: WebSocketCloseEvent) => void) | null,
        send(data: string | Uint8Array): void {
          if (typeof data !== "string") return;
          const frame: unknown = JSON.parse(data);
          if (
            typeof frame !== "object" ||
            frame === null ||
            Reflect.get(frame, "kind") !== "open"
          )
            return;
          queueMicrotask(() => {
            socket.onmessage?.({
              data: JSON.stringify({
                kind: "openAck",
                manifest: Reflect.get(frame, "manifest"),
                optionalManifest: Reflect.get(frame, "optionalManifest"),
                capabilities: [],
              }),
            });
          });
        },
        close(_code: number, _reason: string): void {},
      };
      queueMicrotask(() => socket.onopen?.({ type: "open" }));
      return socket;
    },
  }),
}));

vi.mock("../../../../shared/auth/device-auth", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/device-auth")
    >();
  return {
    ...actual,
    startDeviceAuthorization: vi.fn(),
    pollDeviceToken: vi.fn(),
    // The real schedule clamps the pre-poll sleep to at least 5s. Login's
    // credential handoff is what this file tests; a zero interval lets the
    // real device flow persist credentials without that wait.
    createPollSchedule: (): DevicePollSchedule => ({
      intervalMs: 0,
      baseIntervalMs: 0,
      expiresAtMs: Date.now() + 3_600_000,
    }),
  };
});

vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return { ...actual, validateAuthTokenIdentityAccessOnly: vi.fn() };
});

vi.mock("../../store/credentials", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials")>();
  return {
    ...actual,
    readCredentials: async () => {
      if (mocks.rejectNextCredentialsRead) {
        mocks.rejectNextCredentialsRead = false;
        throw new Error("credentials read failed");
      }
      return actual.readCredentials();
    },
  };
});

// `openInBrowser` spawns the platform opener. Nothing else in login should
// spawn, so a host install or start shows up as some other command.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })),
  };
});

const startAuthMock = vi.mocked(startDeviceAuthorization);
const pollMock = vi.mocked(pollDeviceToken);
const identityMock = vi.mocked(validateAuthTokenIdentityAccessOnly);
const provisionMock = mocks.provisionInstalledHostCredential;
const spawnMock = vi.mocked(spawn);
const runHostStartMock = vi.mocked(runHostStart);

const signedInIdentity = {
  id: "u1",
  email: "ada@traycer.ai",
  name: "Ada",
};
const SIGNED_IN_LINE = `Signed in as ${signedInIdentity.email}.`;
const PROVISIONED_LINE = `${SIGNED_IN_LINE} Host authorized.`;
const UNREACHABLE_LINE =
  SIGNED_IN_LINE +
  " Host authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it.";
const NOT_A_MEMBER_LINE = `${SIGNED_IN_LINE} This computer belongs to a team. This account is not a member. Switch accounts to use Traycer here.`;
function familyBearer(familyId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify({ familyId })).toString(
    "base64url",
  );
  return `${header}.${payload}.`;
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: (value) => resolvePromise(value) };
}

const DEVICE_TOKEN = familyBearer("login-family");
const TOKEN_LOGIN_BEARER = "captured-bearer";
const RUNNING_HOST_URL = "ws://127.0.0.1:7100/rpc";
const RECOVERING_HOST_ID = "44444444-4444-4444-8444-444444444444";

const authorizedDevice: DeviceAuthorizationResult = {
  kind: "started",
  deviceCode: "device-code",
  userCode: "ABCD-1234",
  verificationUri: "https://app.traycer.ai/device",
  verificationUriComplete: "https://app.traycer.ai/device?code=ABCD-1234",
  intervalSeconds: 0,
  expiresInSeconds: 3600,
};

const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");

function userWith(id: string, email: string, name: string): AuthenticatedUser {
  const base = createAuthenticatedUserFixture(undefined);
  return { ...base, user: { ...base.user, id, email, name } };
}

function makeCtx(): CommandContext {
  return makeCtxWithJson(false);
}

function makeCtxWithJson(json: boolean): CommandContext {
  const runtime: RuntimeContext = {
    json,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: false,
    environment: config.environment,
    logger: noopLogger,
  };
  return {
    runtime,
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

function signedInData(
  credentialProvision: HostCredentialProvisionOutcome | null,
): {
  readonly user: typeof signedInIdentity;
  readonly bootstrap: null;
  readonly credentialProvision: HostCredentialProvisionOutcome | null;
} {
  return {
    user: signedInIdentity,
    bootstrap: null,
    credentialProvision,
  };
}

function stubStdin(chunks: readonly string[]): void {
  Object.defineProperty(process, "stdin", {
    configurable: true,
    value: {
      isTTY: false,
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) yield Buffer.from(chunk);
      },
    },
  });
}

function pidPath(): string {
  return hostPidMetadataPath(config.environment);
}

async function removeHostPid(): Promise<void> {
  await rm(pidPath(), { force: true });
}

async function writeHostPid(
  pid: number,
  hostId: string,
  version: string,
  processStartIdentity: string | undefined,
): Promise<void> {
  const path = pidPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({
      pid,
      hostId,
      version,
      processStartIdentity,
      websocketUrl: RUNNING_HOST_URL,
      startedAt: "2026-10-30T00:00:00.000Z",
    }),
  );
}

function findDeadPid(): number {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = spawnSync(process.execPath, ["-e", "0"]);
    if (result.pid !== undefined && !isProcessAlive(result.pid)) {
      return result.pid;
    }
  }
  throw new Error("could not obtain a dead pid");
}

function expectOnlyBrowserOpens(): void {
  expect(spawnMock).toHaveBeenCalled();
  for (const call of spawnMock.mock.calls) {
    const command = call[0];
    expect(
      command === "open" || command === "xdg-open" || command === "rundll32",
    ).toBe(true);
  }
}

function expectUndialed(result: CommandResult): void {
  expect(provisionMock).not.toHaveBeenCalled();
  expect(result.exitCode).toBe(0);
  expect(result.human).toBe(SIGNED_IN_LINE);
  expect(result.data).toEqual(signedInData(null));
}

function expectProvisionedWith(result: CommandResult, token: string): void {
  expect(result.exitCode).toBe(0);
  expect(result.human).toBe(PROVISIONED_LINE);
  expect(result.data).toEqual(signedInData({ kind: "active", minted: true }));
  expect(provisionMock).toHaveBeenCalledTimes(1);
  expect(provisionMock).toHaveBeenCalledWith(
    expect.objectContaining({
      environment: config.environment,
      auth: {
        token,
        authnBaseUrl: config.authnBaseUrl,
        userId: signedInIdentity.id,
      },
    }),
  );
}

async function runDeviceLogin(): Promise<{
  readonly ctx: CommandContext;
  readonly result: CommandResult;
}> {
  const ctx = makeCtx();
  const result = await loginCommand(ctx);
  return { ctx, result };
}

async function runTokenLogin(): Promise<CommandResult> {
  stubStdin([
    JSON.stringify({ token: TOKEN_LOGIN_BEARER, refreshToken: "rt" }),
  ]);
  return buildLoginCommand({ token: "-" })(makeCtx());
}

async function seedCacheResidue(): Promise<void> {
  const prefix = join(cliChatPartCacheDir(), "aa");
  await mkdir(prefix, { recursive: true });
  await writeFile(join(prefix, "a".repeat(64)), "cached chat part");
}

async function mintSavedPass(
  userId: string,
  bearer: string,
  token: string,
): Promise<void> {
  const source = createHostTokenSource({
    persistence: createHostTokenFilePersistence({
      environment: config.environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
    }),
    mint: () =>
      Promise.resolve({
        kind: "ok",
        token: { token, expiresAtMs: Date.now() + 60_000 },
      }),
    signIn: () => bearer,
    now: () => Date.now(),
  });
  await expect(
    source.obtain(userId, "host-1", false, { signal: null, owner: null }),
  ).resolves.toMatchObject({ kind: "ok", token: { token } });
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.rejectNextCredentialsRead = false;
  mocks.home.path = await mkdtemp(join(tmpdir(), "traycer-cli-login-"));
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          session_grant: "login-host-token",
          session_grant_expires_in: 3600,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  vi.stubGlobal("fetch", mocks.fetch);
  provisionMock.mockReset();
  runHostStartMock.mockReset();
  provisionMock.mockResolvedValue({ kind: "active", minted: true });
  mocks.heldTeam = false;
  mocks.useActualProvisioning = false;
  mocks.skipFinalHostPassMint = false;
  mocks.hostCredentialProvisioned = false;
  mocks.hostCredentialCapability = true;
  mocks.hostCredentialAckCount = 0;
  mocks.hostCredentialActiveAfterAcks = Number.POSITIVE_INFINITY;
  mocks.stateCarryingIncompatibleManifest = false;
  mocks.streamSockets.splice(0);
  startAuthMock.mockReset();
  startAuthMock.mockResolvedValue(authorizedDevice);
  pollMock.mockReset();
  pollMock.mockResolvedValue({
    kind: "authorized",
    token: DEVICE_TOKEN,
    refreshToken: "minted-refresh",
  });
  identityMock.mockReset();
  identityMock.mockResolvedValue({
    kind: "valid",
    user: userWith(
      signedInIdentity.id,
      signedInIdentity.email,
      signedInIdentity.name,
    ),
  });
  await removeHostPid();
});

afterEach(async () => {
  const cleanupStartedAt = performance.now();
  const lockPath = `${cliCredentialsPath(config.environment)}.lock`;
  const lockPresentAtCleanup = existsSync(lockPath);
  if (mocks.home.path !== null) {
    await waitForCredentialsDirectorySettled(mocks.home.path);
  }
  console.info(
    `[timing] login-host-credential cleanup-at=${performance.now().toFixed(1)} elapsed=${(performance.now() - cleanupStartedAt).toFixed(1)}ms token-lock-at-entry=${lockPresentAtCleanup}`,
  );
  await removeHostPid();
  vi.unstubAllGlobals();
  const home = mocks.home.path;
  mocks.home.path = null;
  if (home !== null) await disposeAndRemoveCredentialsDirectory(home, []);
  if (realStdin !== undefined) {
    Object.defineProperty(process, "stdin", realStdin);
  }
}, 15_000);

describe("traycer login credentials a host already running", () => {
  async function seedRecoveringHost(): Promise<void> {
    await writeHostPid(
      process.pid,
      RECOVERING_HOST_ID,
      MINIMUM_HOST_VERSION,
      undefined,
    );
    await createHostTokenFilePersistence({
      environment: config.environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
    }).update((latest) => {
      const session = hostTokenSessionKey(signedInIdentity.id, "login-family");
      const hosts = new Map(latest.get(session) ?? []);
      hosts.set(RECOVERING_HOST_ID, {
        token: "stale-personal-pass",
        expiresAtMs: Date.now() + 60_000,
      });
      return new Map(latest).set(session, hosts);
    });
  }

  for (const branch of ["device", "stdin"])
    for (const status of [200, 404])
      for (const scenario of [
        "pending",
        "old",
        "restarted",
        "unstamped",
        "indeterminate",
      ]) {
        const held = scenario === "pending";
        it(`${branch} login on ${scenario} host with activity status ${status}`, async () => {
          const stamp = "linux:login-test 17";
          let readable = true;
          const previous = __setProcessStartIdentityReaderForTest((pid) =>
            pid === process.pid ? (readable ? stamp : null) : previous(pid),
          );
          onTestFinished(() => {
            __setProcessStartIdentityReaderForTest(previous);
          });
          await writeHostPid(
            process.pid,
            RECOVERING_HOST_ID,
            MINIMUM_HOST_VERSION,
            scenario === "unstamped" ? undefined : stamp,
          );
          mocks.useActualProvisioning = true;
          mocks.heldTeam = held;
          mocks.hostCredentialCapability = false;
          mocks.hostCredentialActiveAfterAcks = 1;
          mocks.fetch.mockImplementation(async (input: string) => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith("/activity")) {
              if (scenario === "indeterminate") readable = false;
              if (scenario === "restarted")
                await writeHostPid(
                  process.pid,
                  "successor",
                  MINIMUM_HOST_VERSION,
                  stamp,
                );
              return new Response(null, {
                status,
                headers:
                  scenario === "old"
                    ? {}
                    : { "x-traycer-team-recovery": "pending" },
              });
            }
            if (path.endsWith("/session-grant"))
              return Response.json({
                session_grant: "login-host-token",
                session_grant_expires_in: 3600,
              });
            return new Response(null, { status: 409 });
          });
          const result =
            branch === "device"
              ? (await runDeviceLogin()).result
              : await runTokenLogin();
          expect(result.exitCode).toBe(0);
          expect(result.human).toBe(SIGNED_IN_LINE);
          expect(mocks.hostCredentialProvisioned).toBe(false);
          expect(mocks.streamSockets.length).toBe(held ? 0 : 1);
          if (held)
            expect(
              mocks.fetch.mock.calls.filter(([url]) =>
                String(url).endsWith("/session-grant"),
              ),
            ).toHaveLength(0);
        });
      }
  it("keeps compatible recovery pending through bounded rechecks", async () => {
    await seedRecoveringHost();
    mocks.useActualProvisioning = true;
    mocks.skipFinalHostPassMint = true;
    mocks.hostCredentialCapability = false;

    const { result } = await runDeviceLogin();

    expect(result.exitCode).toBe(0);
    expect(mocks.streamSockets.length).toBeGreaterThan(1);
    expect(result.data).toMatchObject({
      credentialProvision: { kind: "recovery-pending" },
    });
    expect(result.human).toBe(
      `${SIGNED_IN_LINE} Host authorization not confirmed (the host is still recovering) - run \`traycer host doctor\` to see how to fix it.`,
    );
    expect(result.human).not.toContain("update the Traycer CLI");
    expect(
      await readFile(hostTokensPath(config.environment), "utf8"),
    ).toContain("stale-personal-pass");
    expect(mocks.hostCredentialProvisioned).toBe(false);
  }, 40_000);

  it("reports unsupported for a state-carrying incompatible manifest", async () => {
    await seedRecoveringHost();
    mocks.useActualProvisioning = true;
    mocks.skipFinalHostPassMint = true;
    mocks.hostCredentialCapability = false;
    mocks.stateCarryingIncompatibleManifest = true;

    const { result } = await runDeviceLogin();

    expect(result.exitCode).toBe(0);
    expect(mocks.streamSockets.length).toBeGreaterThan(0);
    expect(result.data).toMatchObject({
      credentialProvision: { kind: "unsupported" },
    });
    expect(result.human).toBe(
      `${SIGNED_IN_LINE} Host authorization not confirmed - update the Traycer CLI using your install method, run \`traycer host update\`, then \`traycer login\`.`,
    );
  });

  it("confirms host-owned recovery on a later ack without delegated mint", async () => {
    await writeHostPid(
      process.pid,
      RECOVERING_HOST_ID,
      MINIMUM_HOST_VERSION,
      undefined,
    );
    mocks.useActualProvisioning = true;
    mocks.skipFinalHostPassMint = true;
    mocks.hostCredentialCapability = false;
    mocks.hostCredentialActiveAfterAcks = 2;

    const { result } = await runDeviceLogin();

    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(SIGNED_IN_LINE);
    expect(result.data).toMatchObject({
      credentialProvision: { kind: "active", minted: false },
    });
    expect(mocks.hostCredentialProvisioned).toBe(false);
    expect(
      mocks.fetch.mock.calls.some(([input]) =>
        String(input).includes("/api/v3/hosts/token"),
      ),
    ).toBe(false);
    expect(mocks.streamSockets.length).toBeGreaterThanOrEqual(2);
  });

  it("does not expose the account id when the identity has no email or name", async () => {
    identityMock.mockResolvedValue({
      kind: "valid",
      user: userWith("opaque-user-id", "", ""),
    });

    const { result } = await runDeviceLogin();

    expect(result.human).toBe("Signed in.");
  });

  it("provisions a credential when the running host reports missing", async () => {
    await writeHostPid(process.pid, "host-1", "1.0.0", undefined);

    const { ctx, result } = await runDeviceLogin();

    expectProvisionedWith(result, DEVICE_TOKEN);
    expect(ctx.progress).toHaveBeenCalledWith({
      stage: "host-credential",
      message: "authorizing the running host...",
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    expectOnlyBrowserOpens();
    expect(
      mocks.fetch.mock.calls.filter(
        ([url]) => !String(url).endsWith("/activity"),
      ),
    ).toHaveLength(1);
    expect(
      await readFile(hostTokensPath(config.environment), "utf8"),
    ).toContain("login-host-token");
  });

  it("removes the prior account's host tokens when login switches accounts", async () => {
    await writeHostPid(process.pid, "host-1", "1.0.0", undefined);
    identityMock.mockResolvedValue({
      kind: "valid",
      user: userWith("old-user", "old@traycer.ai", "Old"),
    });
    pollMock.mockResolvedValue({
      kind: "authorized",
      token: familyBearer("old-account-family"),
      refreshToken: "old-refresh-token",
    });
    await loginCommand(makeCtx());

    identityMock.mockResolvedValue({
      kind: "valid",
      user: userWith("new-user", "new@traycer.ai", "New"),
    });
    pollMock.mockResolvedValue({
      kind: "authorized",
      token: familyBearer("new-account-family"),
      refreshToken: "new-refresh-token",
    });
    await loginCommand(makeCtx());

    const tokens = JSON.parse(
      await readFile(hostTokensPath(config.environment), "utf8"),
    );
    expect(tokens.sessions).not.toHaveProperty(
      hostTokenSessionKey("old-user", "old-account-family"),
    );
    expect(tokens.sessions).toEqual(
      expect.objectContaining({
        [hostTokenSessionKey("new-user", "new-account-family")]: {
          "host-1": expect.objectContaining({ token: "login-host-token" }),
        },
      }),
    );
  });

  it.each([
    {
      account: "another",
      userId: "new-user",
      email: "new@traycer.ai",
      name: "New",
    },
    {
      account: "the same",
      userId: signedInIdentity.id,
      email: signedInIdentity.email,
      name: signedInIdentity.name,
    },
  ])(
    "removes cache residue before signing in as $account account",
    async ({ userId, email, name }) => {
      await runDeviceLogin();
      await seedCacheResidue();
      identityMock.mockResolvedValue({
        kind: "valid",
        user: userWith(userId, email, name),
      });

      const { result } = await runDeviceLogin();

      expect(result.exitCode).toBe(0);
      expect(
        (await readCredentialsFile(cliCredentialsPath(config.environment)))
          ?.user.id,
      ).toBe(userId);
      expect(existsSync(cliChatPartCacheDir())).toBe(false);
    },
  );

  it("removes the residue even when the credentials apply but sidecar finalization fails", async () => {
    await runDeviceLogin();
    await seedCacheResidue();
    identityMock.mockResolvedValue({
      kind: "valid",
      user: userWith("new-user", "new@traycer.ai", "New"),
    });
    const path = cliCredentialsPath(config.environment);
    mocks.refuseSidecarFinalize = `${path}.meta.json`;
    try {
      await expect(loginCommand(makeCtx())).rejects.toThrow(
        "sidecar finalization refused",
      );
      expect((await readCredentialsFile(path))?.user.id).toBe("new-user");
      expect(existsSync(cliChatPartCacheDir())).toBe(false);
    } finally {
      mocks.refuseSidecarFinalize = "";
    }
  });

  it("keeps the sign-in result when cache removal fails and tries again on the next login", async () => {
    const { result: expected } = await runDeviceLogin();
    await seedCacheResidue();
    mocks.refuseCacheRemoval = cliChatPartCacheDir();
    try {
      const { result } = await runDeviceLogin();
      expect(result).toEqual(expected);
      expect(existsSync(cliChatPartCacheDir())).toBe(true);
    } finally {
      mocks.refuseCacheRemoval = "";
    }
    await runDeviceLogin();
    expect(existsSync(cliChatPartCacheDir())).toBe(false);
  });

  it("removes the whole cache root and the departing pass when signing out", async () => {
    await runDeviceLogin();
    await mintSavedPass(signedInIdentity.id, DEVICE_TOKEN, "logout-pass");
    await seedCacheResidue();

    const result = await logoutCommand(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(
      await readCredentialsFile(cliCredentialsPath(config.environment)),
    ).toBeNull();
    expect(existsSync(cliChatPartCacheDir())).toBe(false);
    expect(
      (
        await createHostTokenFilePersistence({
          environment: config.environment,
          lockWaitMs: 1_000,
          lockPollIntervalMs: 25,
        }).load()
      ).has(hostTokenSessionKey(signedInIdentity.id, "login-family")),
    ).toBe(false);
  });

  it("passes the departing family to late logout cleanup and preserves the returned family's pass", async () => {
    const oldFamily = "logout-family-old";
    const freshFamily = "logout-family-returned";
    const oldBearer = familyBearer(oldFamily);
    const freshBearer = familyBearer(freshFamily);
    pollMock.mockResolvedValue({
      kind: "authorized",
      token: oldBearer,
      refreshToken: "old-refresh-token",
    });
    await runDeviceLogin();
    await mintSavedPass(signedInIdentity.id, oldBearer, "old-logout-pass");

    const originalForget = cliHostTokens.forgetCliHostTokens;
    const forget = vi
      .spyOn(cliHostTokens, "forgetCliHostTokens")
      .mockImplementation(async (userId, familyId) => {
        pollMock.mockResolvedValue({
          kind: "authorized",
          token: freshBearer,
          refreshToken: "fresh-refresh-token",
        });
        await runDeviceLogin();
        await mintSavedPass(
          signedInIdentity.id,
          freshBearer,
          "fresh-logout-pass",
        );

        const beforeCleanup = JSON.parse(
          await readFile(hostTokensPath(config.environment), "utf8"),
        );
        expect(beforeCleanup.sessions).toHaveProperty(
          hostTokenSessionKey(signedInIdentity.id, oldFamily),
        );
        expect(beforeCleanup.sessions).toHaveProperty(
          hostTokenSessionKey(signedInIdentity.id, freshFamily),
        );
        await originalForget(userId, familyId);
      });
    onTestFinished(() => forget.mockRestore());

    const result = await logoutCommand(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(forget).toHaveBeenCalledWith(signedInIdentity.id, oldFamily);
    const stored = JSON.parse(
      await readFile(hostTokensPath(config.environment), "utf8"),
    );
    expect(stored.sessions).toEqual({
      [hostTokenSessionKey(signedInIdentity.id, freshFamily)]: {
        "host-1": expect.objectContaining({ token: "fresh-logout-pass" }),
      },
    });
  });

  it("retires only the captured pass when logout overlaps a replacement sign-in", async () => {
    const oldFamily = "logout-race-old-family";
    const replacementFamily = "logout-race-replacement-family";
    const oldBearer = familyBearer(oldFamily);
    const replacementBearer = familyBearer(replacementFamily);
    pollMock.mockResolvedValue({
      kind: "authorized",
      token: oldBearer,
      refreshToken: "old-logout-race-refresh",
    });
    await runDeviceLogin();
    await mintSavedPass(signedInIdentity.id, oldBearer, "old-race-pass");

    const revocationStarted = deferred<void>();
    const finishRevocation = deferred<Response>();
    let revocationBody: string | null = null;
    mocks.fetch.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/api/v3/auth/sign-out")) {
        if (typeof init?.body === "string") revocationBody = init.body;
        revocationStarted.resolve();
        return finishRevocation.promise;
      }
      return new Response(null, { status: 204 });
    });
    onTestFinished(() => {
      finishRevocation.resolve(new Response(null, { status: 204 }));
    });

    const logout = logoutCommand(makeCtx()).then(
      (result) => ({ kind: "resolved" as const, result }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    expect(
      await Promise.race([
        revocationStarted.promise.then(() => "started" as const),
        logout.then(() => "completed" as const),
      ]),
    ).toBe("started");

    const replacementStore = createCliCredentialsStore();
    try {
      const replacement = await replacementStore.signIn(
        {
          token: replacementBearer,
          refreshToken: "replacement-logout-race-refresh",
          savedAt: new Date().toISOString(),
          user: {
            id: signedInIdentity.id,
            email: signedInIdentity.email,
            name: signedInIdentity.name,
          },
        },
        false,
        null,
      );
      expect(replacement.outcome).toBe("applied");
    } finally {
      replacementStore.dispose();
    }
    await mintSavedPass(
      signedInIdentity.id,
      replacementBearer,
      "replacement-race-pass",
    );
    const persistence = createHostTokenFilePersistence({
      environment: config.environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
    });
    const savedBeforeLogout = await persistence.load();
    expect(
      savedBeforeLogout
        .get(hostTokenSessionKey(signedInIdentity.id, oldFamily))
        ?.get("host-1"),
    ).toMatchObject({ token: "old-race-pass" });
    expect(
      savedBeforeLogout
        .get(hostTokenSessionKey(signedInIdentity.id, replacementFamily))
        ?.get("host-1"),
    ).toMatchObject({ token: "replacement-race-pass" });
    finishRevocation.resolve(new Response(null, { status: 204 }));

    await expect(logout).resolves.toMatchObject({
      kind: "resolved",
      result: { exitCode: 0, data: { loggedOut: true } },
    });
    expect(JSON.parse(revocationBody ?? "null")).toEqual({
      refreshToken: "old-logout-race-refresh",
    });
    expect(
      (await readCredentialsFile(cliCredentialsPath(config.environment)))
        ?.token,
    ).toBe(replacementBearer);
    const savedAfterLogout = await persistence.load();
    expect(
      savedAfterLogout.has(hostTokenSessionKey(signedInIdentity.id, oldFamily)),
    ).toBe(false);
    expect(
      savedAfterLogout
        .get(hostTokenSessionKey(signedInIdentity.id, replacementFamily))
        ?.get("host-1"),
    ).toMatchObject({ token: "replacement-race-pass" });
    expect(
      existsSync(quarantinePath(cliCredentialsPath(config.environment))),
    ).toBe(false);
  });

  it("stays quiet when the running host already holds a credential", async () => {
    await writeHostPid(process.pid, "host-1", "1.0.0", undefined);
    provisionMock.mockResolvedValue({ kind: "active", minted: false });

    const result = await loginCommand(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(SIGNED_IN_LINE);
    expect(result.data).toEqual(
      signedInData({ kind: "active", minted: false }),
    );
    expect(provisionMock).toHaveBeenCalledTimes(1);
  });

  it("dials nothing when no pid record is published", async () => {
    const result = await loginCommand(makeCtx());

    expectUndialed(result);
    expectOnlyBrowserOpens();
  });

  it("dials nothing when the published pid is dead", async () => {
    await writeHostPid(findDeadPid(), "host-1", "1.0.0", undefined);

    const result = await loginCommand(makeCtx());

    expectUndialed(result);
    expectOnlyBrowserOpens();
  });

  it("keeps exit 0 and names traycer host doctor when the running host is unreachable", async () => {
    const startedAt = performance.now();
    await writeHostPid(process.pid, "host-1", "1.0.0", undefined);
    provisionMock.mockResolvedValue({ kind: "unreachable" });

    const result = await loginCommand(makeCtx());
    console.info(
      `[timing] login-host-unreachable command-settled-at=${performance.now().toFixed(1)} elapsed=${(performance.now() - startedAt).toFixed(1)}ms`,
    );

    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(UNREACHABLE_LINE);
    expect(result.data).toEqual(signedInData({ kind: "unreachable" }));
    expect(provisionMock).toHaveBeenCalledTimes(1);
  });

  it("names the team's membership refusal and keeps exit 0 when this account is not a member", async () => {
    await writeHostPid(process.pid, "host-1", "1.0.0", undefined);
    provisionMock.mockResolvedValue({ kind: "not-a-member" });

    const result = await loginCommand(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(NOT_A_MEMBER_LINE);
    expect(result.data).toEqual(signedInData({ kind: "not-a-member" }));
    expect(provisionMock).toHaveBeenCalledTimes(1);
  });

  it("token login provisions a credential when the running host reports missing", async () => {
    await writeHostPid(process.pid, "host-1", "1.0.0", undefined);

    const result = await runTokenLogin();

    expectProvisionedWith(result, TOKEN_LOGIN_BEARER);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("token login dials nothing when no pid record is published", async () => {
    const result = await runTokenLogin();

    expectUndialed(result);
    expect(spawnMock).not.toHaveBeenCalled();
  });
});

describe("manual host start uses a stored sign-in without prompting", () => {
  async function runManualStart(ctx: CommandContext): Promise<void> {
    runHostStartMock.mockImplementation(async (_options, injected) => {
      const onHostStarted = injected.onHostStarted;
      if (onHostStarted !== null && onHostStarted !== undefined) {
        await onHostStarted();
      }
    });
    await runHostStartCommand(
      ctx,
      { environment: config.environment, cwd: null },
      {},
    );
  }

  it("uses the sign-in just stored by login and reports the real probe outcome", async () => {
    await runTokenLogin();
    const baseCtx = makeCtx();
    const debug = vi.fn();
    const ctx: CommandContext = {
      ...baseCtx,
      runtime: { ...baseCtx.runtime, logger: { ...noopLogger, debug } },
    };

    await runManualStart(ctx);

    expect(runHostStartMock).toHaveBeenCalledTimes(1);
    expect(runHostStartMock.mock.calls[0]?.[0]).toEqual({
      environment: config.environment,
      cwd: null,
    });
    expect(runHostStartMock.mock.calls[0]?.[1].onHostStarted).toEqual(
      expect.any(Function),
    );
    expect(provisionMock).toHaveBeenCalledTimes(1);
    expect(provisionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: config.environment,
        auth: expect.objectContaining({ token: TOKEN_LOGIN_BEARER }),
      }),
    );
    expect(ctx.output.humanRequired).toHaveBeenCalledWith("host authorized");
    expect(ctx.output.emitResult).not.toHaveBeenCalled();
    expect(ctx.progress).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(
      "Host credential provisioning settled",
      expect.objectContaining({
        environment: config.environment,
        credentialProvision: { kind: "active", minted: true },
      }),
    );
  });

  it("keeps a caught probe diagnostic out of warning and info logs", async () => {
    const diagnostic =
      "credential-probe-marker path=/private/test/credentials body=distinctive";
    await runTokenLogin();
    provisionMock.mockRejectedValueOnce(new Error(diagnostic));
    const baseCtx = makeCtx();
    const warn = vi.fn();
    const info = vi.fn();
    const debug = vi.fn();
    const ctx: CommandContext = {
      ...baseCtx,
      runtime: {
        ...baseCtx.runtime,
        logger: { ...noopLogger, warn, info, debug },
      },
    };

    await runManualStart(ctx);

    expect(provisionMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Host credential provisioning threw; the command itself was unaffected",
      { kind: "error" },
    );
    expect(info).toHaveBeenCalledWith("Host credential provisioning settled", {
      environment: config.environment,
      outcome: "error",
    });
    expect(
      JSON.stringify({ warning: warn.mock.calls, info: info.mock.calls }),
    ).not.toContain(diagnostic);
    expect(JSON.stringify(debug.mock.calls)).toContain(diagnostic);
    expect(ctx.output.humanRequired).toHaveBeenCalledWith(
      "host authorization not confirmed - run " +
        String.fromCharCode(96) +
        "traycer host doctor" +
        String.fromCharCode(96) +
        " to see how to fix it",
    );
    expect(ctx.output.emitResult).not.toHaveBeenCalled();
  });

  it("keeps manual-start JSON stdout free of probe diagnostics and result envelopes", async () => {
    const diagnostic =
      "manual-json-probe-marker path=/private/test/credentials body=distinctive";
    await runTokenLogin();
    provisionMock.mockImplementationOnce(async () => {
      console.debug(diagnostic);
      return { kind: "active", minted: true };
    });
    const ctx = makeCtxWithJson(true);
    const originalConsole = {
      log: console.log,
      info: console.info,
      debug: console.debug,
    };
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
      callback: (() => void) | undefined,
    ) => {
      stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      if (typeof callback === "function") callback();
      return true;
    }) as never);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
      chunk: string | Uint8Array,
      callback: (() => void) | undefined,
    ) => {
      stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      if (typeof callback === "function") callback();
      return true;
    }) as never);
    try {
      await runManualStart(ctx);
    } finally {
      console.log = originalConsole.log;
      console.info = originalConsole.info;
      console.debug = originalConsole.debug;
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }

    const stdout = stdoutChunks.join("");
    expect(stdout).not.toContain(diagnostic);
    expect(stdout.trim()).toBe("");
    expect(stderrChunks.join("")).toContain(diagnostic);
    expect(ctx.progress).not.toHaveBeenCalled();
    expect(ctx.output.emitResult).not.toHaveBeenCalled();
  });

  it("keeps an already credentialed host quiet instead of minting another credential", async () => {
    await runTokenLogin();
    provisionMock.mockResolvedValue({ kind: "active", minted: false });
    const ctx = makeCtx();

    await runManualStart(ctx);

    expect(provisionMock).toHaveBeenCalledTimes(1);
    expect(ctx.output.humanRequired).not.toHaveBeenCalled();
    expect(ctx.output.emitResult).not.toHaveBeenCalled();
  });

  it("leaves a signed-out manual start alone without opening a sign-in flow", async () => {
    const ctx = makeCtx();

    await runManualStart(ctx);

    expect(startAuthMock).not.toHaveBeenCalled();
    expect(pollMock).not.toHaveBeenCalled();
    expect(provisionMock).not.toHaveBeenCalled();
    expect(ctx.output.humanRequired).not.toHaveBeenCalled();
    expect(ctx.output.emitResult).not.toHaveBeenCalled();
  });

  it("does not provision from a service-manager start identity", async () => {
    const ctx = makeCtx();
    await runHostStartCommand(
      ctx,
      {
        environment: config.environment,
        cwd: null,
        serviceLabel: "ai.traycer.host",
        adoptionNonce: null,
      },
      {},
    );

    expect(runHostStartMock.mock.calls[0]?.[1].onHostStarted).toBeNull();
    expect(provisionMock).not.toHaveBeenCalled();
  });

  it("does not provision from an authorized reclaim probe identity", async () => {
    const ctx = makeCtx();
    await runHostStartCommand(
      ctx,
      {
        environment: config.environment,
        cwd: null,
        probe: {
          transitionId: "transition-1",
          probeNonce: "probe-1",
          serviceLabel: "ai.traycer.host",
        },
      },
      {},
    );

    expect(runHostStartMock.mock.calls[0]?.[1].onHostStarted).toBeNull();
    expect(provisionMock).not.toHaveBeenCalled();
  });
});
