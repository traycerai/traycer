import { stubHome } from "../../../../../scripts/test-home";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type {
  CredentialsMutationStore,
  MutationResult,
} from "@traycer/protocol/config/credentials-mutation";
import {
  hostTokenSessionKey,
  serializeHostTokenFile,
} from "@traycer-clients/shared/auth/host-token-store";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import { fakeCredentialsMutationStore } from "../../__tests__/support/credentials-mutation-store";

// Native Packaging runner-discipline migration: every runner-aware
// command (logout, config env set/delete, config shell set/reset,
// cli re-anchor, host uninstall) must emit exactly one terminal
// `result` event in JSON mode and route errors through `cliError(...)`
// with a stable machine-readable code. The runner - not the command -
// owns process.exit and the NDJSON envelope.
//
// This file pins the behaviour of the commands the legacy-JSON
// migration ticket added/touched. It mirrors the harness shape of
// `legacy-json-migration.test.ts` so future drift in the runner
// contract surfaces in the same way across the suite.

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// `store/paths` binds its home root from `os.homedir()` at module load.
// Keep the environment mutation below, but redirect `homedir()` too.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

let workHome: string;
let exitSpy: MockInstance;
let stdoutSpy: MockInstance;
let stderrSpy: MockInstance;
let stdoutChunks: string[];
let stderrChunks: string[];

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 404 }),
  );
  workHome = mkdtempSync(join(tmpdir(), "traycer-runner-disc-test-"));
  osHome.current = workHome;
  stubHome(workHome, vi);
  stdoutChunks = [];
  stderrChunks = [];
  const testStdoutChunks = stdoutChunks;
  const testStderrChunks = stderrChunks;
  // `write`'s completion callback is load-bearing, not decoration: the
  // runner awaits it (via `flushStdio`) before `process.exit` so a terminal
  // NDJSON line larger than the 64 KiB pipe buffer is not truncated on the
  // way to Desktop. A stub that swallows the callback would leave that
  // flush waiting on a write that never reports completion, so invoke it.
  stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
    chunk: string | Uint8Array,
    callback: (() => void) | undefined,
  ) => {
    testStdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
    if (callback !== undefined) callback();
    return true;
  }) as never);
  stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
    callback: (() => void) | undefined,
  ) => {
    testStderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
    if (callback !== undefined) callback();
    return true;
  }) as never);
  exitSpy = vi.spyOn(process, "exit").mockImplementation(((
    code: number | undefined,
  ) => {
    throw new Error(`__test_exit_${code ?? 0}`);
  }) as never);
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(workHome, { recursive: true, force: true });
  // The runner now signals failure by SETTING `process.exitCode` rather than
  // calling `process.exit`, so a test that drives a failing command leaves it
  // set on this very process. Left behind, vitest exits non-zero with every
  // test green - a red suite with nothing to point at. Clear it here so no
  // individual test has to remember.
  process.exitCode = undefined;
  stdoutSpy.mockRestore();
  stderrSpy.mockRestore();
  exitSpy.mockRestore();
  vi.restoreAllMocks();
});

beforeAll(async () => {
  await import("../../runner/runner");
  await import("../logout");
  await import("@traycer-clients/shared/auth/host-token-file");
});

interface ParsedRunnerOutput {
  readonly stdoutLines: readonly string[];
  readonly envelopes: ReadonlyArray<Record<string, unknown>>;
  readonly terminal: Record<string, unknown> | null;
  readonly exitCode: number;
}

function joined(chunks: readonly string[]): string {
  return chunks.join("");
}

async function runAndCapture(
  fn: () => Promise<void>,
): Promise<ParsedRunnerOutput> {
  const testStdoutChunks = stdoutChunks;
  // The runner records its code on `process.exitCode` and lets the loop drain
  // instead of calling `process.exit` (see runner/exit.ts). Snapshot and
  // RESTORE it around the run: a leaked non-zero value would otherwise make
  // the vitest process itself exit non-zero with every test green.
  const priorExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await fn();
  } catch (err) {
    process.exitCode = priorExitCode;
    if (err instanceof Error && err.message.startsWith("__test_exit_")) {
      // Deliberately fatal rather than translated. This harness USED to report
      // the thrown code as the run's exit code, which meant every
      // `expect(out.exitCode)` below passed under either implementation - so
      // none of them was evidence for int#4840's drain fix. Reaching
      // `process.exit` is now the failure, because on win32 that is the
      // teardown abort coming back.
      throw new Error(
        `${err.message.replace("__test_exit_", "process.exit(")}) was called: the runner must record process.exitCode and let the loop drain, never exit abruptly`,
      );
    }
    throw err;
  }
  const exitCode = typeof process.exitCode === "number" ? process.exitCode : 0;
  process.exitCode = priorExitCode;
  const stdout = joined(testStdoutChunks);
  const stdoutLines = stdout.split("\n").filter((l) => l.length > 0);
  const envelopes: Record<string, unknown>[] = [];
  for (const line of stdoutLines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed !== null && typeof parsed === "object") {
      envelopes.push(parsed as Record<string, unknown>);
    }
  }
  let terminal: Record<string, unknown> | null = null;
  for (const env of envelopes) {
    if (env.type === "result") terminal = env;
  }
  return { stdoutLines, envelopes, terminal, exitCode };
}

async function runJsonCommand(
  fn: import("../../runner/runner").CommandFn,
): Promise<ParsedRunnerOutput> {
  const { runCommand } = await import("../../runner/runner");
  return runAndCapture(async () => {
    await runCommand(fn, {
      json: true,
      quiet: null,
      noProgress: null,
      noBootstrap: null,
    });
  });
}

async function runHumanCommand(
  fn: import("../../runner/runner").CommandFn,
): Promise<ParsedRunnerOutput> {
  const { runCommand } = await import("../../runner/runner");
  return runAndCapture(async () => {
    await runCommand(fn, {
      json: null,
      quiet: null,
      noProgress: null,
      noBootstrap: null,
    });
  });
}

function assertSingleTerminalResult(out: ParsedRunnerOutput): void {
  const resultIndices: number[] = [];
  out.envelopes.forEach((env, idx) => {
    if (env.type === "result") resultIndices.push(idx);
  });
  expect(
    resultIndices.length,
    `expected exactly one terminal 'result' event, got ${resultIndices.length}`,
  ).toBe(1);
  expect(resultIndices[0]).toBe(out.envelopes.length - 1);
}

const LOGOUT_FAMILY_ID = "logout-family";
const LOGOUT_SIGN_IN_TOKEN = (() => {
  const segment = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${segment({ alg: "none" })}.${segment({
    exp: 1_900_000_000,
    familyId: LOGOUT_FAMILY_ID,
    iat: 1_800_000_000,
  })}.`;
})();

// ----------------------------- logoutCommand ----------------------------

// `traycer logout` now signs out through the locked mutation store (§7): a
// pre-read decides `loggedOut`, and `signOut` deletes-under-lock + tombstones.
// Mock the store-factory helpers so the runner contract is exercised without
// touching disk.
function mockLogoutStore(args: {
  readonly hadSession: boolean;
  readonly signOut: MutationResult;
}): CredentialsMutationStore {
  const store: CredentialsMutationStore = fakeCredentialsMutationStore({
    read: async () =>
      args.hadSession
        ? {
            token: LOGOUT_SIGN_IN_TOKEN,
            refreshToken: "r",
            savedAt: "2026-01-01T00:00:00.000Z",
            user: { id: "u1", email: "a@b.c", name: "A" },
          }
        : null,
    signOut: vi.fn(async () => args.signOut),
  });
  vi.doMock("../../store/credentials-store", async (importOriginal) => {
    const actual =
      await importOriginal<typeof import("../../store/credentials-store")>();
    return {
      ...actual,
      runWithCliStore: <T>(fn: (s: CredentialsMutationStore) => Promise<T>) =>
        fn(store),
      withCommitRetry: <T>(op: () => Promise<T>) => op(),
    };
  });
  return store;
}

const DELETED: MutationResult = {
  outcome: "deleted",
  credentials: null,
  rejection: null,
  diskPressure: null,
};

describe("logoutCommand runner contract", () => {
  it("ends the server session before deleting credentials without changing JSON output", async () => {
    const store = mockLogoutStore({ hadSession: true, signOut: DELETED });
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      started.resolve();
      return response.promise;
    });
    const { logoutCommand } = await import("../logout");
    const { config } = await import("../../config");
    const completion = runJsonCommand(logoutCommand);
    await started.promise;
    expect(store.signOut).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledWith(
      `${config.authnBaseUrl}/api/v3/auth/sign-out`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ refreshToken: "r" }),
        headers: { "Content-Type": "application/json" },
        redirect: "manual",
      }),
    );
    response.resolve(new Response(null, { status: 204 }));
    const out = await completion;
    expect(store.signOut).toHaveBeenCalledExactlyOnceWith(
      null,
      LOGOUT_SIGN_IN_TOKEN,
    );
    assertSingleTerminalResult(out);
  });

  it("removes the signed-out account's host-only tokens", async () => {
    mockLogoutStore({ hadSession: true, signOut: DELETED });
    const { config } = await import("../../config");
    const { hostTokensPath } =
      await import("@traycer-clients/shared/auth/host-token-file");
    const familyId = readAccessTokenFamilyId(LOGOUT_SIGN_IN_TOKEN);
    if (familyId === null)
      throw new Error("the signed-in credentials must carry a family");
    const departedPartition = hostTokenSessionKey("u1", familyId);
    const returnedPartition = hostTokenSessionKey("u1", "returned-family");
    const expiresAtMs = Date.now() + 60_000;
    const tokenPath = hostTokensPath(config.environment);
    mkdirSync(dirname(tokenPath), { recursive: true, mode: 0o700 });
    writeFileSync(
      tokenPath,
      JSON.stringify(
        serializeHostTokenFile(
          new Map([
            [
              departedPartition,
              new Map([["host-1", { token: "host-only", expiresAtMs }]]),
            ],
            [
              returnedPartition,
              new Map([["host-2", { token: "returned-pass", expiresAtMs }]]),
            ],
          ]),
        ),
      ),
      { mode: 0o600 },
    );

    const { logoutCommand } = await import("../logout");
    const out = await runJsonCommand(logoutCommand);

    assertSingleTerminalResult(out);
    expect(
      JSON.parse(readFileSync(hostTokensPath(config.environment), "utf8")),
    ).toEqual(
      serializeHostTokenFile(
        new Map([
          [
            returnedPartition,
            new Map([["host-2", { token: "returned-pass", expiresAtMs }]]),
          ],
        ]),
      ),
    );
  });

  it("JSON mode: emits a single ok result with loggedOut=true when a session existed", async () => {
    mockLogoutStore({ hadSession: true, signOut: DELETED });
    const { logoutCommand } = await import("../logout");
    const out = await runJsonCommand(logoutCommand);
    assertSingleTerminalResult(out);
    expect(out.exitCode).toBe(0);
    expect(out.terminal).toMatchObject({
      type: "result",
      status: "ok",
      data: { loggedOut: true },
    });
  });

  it("JSON mode: data.chatCache carries the path, cleared=true, error=null on a successful cache clear, and the deprecated chatCacheCleared alias agrees", async () => {
    mockLogoutStore({ hadSession: true, signOut: DELETED });
    const { cliChatPartCacheDir } = await import("../../store/paths");
    const { logoutCommand } = await import("../logout");
    const out = await runJsonCommand(logoutCommand);
    assertSingleTerminalResult(out);
    expect(out.exitCode).toBe(0);
    expect(out.terminal).toMatchObject({
      status: "ok",
      data: {
        chatCache: { path: cliChatPartCacheDir(), cleared: true, error: null },
        // Deprecated alias, kept for scripts written against the old shape -
        // it must stay in lockstep with `chatCache.cleared` rather than drift
        // or get dropped silently.
        chatCacheCleared: true,
      },
    });
  });

  it("human mode: names the cache directory on a successful cache clear", async () => {
    mockLogoutStore({ hadSession: true, signOut: DELETED });
    const { cliChatPartCacheDir } = await import("../../store/paths");
    const cacheDir = cliChatPartCacheDir();
    const { logoutCommand } = await import("../logout");
    const out = await runHumanCommand(logoutCommand);
    expect(out.terminal).toBeNull();
    expect(joined(stdoutChunks)).toContain(cacheDir);
    expect(out.exitCode).toBe(0);
  });

  it("JSON mode: a failed cache clear now exits 1 (not signed-in failure), data.loggedOut still true, chatCache reports cleared=false with the error, and the alias agrees", async () => {
    mockLogoutStore({ hadSession: true, signOut: DELETED });
    vi.doMock("../../store/chat-part-cache", () => ({
      clearDiskChatPartCache: async () =>
        new Error("EACCES: permission denied"),
    }));
    const { cliChatPartCacheDir } = await import("../../store/paths");
    const { logoutCommand } = await import("../logout");
    const out = await runJsonCommand(logoutCommand);
    assertSingleTerminalResult(out);
    // The sign-out itself landed - only the cache cleanup did not - so this is
    // still `status: "ok"` with `data.loggedOut: true`, not an error envelope.
    // But the exit code flips to 1: an unattended `logout && hand-over` must
    // not treat "content still on disk" as a clean hand-off.
    expect(out.exitCode).toBe(1);
    expect(out.terminal).toMatchObject({
      status: "ok",
      data: {
        loggedOut: true,
        chatCache: {
          path: cliChatPartCacheDir(),
          cleared: false,
          error: "EACCES: permission denied",
        },
        chatCacheCleared: false,
      },
    });
    vi.doUnmock("../../store/chat-part-cache");
  });

  it("human mode: names the directory to delete by hand when the cache clear fails, exits 1, and still leads with 'Logged out.'", async () => {
    mockLogoutStore({ hadSession: true, signOut: DELETED });
    vi.doMock("../../store/chat-part-cache", () => ({
      clearDiskChatPartCache: async () =>
        new Error("EACCES: permission denied"),
    }));
    const { cliChatPartCacheDir } = await import("../../store/paths");
    const cacheDir = cliChatPartCacheDir();
    const { logoutCommand } = await import("../logout");
    const out = await runHumanCommand(logoutCommand);
    expect(out.terminal).toBeNull();
    const line = joined(stdoutChunks);
    expect(line).toContain("Logged out.");
    expect(line).toContain(cacheDir);
    expect(line).toContain("could not be removed");
    expect(out.exitCode).toBe(1);
    vi.doUnmock("../../store/chat-part-cache");
  });

  it("JSON mode: emits a single ok result with loggedOut=false when nothing was on disk", async () => {
    const store = mockLogoutStore({ hadSession: false, signOut: DELETED });
    const { logoutCommand } = await import("../logout");
    const out = await runJsonCommand(logoutCommand);
    assertSingleTerminalResult(out);
    expect(out.exitCode).toBe(0);
    expect(out.terminal).toMatchObject({
      status: "ok",
      data: { loggedOut: false },
    });
    // logout always advances the tombstone via signOut, even when nothing was on
    // disk — so a racing first-write can't resurrect a just-signed-out session.
    expect(store.signOut).toHaveBeenCalledExactlyOnceWith(null, null);
  });

  it("human mode: prints 'Logged out.' when a session existed", async () => {
    mockLogoutStore({ hadSession: true, signOut: DELETED });
    const { logoutCommand } = await import("../logout");
    const out = await runHumanCommand(logoutCommand);
    expect(out.terminal).toBeNull();
    expect(joined(stdoutChunks)).toContain("Logged out.");
    expect(out.exitCode).toBe(0);
  });

  it("human mode: prints 'Not logged in.' when nothing was on disk", async () => {
    mockLogoutStore({ hadSession: false, signOut: DELETED });
    const { logoutCommand } = await import("../logout");
    const out = await runHumanCommand(logoutCommand);
    expect(out.terminal).toBeNull();
    expect(joined(stdoutChunks)).toContain("Not logged in.");
    expect(out.exitCode).toBe(0);
  });

  it("drops the content-addressed chat-part cache", async () => {
    mockLogoutStore({ hadSession: true, signOut: DELETED });
    const { cliChatPartCacheDir } = await import("../../store/paths");
    const cacheDir = cliChatPartCacheDir();
    const digest = "ab".padEnd(64, "c");
    const entry = join(cacheDir, digest.slice(0, 2), digest);
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "a published shard's bytes");
    // The injected state, OBSERVED before the act. Without this the assertion
    // after would pass just as well against a cache directory that never
    // existed, which is precisely the shape of a test that proves nothing.
    expect(existsSync(entry)).toBe(true);

    const { logoutCommand } = await import("../logout");
    const out = await runJsonCommand(logoutCommand);

    expect(out.exitCode).toBe(0);
    // Leaving the account means leaving the content. Every entry is a copy of
    // bytes the cloud still holds, so this costs one cold read and nothing else.
    expect(existsSync(entry)).toBe(false);
  });

  it("keeps the chat-part cache when the sign-out delete fails", async () => {
    mockLogoutStore({
      hadSession: true,
      signOut: {
        outcome: "commit-failed",
        credentials: null,
        rejection: null,
        diskPressure: null,
      },
    });
    const { cliChatPartCacheDir } = await import("../../store/paths");
    const digest = "de".padEnd(64, "f");
    const entry = join(cliChatPartCacheDir(), digest.slice(0, 2), digest);
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "a published shard's bytes");
    expect(existsSync(entry)).toBe(true);

    const { logoutCommand } = await import("../logout");
    const out = await runJsonCommand(logoutCommand);

    // The credential was NOT cleared, so the session did not end and the
    // content is still this user's. The clear rides the confirmed path.
    expect(out.exitCode).toBe(1);
    expect(existsSync(entry)).toBe(true);
  });

  it("JSON mode: emits a single error envelope (UNEXPECTED) when the sign-out delete fails", async () => {
    mockLogoutStore({
      hadSession: true,
      signOut: {
        outcome: "commit-failed",
        credentials: null,
        rejection: null,
        diskPressure: null,
      },
    });
    const { logoutCommand } = await import("../logout");
    const out = await runJsonCommand(logoutCommand);
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({ status: "error" });
    const error = out.terminal?.error as Record<string, unknown>;
    expect(error.code).toBe("E_UNEXPECTED");
    expect(out.exitCode).toBe(1);
    // The message must not claim the session survived. `commitMutation`
    // records the sign-out before its delete, so a `commit-failed` can leave
    // that record for a later acquisition to complete - "could not confirm" is
    // the whole of what is known here.
    expect(String(error.message)).toContain("could not confirm");
    expect(String(error.message)).toContain(
      "may or may not still be signed in",
    );
    expect(error.details).toMatchObject({ signOutOutcome: "commit-failed" });
  });
});

// A save asks for a sign-in; the helper is imported late so `store/paths` binds
// under this case's home.
async function signInPerson(): Promise<void> {
  const { seedStoredSignIn } =
    await import("../../__tests__/support/stored-sign-in");
  await seedStoredSignIn("test-token", "user-1");
}

// ----------------------- buildConfigEnvSetCommand -----------------------

describe("buildConfigEnvSetCommand validation", () => {
  beforeEach(signInPerson);

  it("emits a single CONFIG_INVALID_VALUE error envelope when the key fails the regex", async () => {
    const { buildConfigEnvSetCommand } = await import("../config-env-set");
    const cmd = buildConfigEnvSetCommand({
      key: "1BAD-KEY",
      value: "x",
    });
    const out = await runJsonCommand(cmd);
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({ status: "error" });
    const error = out.terminal?.error as Record<string, unknown>;
    expect(error.code).toBe("E_CONFIG_INVALID_VALUE");
    expect(String(error.message)).toContain("invalid key");
    expect(out.exitCode).toBe(1);
  });

  it("accepts a valid key and emits ok with the (key, value) payload", async () => {
    const { buildConfigEnvSetCommand } = await import("../config-env-set");
    const cmd = buildConfigEnvSetCommand({
      key: "GOOD_KEY",
      value: "hello",
    });
    const out = await runJsonCommand(cmd);
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({
      status: "ok",
      data: { key: "GOOD_KEY", value: "hello" },
    });
    expect(out.exitCode).toBe(0);
  });
});

// ---------------------- buildConfigEnvUnsetCommand ----------------------

describe("buildConfigEnvUnsetCommand", () => {
  beforeEach(signInPerson);

  it("accepts a valid key and emits ok with a null value payload", async () => {
    const { buildConfigEnvUnsetCommand } = await import("../config-env-unset");
    const cmd = buildConfigEnvUnsetCommand({
      key: "OPENAI_API_KEY",
    });
    const out = await runJsonCommand(cmd);
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({
      status: "ok",
      data: { key: "OPENAI_API_KEY", value: null },
    });
    expect(out.exitCode).toBe(0);
  });
});

// --------------------- buildConfigEnvDeleteCommand ---------------------

describe("buildConfigEnvDeleteCommand missing-key surface", () => {
  beforeEach(signInPerson);

  it("emits CONFIG_MISSING_KEY when the override doesn't exist", async () => {
    const { buildConfigEnvDeleteCommand } =
      await import("../config-env-delete");
    const cmd = buildConfigEnvDeleteCommand({
      key: "NOT_PRESENT",
    });
    const out = await runJsonCommand(cmd);
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({ status: "error" });
    const error = out.terminal?.error as Record<string, unknown>;
    expect(error.code).toBe("E_CONFIG_MISSING_KEY");
    expect(error.details).toEqual({ key: "NOT_PRESENT" });
    expect(out.exitCode).toBe(1);
  });
});

// ---------------------- buildConfigShellSetCommand ---------------------

describe("buildConfigShellSetCommand conflict-detection", () => {
  // The actual `--clear-args` vs positional-args conflict is enforced in
  // the entrypoint wrapper (see index.ts); the command body itself
  // refuses an all-null call so a future re-route still routes through
  // a CONFIG_INVALID_VALUE rather than a silent no-op. Both surfaces
  // share the same error code, so a refactor that pushes the check up
  // OR down keeps the contract stable.
  it("rejects path=null + args=null with CONFIG_INVALID_VALUE", async () => {
    const { buildConfigShellSetCommand } = await import("../config-shell-set");
    const cmd = buildConfigShellSetCommand({ path: null, args: null });
    const out = await runJsonCommand(cmd);
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({ status: "error" });
    const error = out.terminal?.error as Record<string, unknown>;
    expect(error.code).toBe("E_CONFIG_INVALID_VALUE");
    expect(String(error.message)).toContain("--clear-args");
    expect(out.exitCode).toBe(1);
  });

  it("entrypoint: --clear-args combined with positional args is rejected via CONFIG_INVALID_VALUE", async () => {
    // The wrapper in index.ts owns the conflict check. We exercise it
    // through the live commander tree to keep this test honest about
    // what the user actually sees on the wire.
    const { buildProgram } = await import("../../index");
    const program = buildProgram();
    program.exitOverride();
    try {
      await program.parseAsync(
        ["config", "shell", "set", "--json", "--clear-args", "--", "-i"],
        { from: "user" },
      );
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("__test_exit_")) {
        // Not tolerated any more: the runner records the failure on
        // `process.exitCode` and returns normally. A `process.exit` here is
        // the win32 teardown abort's precondition, so accepting it would let
        // this case pass against the very implementation it exists to reject.
        throw new Error(
          `${err.message.replace("__test_exit_", "process.exit(")}) was called during a --clear-args parse failure`,
        );
      }
      throw err;
    }
    const ndjson = joined(stdoutChunks)
      .split("\n")
      .filter((l) => l.length > 0)
      .map((l) => {
        try {
          return JSON.parse(l) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((v): v is Record<string, unknown> => v !== null);
    const terminal = ndjson[ndjson.length - 1];
    expect(terminal).toMatchObject({ type: "result", status: "error" });
    expect((terminal?.error as Record<string, unknown>).code).toBe(
      "E_CONFIG_INVALID_VALUE",
    );
    expect(
      String((terminal?.error as Record<string, unknown>).message),
    ).toContain("--clear-args");
  });
});

// ---------------------- configShellResetCommand -----------------------

describe("configShellResetCommand happy path", () => {
  beforeEach(signInPerson);

  it("emits a single ok result and exits 0", async () => {
    const { configShellResetCommand } = await import("../config-shell-reset");
    const out = await runJsonCommand(configShellResetCommand);
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({
      status: "ok",
      data: { reset: true },
    });
    expect(out.exitCode).toBe(0);
  });
});

// ----------------------- buildCliReAnchorCommand ----------------------

describe("buildCliReAnchorCommand happy-path manual re-anchor", () => {
  it("writes a manifest with source='manual' under the per-environment CLI lock", async () => {
    // Stage a real binary file the writeMarkSource pathway can stat.
    const { writeFileSync, mkdirSync } = await import("node:fs");
    const cliDir = join(workHome, ".traycer", "cli");
    mkdirSync(cliDir, { recursive: true, mode: 0o700 });
    const binaryPath = join(workHome, "traycer-bin");
    writeFileSync(binaryPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    // Point the readCliManifest system-marker probe at an empty tmp dir
    // so a Linux CI host with /var/lib/traycer/source.apt present
    // doesn't inject a fake "apt" prior-state into the test.
    const markerSandbox = mkdtempSync(join(tmpdir(), "traycer-marker-sb-"));
    const { __setSystemSourceMarkerDirForTest } =
      await import("../../manifest/cli-manifest");
    const previousMarkerDir = __setSystemSourceMarkerDirForTest(markerSandbox);

    const { buildCliReAnchorCommand } = await import("../cli-re-anchor");
    const cmd = buildCliReAnchorCommand({
      binaryPath,
      version: "1.2.3",
    });
    const out = await runJsonCommand(cmd);
    __setSystemSourceMarkerDirForTest(previousMarkerDir);
    rmSync(markerSandbox, { recursive: true, force: true });
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({ status: "ok" });
    const data = out.terminal?.data as Record<string, unknown>;
    const current = data.current as Record<string, unknown>;
    expect(current.source).toBe("manual");
    expect(current.version).toBe("1.2.3");
    expect(current.binaryPath).toBe(binaryPath);
    expect(out.exitCode).toBe(0);
  });

  it("rejects a missing binary path with E_INVALID_ARGUMENT", async () => {
    const { buildCliReAnchorCommand } = await import("../cli-re-anchor");
    const cmd = buildCliReAnchorCommand({
      binaryPath: join(workHome, "does-not-exist"),
      version: "1.0.0",
    });
    const out = await runJsonCommand(cmd);
    assertSingleTerminalResult(out);
    expect(out.terminal).toMatchObject({ status: "error" });
    expect((out.terminal?.error as Record<string, unknown>).code).toBe(
      "E_INVALID_ARGUMENT",
    );
    expect(out.exitCode).toBe(1);
  });
});
