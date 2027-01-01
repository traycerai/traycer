import {
  createCredentialsMutationStore,
  type SignInFileChange,
} from "@traycer/protocol/config/credentials-mutation";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { hostEnrollmentRecordPath } from "../../store/paths";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { runDeviceAuthFlow } from "../login-flow";
import type { CommandContext } from "../../runner/runner";
import type { RuntimeContext } from "../../runner/runtime";
import { noopLogger } from "../../logger";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { config } from "../../config";
import {
  startDeviceAuthorization,
  pollDeviceToken,
  type DeviceAuthorizationResult,
} from "../../../../shared/auth/device-auth";
import { validateAuthTokenIdentityAccessOnly } from "../../../../shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// `traycer login` (interactive device flow) migrated to §7: after the device
// poll mints a pair, validate it ACCESS-ONLY (no refresh — a minted token that
// fails is a genuine rejection) and persist through the locked store's `signIn`.
// Stub device transport, disk access and browser launch. Keep the identity
// projection real.
const { fakeStore, signInMock, runInStore } = vi.hoisted(() => {
  const signInMock = vi.fn();
  return {
    runInStore:
      vi.fn<(fn: (store: unknown) => Promise<unknown>) => Promise<unknown>>(),
    signInMock,
    fakeStore: {
      read: vi.fn(),
      rotate: vi.fn(),
      signIn: signInMock,
      signOut: vi.fn(),
      updateProfile: vi.fn(),
      guardedSignIn: vi.fn(),
      migrateFirstWrite: vi.fn(),
      hasPendingContinuation: () => false,
      dispose: vi.fn(),
    },
  };
});

vi.mock("../../../../shared/auth/device-auth", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/device-auth")
    >();
  return {
    ...actual,
    startDeviceAuthorization: vi.fn(),
    pollDeviceToken: vi.fn(),
  };
});

vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return { ...actual, validateAuthTokenIdentityAccessOnly: vi.fn() };
});

vi.mock("../../store/credentials-store", () => ({
  createCliCredentialsStore: () => fakeStore,
  runWithCliStore: runInStore,
  withCommitRetry: (op: () => unknown) => op(),
}));

vi.mock("../../internal/cli-host-tokens", () => ({
  forgetCliHostTokens: vi.fn(async () => undefined),
}));

// The best-effort browser open must never spawn a real process in tests.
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

function makeCtx(): CommandContext {
  const runtime: RuntimeContext = {
    json: false,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: false,
    environment: "production",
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

function userWith(id: string, email: string, name: string): AuthenticatedUser {
  const base = createAuthenticatedUserFixture(undefined);
  return { ...base, user: { ...base.user, id, email, name } };
}

const signedInUser = userWith("u1", "ada@traycer.ai", "Ada");

const authorizedDevice: DeviceAuthorizationResult = {
  kind: "started",
  deviceCode: "device-code",
  userCode: "ABCD-1234",
  verificationUri: "https://app.traycer.ai/device",
  verificationUriComplete: "https://app.traycer.ai/device?code=ABCD-1234",
  intervalSeconds: 0,
  expiresInSeconds: 3600,
};

beforeEach(() => {
  vi.clearAllMocks();
  runInStore.mockImplementation((fn) => fn(fakeStore));
  fakeStore.read.mockResolvedValue(null);
  // The poll loop sleeps the (RFC 8628-clamped, ~5s) interval before its first
  // poll; fake timers let each test advance past it instead of really waiting.
  vi.useFakeTimers();
  startAuthMock.mockResolvedValue(authorizedDevice);
  pollMock.mockResolvedValue({
    kind: "authorized",
    token: "minted-bearer",
    refreshToken: "minted-refresh",
  });
  identityMock.mockResolvedValue({ kind: "valid", user: signedInUser });
  signInMock.mockResolvedValue({
    outcome: "applied",
    credentials: null,
    rejection: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("runDeviceAuthFlow", () => {
  it("rejects JSON sign-in without progress before requesting a device code", async () => {
    const ctx = makeCtx();
    startAuthMock.mockRejectedValue(
      new Error("Unexpected authorization request"),
    );
    await expect(
      runDeviceAuthFlow(
        {
          ...ctx,
          runtime: { ...ctx.runtime, json: true, noProgress: true },
        },
        "login",
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "Omit --no-progress so JSON sign-in can show the approval link and code.",
    });
    expect(startAuthMock).not.toHaveBeenCalled();
    expect(pollMock).not.toHaveBeenCalled();
  });

  it.each(["login", "install"] as const)(
    "retains only an interactive login approval after another window saves and cancels (%s)",
    async (source) => {
      const directory = dirname(hostEnrollmentRecordPath(config.environment));
      const marker = join(directory, "needs-reauth.json");
      const confirmation = join(directory, "host-takeover.json");
      const hostId = randomUUID(),
        intentId = randomUUID();
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        marker,
        JSON.stringify({
          version: 1,
          reason: "refresh-rejected",
          since: "now",
          superseded: { hostId, ownerId: "u1", kind: "damaged" },
        }),
        { flag: "wx", mode: 0o600 },
      );
      try {
        const started = Promise.withResolvers<void>();
        startAuthMock.mockImplementationOnce(async () => {
          started.resolve();
          return authorizedDevice;
        });
        pollMock.mockResolvedValueOnce({
          kind: "authorized",
          token: "minted-bearer",
          refreshToken: "minted-refresh",
          takeoverIntentId: intentId,
        });
        const credentialsPath = join(directory, randomUUID());
        const store = createCredentialsMutationStore({
          paths: {
            credentialsPath,
            metaPath: credentialsPath + ".meta.json",
            lockPath: credentialsPath + ".lock",
          },
          onDiskPressure: null,
          refresh: async () => {
            throw new Error("unexpected refresh");
          },
          lockWaitMs: 1000,
          lockPollIntervalMs: 25,
          continuationRetryMs: 1000,
        });
        const pending = {
          token: randomUUID(),
          refreshToken: randomUUID(),
          savedAt: new Date().toISOString(),
          user: { id: "u1", email: "fixture@example.invalid", name: "fixture" },
        };
        let save: SignInFileChange | null = null;
        runInStore
          .mockImplementation((fn) => fn(store))
          .mockImplementationOnce(async (fn) => {
            const value = await fn(store);
            // A second window commits provisionally as soon as the CLI lets go.
            await store.signInObserved(pending, (change) => {
              save = change;
            });
            return value;
          });
        const result = runDeviceAuthFlow(makeCtx(), source);
        await started.promise;
        await vi.advanceTimersByTimeAsync(10000);
        const login = await result;
        const undo = await store.signOutIfAccount({
          accountId: "u1",
          expectedToken: pending.token,
          cancellation: () => ({
            owner: {
              accountId: "u1",
              token: pending.token,
              legacyEmail: pending.user.email,
            },
            save,
          }),
          signal: null,
          onRemoved: () => {},
          onDiscarded: () => {},
        });
        expect(undo).toMatchObject({
          kind: "kept",
          credentials: {
            token: "minted-bearer",
            refreshToken: "minted-refresh",
          },
        });
        store.dispose();
        expect(login.confirmedTakeover).toBe(
          source === "login" ? true : undefined,
        );
        const scope = startAuthMock.mock.calls[0][1].takeover;
        if (source === "install") {
          expect(scope).toBeUndefined();
          expect(existsSync(confirmation)).toBe(false);
          return;
        }
        expect(scope).toMatchObject({
          hostId,
          purpose: "personal",
          attemptId: expect.any(String),
        });
        expect(JSON.parse(readFileSync(confirmation, "utf8"))).toMatchObject({
          intentId,
          attemptId: scope?.attemptId,
        });
      } finally {
        rmSync(marker, { force: true });
        rmSync(confirmation, { force: true });
      }
    },
  );

  it("validates the minted pair access-only, signs in via the locked store, and returns the user", async () => {
    const promise = runDeviceAuthFlow(makeCtx(), "install");
    // Advance past the pre-poll interval sleep so the single mocked `authorized`
    // poll resolves the flow.
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await promise;

    // The freshly-minted access token is validated WITHOUT a refresh.
    expect(identityMock).toHaveBeenCalledWith(
      expect.any(String),
      "minted-bearer",
      null,
    );
    expect(signInMock).toHaveBeenCalledTimes(1);
    const credentials = signInMock.mock.calls[0][0];
    expect(credentials.token).toBe("minted-bearer");
    expect(credentials.refreshToken).toBe("minted-refresh");
    expect(credentials.user).toEqual({
      id: "u1",
      email: "ada@traycer.ai",
      name: "Ada",
    });
    // `signIn` is unconditional (clears any tombstone) — an interactive sign-in
    // always carries a fresh refresh token, so it never asks the locked store
    // to preserve the on-disk one.
    expect(signInMock.mock.calls[0][1]).toBe(false);
    expect(signInMock.mock.calls[0][2]).toBeNull();
    expect(result).toEqual({
      token: "minted-bearer",
      user: { id: "u1", email: "ada@traycer.ai", name: "Ada" },
      authnBaseUrl: config.authnBaseUrl,
    });
  });

  it("throws UNEXPECTED when the store cannot persist the sign-in", async () => {
    signInMock.mockResolvedValue({
      outcome: "commit-failed",
      credentials: null,
      rejection: null,
    });
    const promise = runDeviceAuthFlow(makeCtx(), "install").catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await promise;
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).code).toBe(CLI_ERROR_CODES.UNEXPECTED);
  });

  it("throws AUTH_REJECTED without signing in when the minted token fails validation", async () => {
    identityMock.mockResolvedValue({ kind: "rejected" });
    const promise = runDeviceAuthFlow(makeCtx(), "install").catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await promise;
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    // A minted-but-rejected token is a genuine rejection, not an expiry to spend
    // past — no refresh, no store write.
    expect(signInMock).not.toHaveBeenCalled();
  });

  it("throws AUTH_NETWORK without polling when device authorization cannot reach authn", async () => {
    startAuthMock.mockResolvedValue({
      kind: "network-error",
      cause: { kind: "transport", code: "other" },
    });
    const err = await runDeviceAuthFlow(makeCtx(), "install").catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
    expect(pollMock).not.toHaveBeenCalled();
    expect(signInMock).not.toHaveBeenCalled();
  });
});
