import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as credentialsLock from "@traycer/protocol/config/credentials-lock";
import * as processLiveness from "@traycer/protocol/config/process-liveness";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { readInstallToken } from "../../commands/host-join-token";
import {
  CliError,
  CLI_ERROR_CODES,
  CommandCancelled,
} from "../../runner/errors";
import type { Environment } from "../../runner/environment";
import { hostTeamInstallTokenPath } from "../../store/paths";
import {
  MAX_INSTALL_TOKEN_LENGTH,
  withStagedTeamToken,
  withTeamTokenInstall,
  waitForTeamTokenInstall,
  type PreparedTeamTokenInstall,
} from "../team-install-token";

const fsHooks = vi.hoisted(() => {
  const hooks: { beforeRemoval: ((path: string) => void) | null } = {
    beforeRemoval: null,
  };
  return hooks;
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rm: async (
      path: Parameters<typeof actual.rm>[0],
      options: Parameters<typeof actual.rm>[1],
    ): Promise<void> => {
      fsHooks.beforeRemoval?.(String(path));
      await actual.rm(path, options);
    },
  };
});

const TOKEN = "tkn_AbC123._~+/=-xyz";
const POSIX_MODES = process.platform !== "win32";

class PromptSink extends Writable {
  text = "";

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: () => void,
  ): void {
    this.text += chunk.toString();
    callback();
  }
}

let home = "";
let savedHome: string | undefined;
let savedUserProfile: string | undefined;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "team-install-token-test-"));
  savedHome = process.env.HOME;
  savedUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(async () => {
  fsHooks.beforeRemoval = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
  restoreEnv("HOME", savedHome);
  restoreEnv("USERPROFILE", savedUserProfile);
  await rm(home, { recursive: true, force: true });
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function identityFile(environment: Environment, name: string): string {
  return join(dirname(hostTeamInstallTokenPath(environment)), name);
}

function pipeReader(text: string): {
  readonly readToken: (canPrompt: boolean) => Promise<string>;
  readonly prompt: PromptSink;
  readonly promptFlags: boolean[];
} {
  const input = new PassThrough();
  const prompt = new PromptSink();
  const promptFlags: boolean[] = [];
  return {
    readToken: async (canPrompt) => {
      promptFlags.push(canPrompt);
      const reading = readInstallToken(input, prompt, canPrompt);
      input.end(text);
      return reading;
    },
    prompt,
    promptFlags,
  };
}

function errorPipeReader(error: Error): {
  readonly readToken: (canPrompt: boolean) => Promise<string>;
  readonly prompt: PromptSink;
  readonly promptFlags: boolean[];
} {
  const input = new PassThrough();
  const prompt = new PromptSink();
  const promptFlags: boolean[] = [];
  return {
    readToken: async (canPrompt) => {
      promptFlags.push(canPrompt);
      const reading = readInstallToken(input, prompt, canPrompt);
      input.emit("error", error);
      return reading;
    },
    prompt,
    promptFlags,
  };
}

async function preparePipedToken(
  environment: Environment,
  environmentId: string,
  token: string,
): Promise<PreparedTeamTokenInstall> {
  const pipe = pipeReader(`${token}\n`);
  const prepared = await withTeamTokenInstall(
    environment,
    environmentId,
    true,
    pipe.readToken,
    (prepared) => Promise.resolve(prepared),
  );
  if (prepared === null) throw new Error("expected a piped install token");
  return prepared;
}

async function rejectedCliErrorOf<T>(reading: Promise<T>): Promise<CliError> {
  try {
    await reading;
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error("expected the operation to return a CLI error");
}

type PromiseSettlement<T> =
  | { readonly status: "fulfilled"; readonly value: T }
  | { readonly status: "rejected"; readonly reason: unknown };

function observeSettlement<T>(
  operation: Promise<T>,
): Promise<PromiseSettlement<T>> {
  return operation.then(
    (value) => ({ status: "fulfilled", value }),
    (reason: unknown) => ({ status: "rejected", reason }),
  );
}

function cliErrorFromSettlement<T>(settlement: PromiseSettlement<T>): CliError {
  if (settlement.status === "fulfilled") {
    throw new Error("expected the operation to return a CLI error");
  }
  if (settlement.reason instanceof CliError) return settlement.reason;
  throw settlement.reason;
}

async function expectNoStagedToken(environment: Environment): Promise<void> {
  await expect(
    stat(hostTeamInstallTokenPath(environment)),
  ).rejects.toMatchObject({
    code: "ENOENT",
  });
}

describe("withTeamTokenInstall", () => {
  const environment: Environment = "production";
  const environmentId = "env_team-caseSensitive";

  it("does not read stdin or create a token file when input is not piped", async () => {
    const readToken = vi.fn(async () => TOKEN);

    await expect(
      withTeamTokenInstall(
        environment,
        environmentId,
        false,
        readToken,
        (prepared) => Promise.resolve(prepared),
      ),
    ).resolves.toBeNull();

    expect(readToken).not.toHaveBeenCalled();
    await expectNoStagedToken(environment);
  });

  it("trims and validates piped input, stages its target unchanged, and returns only its hash", async () => {
    const pipe = pipeReader(`  ${TOKEN}  \nignored input\n`);
    const identityDir = join(home, ".traycer", "host", "identity");

    const result = await withTeamTokenInstall(
      environment,
      environmentId,
      true,
      pipe.readToken,
      (prepared) => Promise.resolve(prepared),
    );

    expect(result).toEqual({
      environmentId,
      tokenHash: createHash("sha256").update(TOKEN).digest("hex"),
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(pipe.promptFlags).toEqual([false]);
    expect(pipe.prompt.text).toBe("");
    expect(
      JSON.parse(await readFile(hostTeamInstallTokenPath(environment), "utf8")),
    ).toEqual({
      token: TOKEN,
      environmentId,
    });
    expect(await readdir(identityDir)).toEqual(["team-install-token"]);
    if (POSIX_MODES) {
      expect((await stat(identityDir)).mode & 0o777).toBe(0o700);
      expect(
        (await stat(hostTeamInstallTokenPath(environment))).mode & 0o777,
      ).toBe(0o600);
    }
  });

  it("accepts a token exactly at the length cap through the callback boundary", async () => {
    const longest = "a".repeat(MAX_INSTALL_TOKEN_LENGTH);
    const pipe = pipeReader(`${longest}\n`);

    const result = await withTeamTokenInstall(
      environment,
      environmentId,
      true,
      pipe.readToken,
      (prepared) => Promise.resolve(prepared),
    );

    expect(result).toEqual({
      environmentId,
      tokenHash: createHash("sha256").update(longest).digest("hex"),
    });
    expect(
      JSON.parse(await readFile(hostTeamInstallTokenPath(environment), "utf8")),
    ).toEqual({
      token: longest,
      environmentId,
    });
    expect(pipe.promptFlags).toEqual([false]);
    expect(pipe.prompt.text).toBe("");
  });

  it.each([
    ["an invalid character", "not a valid install token"],
    ["a token over the cap", "a".repeat(MAX_INSTALL_TOKEN_LENGTH + 1)],
  ])(
    "rejects %s through the callback seam without staging or reflecting input",
    async (_name, invalidToken) => {
      const pipe = pipeReader(`${invalidToken}\n`);

      const error = await rejectedCliErrorOf(
        withTeamTokenInstall(
          environment,
          environmentId,
          true,
          pipe.readToken,
          (prepared) => Promise.resolve(prepared),
        ),
      );
      const diagnostic = JSON.stringify({
        code: error.code,
        message: error.message,
        details: error.details,
      });

      expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
      expect(diagnostic).not.toContain(invalidToken);
      expect(pipe.promptFlags).toEqual([false]);
      expect(pipe.prompt.text).toBe("");
      await expectNoStagedToken(environment);
    },
  );

  it("keeps a stream error that contains the token out of the CLI diagnostic", async () => {
    const pipe = errorPipeReader(new Error(`stream failed: ${TOKEN}`));

    const error = await rejectedCliErrorOf(
      withTeamTokenInstall(
        environment,
        environmentId,
        true,
        pipe.readToken,
        (prepared) => Promise.resolve(prepared),
      ),
    );
    const diagnostic = JSON.stringify({
      code: error.code,
      message: error.message,
      details: error.details,
    });

    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(diagnostic).not.toContain(TOKEN);
    expect(pipe.promptFlags).toEqual([false]);
    expect(pipe.prompt.text).toBe("");
    await expectNoStagedToken(environment);
  });

  it("replaces the staged token and clears an earlier receipt and recovery marker", async () => {
    const receiptPath = identityFile(
      environment,
      "team-install-completed.json",
    );
    const recoveryPath = identityFile(
      environment,
      "team-install-recovery-attempted.json",
    );
    const oldPipe = pipeReader("old-token\n");
    const newPipe = pipeReader(`${TOKEN}\n`);

    await withTeamTokenInstall(
      environment,
      environmentId,
      true,
      oldPipe.readToken,
      (prepared) => Promise.resolve(prepared),
    );
    await writeFile(
      receiptPath,
      JSON.stringify({
        tokenHash: "a".repeat(64),
        environmentId,
        hostId: "0b6f6a3e-6f4c-4a0e-9d6e-0d7a4c1f2a11",
      }),
    );
    await writeFile(
      recoveryPath,
      JSON.stringify({
        tokenHash: createHash("sha256").update("old-token").digest("hex"),
        environmentId,
      }),
    );
    const refusalPath = identityFile(environment, "team-install-refused.json");
    await writeFile(
      refusalPath,
      JSON.stringify({
        tokenHash: createHash("sha256").update(TOKEN).digest("hex"),
        environmentId,
        reason: "already-registered",
      }),
    );

    await withTeamTokenInstall(
      environment,
      environmentId,
      true,
      newPipe.readToken,
      (prepared) => Promise.resolve(prepared),
    );

    await expect(stat(receiptPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(refusalPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      JSON.parse(await readFile(hostTeamInstallTokenPath(environment), "utf8")),
    ).toEqual({
      token: TOKEN,
      environmentId,
    });
    expect(oldPipe.promptFlags).toEqual([false]);
    expect(newPipe.promptFlags).toEqual([false]);
  });
});

describe("withStagedTeamToken", () => {
  const environment: Environment = "production";
  const resolvedEnvironmentId = "environment-resolved-from-acme";
  const hostId = "0b6f6a3e-6f4c-4a0e-9d6e-0d7a4c1f2a11";

  it("stages against authn's resolved id and accepts only its matching receipt", async () => {
    const tokenHash = createHash("sha256").update(TOKEN).digest("hex");

    await expect(
      withStagedTeamToken(
        environment,
        TOKEN,
        resolvedEnvironmentId,
        async (prepared) => {
          expect(prepared).toEqual({
            environmentId: resolvedEnvironmentId,
            tokenHash,
          });
          expect(
            JSON.parse(
              await readFile(hostTeamInstallTokenPath(environment), "utf8"),
            ),
          ).toEqual({ token: TOKEN, environmentId: resolvedEnvironmentId });

          await writeFile(
            identityFile(environment, "team-install-completed.json"),
            JSON.stringify({
              tokenHash,
              environmentId: resolvedEnvironmentId,
              hostId,
            }),
            { mode: 0o600 },
          );
          return waitForTeamTokenInstall(environment, prepared, 1_000, "acme");
        },
      ),
    ).resolves.toEqual({ hostId, environmentId: resolvedEnvironmentId });
  });

  it("clears its own staged token when the install returns a nonzero result", async () => {
    const result = await withStagedTeamToken(
      environment,
      TOKEN,
      resolvedEnvironmentId,
      async () => ({ exitCode: 1 as const }),
    );

    expect(result).toEqual({ exitCode: 1 });
    await expectNoStagedToken(environment);
  });

  it("clears the raw stage when confirmation times out before redemption", async () => {
    await expect(
      withStagedTeamToken(
        environment,
        TOKEN,
        resolvedEnvironmentId,
        (prepared) => waitForTeamTokenInstall(environment, prepared, 0, "acme"),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      exitCode: 1,
    });

    await expectNoStagedToken(environment);
  });

  it("keeps the redeemed stage when confirmation times out before the restarted boot", async () => {
    const stagePath = hostTeamInstallTokenPath(environment);
    const redeemed = {
      environmentId: resolvedEnvironmentId,
      tokenHash: createHash("sha256").update(TOKEN).digest("hex"),
      hostId,
      deliveredEnvironmentId: resolvedEnvironmentId,
    };

    await expect(
      withStagedTeamToken(
        environment,
        TOKEN,
        resolvedEnvironmentId,
        async (prepared) => {
          await writeFile(stagePath, JSON.stringify(redeemed), { mode: 0o600 });
          return waitForTeamTokenInstall(environment, prepared, 0, "acme");
        },
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      exitCode: 1,
    });

    expect(JSON.parse(await readFile(stagePath, "utf8"))).toEqual(redeemed);
  });

  it("preserves a replacement stage under the token-file lock when install rejects", async () => {
    const stagePath = hostTeamInstallTokenPath(environment);
    const replacementToken = "tkn_replacement-install-token";

    await expect(
      withStagedTeamToken(
        environment,
        TOKEN,
        resolvedEnvironmentId,
        async () => {
          const lock = await credentialsLock.acquireCredentialsLock({
            lockPath: `${stagePath}.lock`,
            reason: "test-replacement-team-install-token",
            waitMs: 0,
            pollIntervalMs: 50,
            signal: null,
          });
          if (!lock.acquired)
            throw new Error("the replacement could not acquire the stage lock");
          try {
            await writeFile(
              stagePath,
              `${JSON.stringify({
                token: replacementToken,
                environmentId: resolvedEnvironmentId,
              })}\n`,
              { mode: 0o600 },
            );
          } finally {
            await lock.handle.release();
          }
          throw new Error("install callback rejected");
        },
      ),
    ).rejects.toThrow("install callback rejected");

    expect(JSON.parse(await readFile(stagePath, "utf8"))).toEqual({
      token: replacementToken,
      environmentId: resolvedEnvironmentId,
    });
  });

  const RECORD = "team-install-recovery-attempted.json";
  const stagedHash = createHash("sha256").update(TOKEN).digest("hex");
  const attempt = {
    tokenHash: stagedHash,
    environmentId: resolvedEnvironmentId,
  };

  async function writeRecord(value: string): Promise<void> {
    await writeFile(identityFile(environment, RECORD), value, { mode: 0o600 });
  }

  it.each([
    {
      name: "the host's bare record of the redeem",
      record: () => writeRecord(JSON.stringify(attempt)),
      kept: true,
    },
    {
      name: "a saved delivery",
      record: () =>
        writeRecord(
          JSON.stringify({
            ...attempt,
            delivery: {
              token: "delivered",
              rotationPopPublicKey: null,
              hostId,
              environmentId: resolvedEnvironmentId,
            },
          }),
        ),
      kept: true,
    },
    {
      name: "a record that cannot be read",
      record: async () => {
        await mkdir(identityFile(environment, RECORD));
      },
      kept: true,
    },
    {
      name: "a record that is not JSON",
      record: () => writeRecord("not json"),
      kept: true,
    },
    { name: "no record", record: async () => undefined, kept: false },
    {
      name: "a refusal an older host kept",
      record: () => writeRecord(JSON.stringify({ ...attempt, refused: true })),
      kept: false,
    },
    {
      name: "a record of another token",
      record: () =>
        writeRecord(JSON.stringify({ ...attempt, tokenHash: "a".repeat(64) })),
      kept: false,
    },
  ])(
    "decides the stage of a failed install by $name",
    async ({ record, kept }) => {
      await expect(
        withStagedTeamToken(
          environment,
          TOKEN,
          resolvedEnvironmentId,
          async () => {
            await record();
            return { exitCode: 1 as const };
          },
        ),
      ).resolves.toEqual({ exitCode: 1 });

      if (!kept) return expectNoStagedToken(environment);
      expect(
        JSON.parse(
          await readFile(hostTeamInstallTokenPath(environment), "utf8"),
        ),
      ).toEqual({ token: TOKEN, environmentId: resolvedEnvironmentId });
    },
  );

  it("leaves the old stage, receipt and record untouched when the new stage cannot be published", async () => {
    const stagePath = hostTeamInstallTokenPath(environment);
    // A directory in the stage's place refuses the rename.
    await mkdir(stagePath, { recursive: true });
    const files = [
      join(stagePath, "old-stage"),
      identityFile(environment, "team-install-completed.json"),
      identityFile(environment, RECORD),
    ];
    for (const file of files) await writeFile(file, `earlier ${file}`);
    const run = vi.fn(async () => null);

    await expect(
      withStagedTeamToken(environment, TOKEN, resolvedEnvironmentId, run),
    ).rejects.toMatchObject({ syscall: "rename" });

    expect(run).not.toHaveBeenCalled();
    for (const file of files)
      await expect(readFile(file, "utf8")).resolves.toBe(`earlier ${file}`);
  });

  it("keeps the host's record when the same attempt is staged again", async () => {
    const run = async (): Promise<null> => null;
    await withStagedTeamToken(environment, TOKEN, resolvedEnvironmentId, run);
    await writeRecord(JSON.stringify(attempt));

    await withStagedTeamToken(environment, TOKEN, resolvedEnvironmentId, run);

    await expect(
      readFile(identityFile(environment, RECORD), "utf8"),
    ).resolves.toBe(JSON.stringify(attempt));
  });

  describe("a cancel signal", () => {
    const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const signalListeners = (): number =>
      SIGNALS.reduce((sum, signal) => sum + process.listenerCount(signal), 0);

    function holdRun(): {
      readonly entered: Promise<void>;
      readonly finish: () => void;
      readonly commitOf: () => () => void;
      readonly run: (
        prepared: PreparedTeamTokenInstall,
        beginCommit: () => void,
      ) => Promise<{ readonly exitCode: 0 }>;
    } {
      const entered = Promise.withResolvers<void>();
      const finished = Promise.withResolvers<void>();
      let captured: (() => void) | null = null;
      return {
        entered: entered.promise,
        finish: () => finished.resolve(),
        commitOf: () => {
          if (captured === null) throw new Error("run was never entered");
          return captured;
        },
        run: async (_prepared, beginCommit) => {
          captured = beginCommit;
          entered.resolve();
          await finished.promise;
          return { exitCode: 0 };
        },
      };
    }

    it.each([
      { signal: "SIGINT" },
      { signal: "SIGTERM" },
      { signal: "SIGHUP" },
    ] as const)(
      "ends a pending staged run with CommandCancelled for $signal, clears the stage and removes its listeners",
      async ({ signal }) => {
        const baseline = signalListeners();
        const held = holdRun();
        const pending = observeSettlement(
          withStagedTeamToken(
            environment,
            TOKEN,
            resolvedEnvironmentId,
            held.run,
          ),
        );
        await held.entered;
        expect(signalListeners()).toBe(baseline + SIGNALS.length);

        // The run is still pending: the cancel does not wait for it.
        onTestFinished(held.finish);
        process.emit(signal);
        const settlement = await pending;

        if (settlement.status === "fulfilled") {
          throw new Error("expected the cancelled run to reject");
        }
        expect(settlement.reason).toBeInstanceOf(CommandCancelled);
        expect(settlement.reason).toEqual(new CommandCancelled(signal));
        await expectNoStagedToken(environment);
        expect(signalListeners()).toBe(baseline);
      },
      5_000,
    );

    it("keeps the stage the host has recorded an attempt for", async () => {
      const held = holdRun();
      const pending = observeSettlement(
        withStagedTeamToken(
          environment,
          TOKEN,
          resolvedEnvironmentId,
          async (prepared, beginCommit) => {
            await writeRecord(JSON.stringify(attempt));
            return held.run(prepared, beginCommit);
          },
        ),
      );
      await held.entered;

      process.emit("SIGINT");
      held.finish();
      const settlement = await pending;

      if (settlement.status === "fulfilled") {
        throw new Error("expected the cancelled run to reject");
      }
      expect(settlement.reason).toBeInstanceOf(CommandCancelled);
      expect(
        JSON.parse(
          await readFile(hostTeamInstallTokenPath(environment), "utf8"),
        ),
      ).toEqual({ token: TOKEN, environmentId: resolvedEnvironmentId });
    }, 5_000);

    it("is no longer taken once the commit has begun, and the stage stays", async () => {
      const baseline = signalListeners();
      let during = -1;
      let stagedDuring = false;

      await expect(
        withStagedTeamToken(
          environment,
          TOKEN,
          resolvedEnvironmentId,
          async (_prepared, beginCommit) => {
            beginCommit();
            during = signalListeners();
            stagedDuring = await stat(
              hostTeamInstallTokenPath(environment),
            ).then(
              () => true,
              () => false,
            );
            return { exitCode: 0 as const };
          },
        ),
      ).resolves.toEqual({ exitCode: 0 });

      expect(during).toBe(baseline);
      expect(stagedDuring).toBe(true);
      expect(signalListeners()).toBe(baseline);
      expect(
        JSON.parse(
          await readFile(hostTeamInstallTokenPath(environment), "utf8"),
        ),
      ).toEqual({ token: TOKEN, environmentId: resolvedEnvironmentId });
    });

    it("refuses the commit of a run that was cancelled first", async () => {
      const held = holdRun();
      const pending = observeSettlement(
        withStagedTeamToken(
          environment,
          TOKEN,
          resolvedEnvironmentId,
          held.run,
        ),
      );
      await held.entered;

      process.emit("SIGTERM");
      held.finish();
      const settlement = await pending;

      expect(settlement.status).toBe("rejected");
      expect(() => held.commitOf()()).toThrow(CommandCancelled);
    }, 5_000);

    const tokenLockPath = (): string =>
      `${hostTeamInstallTokenPath(environment)}.lock`;

    /** The real lock, with the stage's own handle passed through `intercept` as it is acquired. */
    function interceptStageLock(
      intercept: (
        handle: credentialsLock.CredentialsLockHandle,
      ) => credentialsLock.CredentialsLockHandle,
    ): void {
      const realAcquire = credentialsLock.acquireCredentialsLock;
      vi.spyOn(credentialsLock, "acquireCredentialsLock").mockImplementation(
        async (options) => {
          const result = await realAcquire(options);
          if (options.reason !== "team-install-token-stage" || !result.acquired)
            return result;
          return { acquired: true, handle: intercept(result.handle) };
        },
      );
    }

    it("ends a run cancelled while its stage waits for the held token-file lock, with the lock still held and nothing staged", async () => {
      const baseline = signalListeners();
      const held = await credentialsLock.acquireCredentialsLock({
        lockPath: tokenLockPath(),
        reason: "held-host-fixture",
        waitMs: 0,
        pollIntervalMs: 50,
        signal: null,
      });
      if (!held.acquired) throw new Error("the fixture host lock is busy");
      onTestFinished(() => held.handle.release());
      const heldBytes = await readFile(tokenLockPath(), "utf8");
      // The stage asks whether the lock's holder is alive only once it has
      // found the lock taken.
      const waiting = Promise.withResolvers<void>();
      const realProbe = processLiveness.probeProcessLivenessAsync;
      vi.spyOn(processLiveness, "probeProcessLivenessAsync").mockImplementation(
        async (pid) => {
          const verdict = await realProbe(pid);
          if (pid === process.pid && verdict === "alive") waiting.resolve();
          return verdict;
        },
      );
      const run = vi.fn(async () => ({ exitCode: 0 as const }));
      const pending = observeSettlement(
        withStagedTeamToken(environment, TOKEN, resolvedEnvironmentId, run),
      );
      await waiting.promise;

      process.emit("SIGINT");
      const settlement = await pending;

      if (settlement.status === "fulfilled") {
        throw new Error("expected the cancelled run to reject");
      }
      expect(settlement.reason).toBeInstanceOf(CommandCancelled);
      expect(settlement.reason).toEqual(new CommandCancelled("SIGINT"));
      expect(run).not.toHaveBeenCalled();
      await expectNoStagedToken(environment);
      expect(await readFile(tokenLockPath(), "utf8")).toBe(heldBytes);
      expect(signalListeners()).toBe(baseline);
    }, 5_000);

    it("publishes and retires nothing when the cancel lands as the stage takes its lock", async () => {
      const stagePath = hostTeamInstallTokenPath(environment);
      await mkdir(dirname(stagePath), { recursive: true });
      const earlier = [
        stagePath,
        identityFile(environment, "team-install-refused.json"),
        identityFile(environment, "team-install-completed.json"),
        identityFile(environment, RECORD),
      ];
      for (const file of earlier) await writeFile(file, `earlier ${file}`);
      interceptStageLock((handle) => {
        process.emit("SIGTERM");
        return handle;
      });
      const run = vi.fn(async () => ({ exitCode: 0 as const }));

      const settlement = await observeSettlement(
        withStagedTeamToken(environment, TOKEN, resolvedEnvironmentId, run),
      );

      if (settlement.status === "fulfilled") {
        throw new Error("expected the cancelled run to reject");
      }
      expect(settlement.reason).toBeInstanceOf(CommandCancelled);
      expect(settlement.reason).toEqual(new CommandCancelled("SIGTERM"));
      expect(run).not.toHaveBeenCalled();
      // The lock the aborted acquisition took was released, and no part of
      // the stage is left beside the files that were there before it.
      expect((await readdir(dirname(stagePath))).sort()).toEqual(
        earlier.map((file) => basename(file)).sort(),
      );
      for (const file of earlier)
        await expect(readFile(file, "utf8")).resolves.toBe(`earlier ${file}`);
    });

    it("leaves the stage that is there when the cancel lands while the refusal file is being removed", async () => {
      const stagePath = hostTeamInstallTokenPath(environment);
      const refusal = identityFile(environment, "team-install-refused.json");
      await mkdir(dirname(stagePath), { recursive: true });
      const kept = [
        stagePath,
        identityFile(environment, "team-install-completed.json"),
        identityFile(environment, RECORD),
      ];
      for (const file of [...kept, refusal])
        await writeFile(file, `earlier ${file}`);
      fsHooks.beforeRemoval = (path) => {
        if (path === refusal) process.emit("SIGINT");
      };
      const run = vi.fn(async () => ({ exitCode: 0 as const }));

      const settlement = await observeSettlement(
        withStagedTeamToken(environment, TOKEN, resolvedEnvironmentId, run),
      );

      if (settlement.status === "fulfilled") {
        throw new Error("expected the cancelled run to reject");
      }
      expect(settlement.reason).toBeInstanceOf(CommandCancelled);
      expect(settlement.reason).toEqual(new CommandCancelled("SIGINT"));
      expect(run).not.toHaveBeenCalled();
      // The removal the cancel landed in went through; nothing after it did.
      expect((await readdir(dirname(stagePath))).sort()).toEqual(
        kept.map((file) => basename(file)).sort(),
      );
      for (const file of kept)
        await expect(readFile(file, "utf8")).resolves.toBe(`earlier ${file}`);
    });

    it("clears a stage that was published before the cancel landed, without entering the run", async () => {
      let publishedAtCancel = false;
      interceptStageLock((handle) => ({
        ...handle,
        release: async () => {
          publishedAtCancel = await stat(
            hostTeamInstallTokenPath(environment),
          ).then(
            () => true,
            () => false,
          );
          process.emit("SIGHUP");
          await handle.release();
        },
      }));
      const run = vi.fn(async () => ({ exitCode: 0 as const }));

      const settlement = await observeSettlement(
        withStagedTeamToken(environment, TOKEN, resolvedEnvironmentId, run),
      );

      if (settlement.status === "fulfilled") {
        throw new Error("expected the cancelled run to reject");
      }
      expect(settlement.reason).toBeInstanceOf(CommandCancelled);
      expect(settlement.reason).toEqual(new CommandCancelled("SIGHUP"));
      expect(publishedAtCancel).toBe(true);
      expect(run).not.toHaveBeenCalled();
      await expectNoStagedToken(environment);
    });
  });

  it.each([
    {
      name: "the old receipt",
      file: "team-install-completed.json",
      stageKept: false,
    },
    // A record that cannot be read also keeps the failed install's stage.
    { name: "the old record", file: RECORD, stageKept: true },
  ])(
    "runs the install when $name cannot be removed after the stage is published",
    async ({ file, stageKept }) => {
      const blocked = identityFile(environment, file);
      await mkdir(blocked, { recursive: true });
      const run = vi.fn(async () => ({ exitCode: 1 as const }));

      await expect(
        withStagedTeamToken(environment, TOKEN, resolvedEnvironmentId, run),
      ).resolves.toEqual({ exitCode: 1 });

      expect(run).toHaveBeenCalledTimes(1);
      // The stage counted as staged: its own failure cleanup ran.
      expect(
        await stat(hostTeamInstallTokenPath(environment)).then(
          () => true,
          () => false,
        ),
      ).toBe(stageKept);
      expect((await stat(blocked)).isDirectory()).toBe(true);
    },
  );
});

describe("waitForTeamTokenInstall", () => {
  const environment: Environment = "production";
  const environmentId = "env_team-target";
  const tokenHash = createHash("sha256").update(TOKEN).digest("hex");
  const hostId = "0b6f6a3e-6f4c-4a0e-9d6e-0d7a4c1f2a11";
  const timeoutMs = 1_000;

  it("returns the host id from a matching private receipt", async () => {
    const prepared = await preparePipedToken(environment, environmentId, TOKEN);
    await writeFile(
      identityFile(environment, "team-install-completed.json"),
      JSON.stringify({ tokenHash, environmentId, hostId }),
      { mode: 0o600 },
    );

    await expect(
      waitForTeamTokenInstall(environment, prepared, timeoutMs, "acme"),
    ).resolves.toEqual({ hostId, environmentId });
  });

  it("reports the Give route from a matching terminal refusal", async () => {
    const prepared = await preparePipedToken(environment, environmentId, TOKEN);
    await writeFile(
      identityFile(environment, "team-install-refused.json"),
      JSON.stringify({
        tokenHash,
        environmentId,
        reason: "already-registered",
      }),
      { mode: 0o600 },
    );

    await expect(
      waitForTeamTokenInstall(environment, prepared, timeoutMs, "acme beta"),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message:
        "This computer is already registered. To give it to the team, run `traycer host use 'acme beta'` on this computer.",
    });
  });

  it("ignores a terminal refusal for another staged attempt", async () => {
    const prepared = await preparePipedToken(environment, environmentId, TOKEN);
    await writeFile(
      identityFile(environment, "team-install-refused.json"),
      JSON.stringify({
        tokenHash: "b".repeat(64),
        environmentId,
        reason: "already-registered",
      }),
      { mode: 0o600 },
    );
    vi.useFakeTimers();
    const waiting = observeSettlement(
      waitForTeamTokenInstall(environment, prepared, timeoutMs, "acme beta"),
    );

    await vi.advanceTimersByTimeAsync(timeoutMs);

    const error = cliErrorFromSettlement(await waiting);
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(error.message).toBe(
      "host install: couldn't confirm that this computer joined the team. Check the team's Computers list in Traycer before retrying. Install tokens work once and expire after one hour; create a new token if needed.",
    );
  });

  it("refuses a matching real receipt when the install deadline is zero", async () => {
    const prepared = await preparePipedToken(environment, environmentId, TOKEN);
    await writeFile(
      identityFile(environment, "team-install-completed.json"),
      JSON.stringify({ tokenHash, environmentId, hostId }),
      { mode: 0o600 },
    );

    const error = await rejectedCliErrorOf(
      waitForTeamTokenInstall(environment, prepared, 0, "acme"),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(error.message).toBe(
      "host install: couldn't confirm that this computer joined the team. Check the team's Computers list in Traycer before retrying. Install tokens work once and expire after one hour; create a new token if needed.",
    );
    expect(
      JSON.stringify({ message: error.message, details: error.details }),
    ).not.toContain(TOKEN);
  });

  it.each([
    ["environment", { tokenHash, environmentId: "env_another-team", hostId }],
    ["token hash", { tokenHash: "b".repeat(64), environmentId, hostId }],
  ])(
    "does not accept a receipt with a mismatched %s",
    async (_field, receipt) => {
      const prepared = await preparePipedToken(
        environment,
        environmentId,
        TOKEN,
      );
      await writeFile(
        identityFile(environment, "team-install-completed.json"),
        JSON.stringify(receipt),
        { mode: 0o600 },
      );
      vi.useFakeTimers();
      const waiting = observeSettlement(
        waitForTeamTokenInstall(environment, prepared, timeoutMs, "acme"),
      );

      await vi.advanceTimersByTimeAsync(timeoutMs);

      const error = cliErrorFromSettlement(await waiting);
      const diagnostic = JSON.stringify({
        code: error.code,
        message: error.message,
        details: error.details,
      });
      expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
      expect(diagnostic).not.toContain(TOKEN);
    },
  );

  it("does not treat the staged token file being absent as a completed install", async () => {
    const prepared = await preparePipedToken(environment, environmentId, TOKEN);
    await rm(hostTeamInstallTokenPath(environment));
    vi.useFakeTimers();
    const waiting = observeSettlement(
      waitForTeamTokenInstall(environment, prepared, timeoutMs, "acme"),
    );

    await vi.advanceTimersByTimeAsync(timeoutMs);

    const error = cliErrorFromSettlement(await waiting);
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(error.message).toBe(
      "host install: couldn't confirm that this computer joined the team. Check the team's Computers list in Traycer before retrying. Install tokens work once and expire after one hour; create a new token if needed.",
    );
    expect(
      JSON.stringify({ message: error.message, details: error.details }),
    ).not.toContain(TOKEN);
  });
});

describe("team install operation serialization", () => {
  const environment: Environment = "production";
  const environmentId = "env_first-team";
  const teamSlug = "first-team";
  const hostId = "0b6f6a3e-6f4c-4a0e-9d6e-0d7a4c1f2a11";

  function operationPath(): string {
    return `${hostTeamInstallTokenPath(environment)}.operation.lock`;
  }

  it("does not stage a competing install until the first receipt is confirmed", async () => {
    const firstStarted = Promise.withResolvers<PreparedTeamTokenInstall>();
    const contended = Promise.withResolvers<void>();
    const order: string[] = [];
    const receiptPath = identityFile(
      environment,
      "team-install-completed.json",
    );
    const first = observeSettlement(
      withTeamTokenInstall(
        environment,
        environmentId,
        true,
        pipeReader(`${TOKEN}\n`).readToken,
        async (prepared) => {
          if (prepared === null) throw new Error("expected the first token");
          order.push("first staged");
          firstStarted.resolve(prepared);
          const receipt = await waitForTeamTokenInstall(
            environment,
            prepared,
            10_000,
            "acme",
          );
          order.push("first confirmed");
          return receipt;
        },
      ),
    );
    const prepared = await firstStarted.promise;
    const realProbe = processLiveness.probeProcessLivenessAsync;
    const probe = vi
      .spyOn(processLiveness, "probeProcessLivenessAsync")
      .mockImplementation(async (pid) => {
        const verdict = await realProbe(pid);
        if (pid === process.pid && verdict === "alive") contended.resolve();
        return verdict;
      });
    const second = observeSettlement(
      withTeamTokenInstall(
        environment,
        "env_second-team",
        true,
        pipeReader("second-install-token\n").readToken,
        (next) => {
          order.push("second staged");
          return Promise.resolve(next);
        },
      ),
    );
    let receiptWritten = false;
    try {
      const state = await Promise.race([
        contended.promise.then(() => "contended"),
        second.then(() => "completed"),
      ]);
      expect(
        JSON.parse(
          await readFile(hostTeamInstallTokenPath(environment), "utf8"),
        ),
      ).toEqual({ token: TOKEN, environmentId });
      expect(state).toBe("contended");
      await writeFile(receiptPath, JSON.stringify({ ...prepared, hostId }), {
        mode: 0o600,
      });
      receiptWritten = true;
      expect(await first).toEqual({
        status: "fulfilled",
        value: { hostId, environmentId },
      });
      expect(await second).toEqual({
        status: "fulfilled",
        value: {
          environmentId: "env_second-team",
          tokenHash: createHash("sha256")
            .update("second-install-token")
            .digest("hex"),
        },
      });
      expect(order).toEqual([
        "first staged",
        "first confirmed",
        "second staged",
      ]);
    } finally {
      if (!receiptWritten) {
        await writeFile(receiptPath, JSON.stringify({ ...prepared, hostId }), {
          mode: 0o600,
        });
      }
      await first;
      await second;
      probe.mockRestore();
    }
  }, 15_000);

  it("releases the operation lock when the install callback throws", async () => {
    const failure = new Error("the install failed before receipt wait");
    await expect(
      withTeamTokenInstall(
        environment,
        environmentId,
        true,
        pipeReader(`${TOKEN}\n`).readToken,
        async () => {
          const contender = await credentialsLock.acquireCredentialsLock({
            lockPath: operationPath(),
            reason: "probe-held-install",
            waitMs: 0,
            pollIntervalMs: 50,
            signal: null,
          });
          if (contender.acquired) await contender.handle.release();
          expect(contender.acquired).toBe(false);
          throw failure;
        },
      ),
    ).rejects.toBe(failure);
    const afterFailure = await credentialsLock.acquireCredentialsLock({
      lockPath: operationPath(),
      reason: "probe-released-install",
      waitMs: 0,
      pollIntervalMs: 50,
      signal: null,
    });
    try {
      expect(afterFailure.acquired).toBe(true);
    } finally {
      if (afterFailure.acquired) await afterFailure.handle.release();
    }
  });

  it.each([
    { label: "a null team", target: null, input: TOKEN, reads: false },
    {
      label: "an empty pipe",
      target: environmentId,
      input: " \n",
      reads: true,
    },
  ])(
    "takes neither lock for $label even while both are busy",
    async ({ target, input, reads }) => {
      const held = await credentialsLock.acquireCredentialsLock({
        lockPath: operationPath(),
        reason: "held-operation-fixture",
        waitMs: 0,
        pollIntervalMs: 50,
        signal: null,
      });
      if (!held.acquired) throw new Error("the fixture operation lock is busy");
      let hostLock: credentialsLock.CredentialsLockHandle | null = null;
      try {
        const stagePath = `${hostTeamInstallTokenPath(environment)}.lock`;
        const stage = await credentialsLock.acquireCredentialsLock({
          lockPath: stagePath,
          reason: "held-host-fixture",
          waitMs: 0,
          pollIntervalMs: 50,
          signal: null,
        });
        if (!stage.acquired) throw new Error("the fixture host lock is busy");
        hostLock = stage.handle;
        const operationBytes = await readFile(operationPath(), "utf8");
        const stageBytes = await readFile(stagePath, "utf8");
        const realAcquire = credentialsLock.acquireCredentialsLock;
        const bounded = vi
          .spyOn(credentialsLock, "acquireCredentialsLock")
          .mockImplementation((options) =>
            realAcquire({ ...options, waitMs: 0 }),
          );
        try {
          const reader = vi.fn(pipeReader(input).readToken);
          await expect(
            withTeamTokenInstall(
              environment,
              target,
              true,
              reader,
              (prepared) => Promise.resolve(prepared),
            ),
          ).resolves.toBeNull();
          if (reads) expect(reader).toHaveBeenCalledWith(false);
          else expect(reader).not.toHaveBeenCalled();
          await expectNoStagedToken(environment);
          expect(await readFile(operationPath(), "utf8")).toBe(operationBytes);
          expect(await readFile(stagePath, "utf8")).toBe(stageBytes);
        } finally {
          bounded.mockRestore();
        }
      } finally {
        await hostLock?.release();
        await held.handle.release();
      }
    },
  );

  it("keeps the CLI operation locked while the host takes its short file lock and confirms adoption", async () => {
    await expect(
      withTeamTokenInstall(
        environment,
        teamSlug,
        true,
        pipeReader(`${TOKEN}\n`).readToken,
        async (prepared) => {
          if (prepared === null) throw new Error("expected the install token");
          const contender = await credentialsLock.acquireCredentialsLock({
            lockPath: operationPath(),
            reason: "probe-operation-during-adoption",
            waitMs: 0,
            pollIntervalMs: 50,
            signal: null,
          });
          if (contender.acquired) await contender.handle.release();
          expect(contender.acquired).toBe(false);
          const hostLock = await credentialsLock.acquireCredentialsLock({
            lockPath: `${hostTeamInstallTokenPath(environment)}.lock`,
            reason: "host-receipt-fixture",
            waitMs: 0,
            pollIntervalMs: 50,
            signal: null,
          });
          if (!hostLock.acquired)
            throw new Error("the CLI blocked the host receipt lock");
          try {
            await writeFile(
              identityFile(environment, "team-install-completed.json"),
              JSON.stringify({ ...prepared, hostId }),
              { mode: 0o600 },
            );
          } finally {
            await hostLock.handle.release();
          }
          return waitForTeamTokenInstall(environment, prepared, 1_000, "acme");
        },
      ),
    ).resolves.toEqual({ hostId, environmentId: teamSlug });
  });

  it("reclaims an operation lock whose recorded process was killed", async () => {
    const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
      env: {},
      stdio: ["pipe", "ignore", "ignore"],
    });
    const exited = once(child, "exit");
    await once(child, "spawn");
    const deadPid = child.pid;
    child.kill("SIGKILL");
    await exited;
    if (deadPid === undefined)
      throw new Error("the fixture process never started");
    await mkdir(dirname(operationPath()), { recursive: true, mode: 0o700 });
    await writeFile(
      operationPath(),
      JSON.stringify({
        pid: deadPid,
        pidStartTime: null,
        acquisitionNonce: randomUUID(),
        acquiredAt: Date.now(),
        reason: "killed-team-install",
      }),
      { mode: 0o600 },
    );
    await expect(
      withTeamTokenInstall(
        environment,
        environmentId,
        true,
        pipeReader(`${TOKEN}\n`).readToken,
        (prepared) => Promise.resolve(prepared),
      ),
    ).resolves.toEqual({
      environmentId,
      tokenHash: createHash("sha256").update(TOKEN).digest("hex"),
    });
    await expect(stat(operationPath())).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
