import {
  acquireCredentialsLock,
  type CredentialsLockHandle,
} from "@traycer/protocol/config/credentials-lock";
import { errorCode } from "@traycer/protocol/config/credentials-fs";
import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Output } from "../runner/output";
import type { Environment } from "../runner/environment";
import {
  CLI_ERROR_CODES,
  CommandCancelled,
  cliError,
  type CancelSignal,
} from "../runner/errors";
import { hostTeamInstallTokenPath } from "../store/paths";

/** Far larger than any install token authn mints; bounds the stdin reader. */
export const MAX_INSTALL_TOKEN_LENGTH = 4096;

const INSTALL_TOKEN_SHAPE = /^[A-Za-z0-9._~+/=-]+$/;
const INSTALL_REFUSAL_FILE = "team-install-refused.json";

/** An aborted wait ends at once and reads as a lock that was not acquired. */
async function acquireInstallLock(
  lockPath: string,
  reason: string,
  signal: AbortSignal | null,
): Promise<CredentialsLockHandle> {
  const lock = await acquireCredentialsLock({
    lockPath,
    reason,
    waitMs: 30_000,
    pollIntervalMs: 50,
    signal,
  });
  if (!lock.acquired) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "host install: another team install is in progress.",
      details: null,
      exitCode: 1,
    });
  }
  return lock.handle;
}

/**
 * Stages a validated token and its target in the existing host token file.
 * A sibling temp file and rename prevent a partial credential read.
 *
 * `cancelled` ends the wait for the token file's lock, and a stage it aborts
 * throws having published nothing, and having retired nothing unless the
 * cancel landed while the refusal file was being removed. Every throw leaves
 * before the rename: once the stage is published this returns.
 */
async function stageTeamInstallToken(
  environment: Environment,
  token: string,
  environmentId: string,
  cancelled: AbortSignal,
): Promise<void> {
  const path = hostTeamInstallTokenPath(environment);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = await acquireInstallLock(
    `${path}.lock`,
    "team-install-token-stage",
    cancelled,
  );
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    try {
      await writeFile(
        temporary,
        `${JSON.stringify({ token, environmentId })}\n`,
        { mode: 0o600, flag: "wx" },
      );
      // The creation mode is filtered by the umask; this is not.
      await chmod(temporary, 0o600);
      // An acquisition aborted as it took the lock still holds it, and a
      // cancel can land during the write above.
      cancelled.throwIfAborted();
      // A retry can carry the very same token and selector.
      await rm(join(dirname(path), INSTALL_REFUSAL_FILE), { force: true });
      // A cancel during that removal must not replace the stage that is there.
      cancelled.throwIfAborted();
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    // Published: the new stage stands, and only now is the old attempt's
    // evidence retired. A retry of the same attempt keeps the host's record
    // that it may already have reached the account service. Tidying is not
    // part of staging, so a fault here leaves the new stage to be installed.
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await rm(join(dirname(path), "team-install-completed.json"), {
      force: true,
    }).catch(() => undefined);
    if (
      (await readAttemptRecord(path)) !== attemptKey(tokenHash, environmentId)
    )
      await rm(attemptRecordPath(path), { force: true }).catch(() => undefined);
  } finally {
    await lock.release();
  }
}

/** The host's record of a redeem it sent for a stage, beside that stage. */
function attemptRecordPath(stagePath: string): string {
  return join(dirname(stagePath), "team-install-recovery-attempted.json");
}

function attemptKey(tokenHash: string, environmentId: string): string {
  return `${tokenHash}:${environmentId}`;
}

/**
 * Which attempt the host's record names: `null` when there is none or it is a
 * refusal an older host kept, `"unknown"` when it cannot be read. Every other
 * form (bare, or a saved delivery) says the host may already have sent that
 * attempt to the account service.
 */
async function readAttemptRecord(
  stagePath: string,
): Promise<string | "unknown" | null> {
  let raw: string;
  try {
    raw = await readFile(attemptRecordPath(stagePath), "utf8");
  } catch (error) {
    return errorCode(error) === "ENOENT" ? null : "unknown";
  }
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    return "unknown";
  }
  if (
    record === null ||
    typeof record !== "object" ||
    !("tokenHash" in record) ||
    !("environmentId" in record) ||
    typeof record.tokenHash !== "string" ||
    typeof record.environmentId !== "string"
  )
    return "unknown";
  if ("refused" in record) return null;
  return attemptKey(record.tokenHash, record.environmentId);
}

export interface PreparedTeamTokenInstall {
  readonly environmentId: string;
  readonly tokenHash: string;
}

class TeamInstallMayContinue extends CommandCancelled {}

export function rethrowTeamInstallError(error: unknown, output: Output): never {
  if (error instanceof TeamInstallMayContinue) {
    output.humanRequired(
      "This computer may still join the team. Check the team's Computers list in Traycer before trying again.",
    );
  }
  throw error;
}

/** True only when this command withdrew its unclaimed token under the lock. */
async function clearMatchingTeamInstallToken(
  environment: Environment,
  tokenHash: string,
): Promise<boolean> {
  const path = hostTeamInstallTokenPath(environment);
  const lock = await acquireInstallLock(
    `${path}.lock`,
    "team-install-token-clear",
    null,
  );
  try {
    let staged: unknown;
    try {
      staged = JSON.parse(await readFile(path, "utf8"));
    } catch {
      return false;
    }
    if (
      staged !== null &&
      typeof staged === "object" &&
      "token" in staged &&
      typeof staged.token === "string" &&
      "environmentId" in staged &&
      typeof staged.environmentId === "string" &&
      createHash("sha256").update(staged.token).digest("hex") === tokenHash
    ) {
      // Once the host has sent this attempt, or its record cannot be read,
      // only the account service knows whether it committed: the stage stays
      // for the host to finish or end.
      const record = await readAttemptRecord(path);
      if (
        record === "unknown" ||
        record === attemptKey(tokenHash, staged.environmentId)
      )
        return false;
      await rm(path, { force: true });
      return true;
    }
    return false;
  } finally {
    await lock.release();
  }
}

/**
 * Serialize staging through the caller's terminal result. The separate lock
 * leaves the host free to acquire the short token-file lock and write its receipt.
 * Credentials locking reclaims a holder only when its PID/fingerprint is dead.
 */
export async function withTeamTokenInstall<T>(
  environment: Environment,
  environmentId: string | null,
  piped: boolean,
  readToken: (canPrompt: boolean) => Promise<string>,
  run: (
    prepared: PreparedTeamTokenInstall | null,
    beginCommit: () => void,
  ) => Promise<T>,
): Promise<T> {
  if (environmentId === null || !piped) return run(null, NOTHING_STAGED);
  let raw: string;
  try {
    raw = await readToken(false);
  } catch {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "host install: couldn't read the install token from stdin.",
      details: null,
      exitCode: 1,
    });
  }
  const token = raw.trim();
  if (token.length === 0) return run(null, NOTHING_STAGED);
  if (
    token.length > MAX_INSTALL_TOKEN_LENGTH ||
    !INSTALL_TOKEN_SHAPE.test(token)
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "host install: that isn't a team host install token.",
      details: null,
      exitCode: 1,
    });
  }
  return withStagedTeamToken(environment, token, environmentId, run);
}

/** With no token staged there is nothing a cancel would retract. */
const NOTHING_STAGED = (): void => undefined;

const CANCEL_SIGNALS: readonly CancelSignal[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Bound to the environment id authn resolved the slug to, so the receipt is checked
 * against the team the host actually enrols with.
 *
 * `run` calls `beginCommit` as it begins the step that cannot be cancelled:
 * the one that stops, swaps or starts the host. Until then a cancel signal
 * ends the run here with `CommandCancelled`, so the stage is cleared as for
 * any run that fails, and the runner then ends the process by that signal.
 * A signal that lands before the stage is published ends the stage where it
 * is, its lock wait included, and there is then no stage to clear.
 * During the commit a signal leaves the stage for the starting host. The
 * receipt wait takes signals again once service changes are complete.
 * A run cancelled before the commit cannot start the host because
 * `beginCommit` throws.
 */
export async function withStagedTeamToken<T>(
  environment: Environment,
  token: string,
  environmentId: string,
  run: (
    prepared: PreparedTeamTokenInstall,
    beginCommit: () => void,
  ) => Promise<T>,
): Promise<T> {
  const operationLock = await acquireInstallLock(
    `${hostTeamInstallTokenPath(environment)}.operation.lock`,
    "team-install-operation",
    null,
  );
  const tokenHash = createHash("sha256").update(token).digest("hex");
  let staged = false;
  let succeeded = false;
  const cancel: { by: CancelSignal | null } = { by: null };
  const cancelling = new AbortController();
  const listeners: (() => void)[] = [];
  const stopListening = (): void => {
    for (const remove of listeners.splice(0)) remove();
  };
  const cancelled = new Promise<never>((_, reject) => {
    for (const signal of CANCEL_SIGNALS) {
      const onSignal = (): void => {
        cancel.by = signal;
        stopListening();
        cancelling.abort();
        reject(new CommandCancelled(signal));
      };
      process.on(signal, onSignal);
      listeners.push(() => process.off(signal, onSignal));
    }
  });
  // Awaited only in the race below: a cancel that lands while the stage is
  // being written must not read as an unhandled rejection.
  cancelled.catch(() => undefined);
  try {
    try {
      await stageTeamInstallToken(
        environment,
        token,
        environmentId,
        cancelling.signal,
      );
    } catch (error) {
      // Nothing was published, so whatever ended a cancelled stage, the
      // person's cancel is the run's answer.
      if (cancel.by !== null) throw new CommandCancelled(cancel.by);
      throw error;
    }
    staged = true;
    if (cancel.by !== null) throw new CommandCancelled(cancel.by);
    const running = run({ environmentId, tokenHash }, () => {
      if (cancel.by !== null) throw new CommandCancelled(cancel.by);
      stopListening();
    });
    const result = await Promise.race([running, cancelled]).catch(
      async (error: unknown) => {
        // A cancelled run goes on until the process ends or `beginCommit`
        // refuses it; either way its end is nobody's answer.
        if (cancel.by !== null) running.catch(() => undefined);
        else if (error instanceof CommandCancelled) {
          // The service change finished and the receipt wait was interrupted.
          // A host holding the lock may already have redeemed the token.
          staged = false;
          const withdrawn = await clearMatchingTeamInstallToken(
            environment,
            tokenHash,
          ).catch(() => false);
          if (!withdrawn) throw new TeamInstallMayContinue(error.signal);
        }
        throw error;
      },
    );
    succeeded = !(
      result !== null &&
      typeof result === "object" &&
      "exitCode" in result &&
      typeof result.exitCode === "number" &&
      result.exitCode !== 0
    );
    return result;
  } finally {
    stopListening();
    try {
      if (staged && !succeeded) {
        await clearMatchingTeamInstallToken(environment, tokenHash);
      }
    } finally {
      await operationLock.release();
    }
  }
}

const completedInstallSchema = z.strictObject({
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  environmentId: z.string().min(1),
  hostId: z.uuid(),
});
const refusedInstallSchema = completedInstallSchema
  .omit({ hostId: true })
  .extend({
    reason: z.literal("already-registered"),
  });

/**
 * Allow 60 s to redeem the token, 45 s for the supervised restart and boot
 * (the default health-probe budget), and 15 s for the restarted host to
 * confirm its team binding with authn.
 */
export const TEAM_INSTALL_RECEIPT_WAIT_MS = 60_000 + 45_000 + 15_000;

export function teamUseCommand(teamSelector: string): string {
  const selector = /^[A-Za-z0-9_/-]+$/.test(teamSelector)
    ? teamSelector
    : `'${teamSelector.replaceAll("'", process.platform === "win32" ? "''" : "'\\''")}'`;
  return `traycer host use ${selector}`;
}

/** Only the host's receipt for this exact attempt confirms enrollment. */
export async function waitForTeamTokenInstall(
  environment: Environment,
  prepared: PreparedTeamTokenInstall,
  timeoutMs: number,
  teamSelector: string,
): Promise<{ readonly hostId: string; readonly environmentId: string }> {
  const identityDir = dirname(hostTeamInstallTokenPath(environment));
  const path = join(identityDir, "team-install-completed.json");
  const refusalPath = join(identityDir, INSTALL_REFUSAL_FILE);
  const deadline = Date.now() + timeoutMs;
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), Math.max(0, timeoutMs));
  const listeners = CANCEL_SIGNALS.map((signal) => {
    const onSignal = (): void => abort.abort(new CommandCancelled(signal));
    process.on(signal, onSignal);
    return () => process.off(signal, onSignal);
  });
  try {
    for (;;) {
      try {
        const raw: unknown = JSON.parse(
          await readFile(path, { encoding: "utf8", signal: abort.signal }),
        );
        const receipt = completedInstallSchema.safeParse(raw);
        if (
          !abort.signal.aborted &&
          Date.now() < deadline &&
          receipt.success &&
          receipt.data.tokenHash === prepared.tokenHash &&
          receipt.data.environmentId === prepared.environmentId
        ) {
          return {
            hostId: receipt.data.hostId,
            environmentId: receipt.data.environmentId,
          };
        }
      } catch {
        // Neither filesystem diagnostics nor malformed file contents escape.
      }
      const refusal = refusedInstallSchema.safeParse(
        await readFile(refusalPath, { encoding: "utf8", signal: abort.signal })
          .then((raw): unknown => JSON.parse(raw))
          .catch(() => null),
      );
      if (
        !abort.signal.aborted &&
        Date.now() < deadline &&
        refusal.success &&
        refusal.data.tokenHash === prepared.tokenHash &&
        refusal.data.environmentId === prepared.environmentId
      ) {
        throw cliError({
          code: CLI_ERROR_CODES.AUTH_REJECTED,
          message: `This computer is already registered. To give it to the team, run \`${teamUseCommand(teamSelector)}\` on this computer.`,
          details: null,
          exitCode: 1,
        });
      }
      if (abort.signal.reason instanceof CommandCancelled) {
        throw abort.signal.reason;
      }
      const remaining = deadline - Date.now();
      if (abort.signal.aborted || remaining <= 0) {
        throw cliError({
          code: CLI_ERROR_CODES.AUTH_REJECTED,
          message:
            "host install: couldn't confirm that this computer joined the team. Check the team's Computers list in Traycer before retrying. Install tokens work once and expire after one hour; create a new token if needed.",
          details: null,
          exitCode: 1,
        });
      }
      await new Promise<void>((resolve) =>
        setTimeout(resolve, Math.min(100, remaining)),
      );
    }
  } finally {
    for (const remove of listeners) remove();
    clearTimeout(timeout);
  }
}
