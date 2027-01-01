import { WindowsStartEvidenceTimeout } from "../service/windows-start-evidence";
import * as Sentry from "@sentry/node";
import { HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE } from "@traycer/protocol/host/lifecycle-constants";
import { spawnAckSentryTags } from "../host/spawn-ack-tags";
import { errorFromUnknown } from "../logger";
import { windowsHandoffSentryTags } from "../service/windows-handoff-tags";
import { withBoundedWaitProgress } from "./bounded-wait-progress";
import {
  type CliError,
  CommandCancelled,
  EXPECTED_CLI_ERROR_CODES,
  processFatalCommandError,
  toCliError,
} from "./errors";
import {
  endBySignal,
  finishAndExit,
  isProcessFatal,
  markCommandSettled,
  markCommandStarted,
} from "./exit";
import {
  createOutput,
  keepConsoleOffStdout,
  type Output,
  type ProgressInfo,
} from "./output";
import {
  type RawRunnerFlags,
  readonlyEnv,
  resolveRuntimeContext,
  type RuntimeContext,
} from "./runtime";
import {
  cliSentryRepeatKey,
  defaultRepeatGateIo,
  recordCliFailureForSentry,
} from "./sentry-repeat-gate";

// Pass null for unknown progress measurements.
export interface CommandContext {
  readonly runtime: RuntimeContext;
  readonly output: Output;
  progress(info: ProgressInfo): void;
}

// A null human result leaves printing to the command. A successful result
// can still carry a nonzero shell status, as when whoami finds no login.
export interface CommandResult {
  readonly data: unknown;
  readonly human: string | null;
  readonly exitCode: number;
}

export type CommandFn = (ctx: CommandContext) => Promise<CommandResult>;

// The runner owns termination. See exit.ts for why commands must let the
// event loop drain on Windows.
export async function runCommand(
  fn: CommandFn,
  flags: RawRunnerFlags,
): Promise<void> {
  await runCommandWithExit(fn, flags, finishAndExit);
}

export async function runCommandWithExit(
  fn: CommandFn,
  flags: RawRunnerFlags,
  finish: (code: number) => Promise<void>,
): Promise<void> {
  const runtime = resolveRuntimeContext(flags, readonlyEnv());
  if (runtime.json) {
    keepConsoleOffStdout();
  }
  const output = createOutput(runtime);
  const ctx: CommandContext = {
    runtime,
    output,
    progress: (info) => output.progress(info),
  };
  runtime.logger.info("CLI command started", {
    environment: runtime.environment,
    json: runtime.json,
    quiet: runtime.quiet,
    noProgress: runtime.noProgress,
    noBootstrap: runtime.noBootstrap,
    nonInteractive: runtime.nonInteractive,
  });
  let result: CommandResult;
  // Bracket the command body so finishAfterProcessFatal in exit.ts defers
  // the drain watchdog during work such as an install swap.
  markCommandStarted();
  try {
    // The waits deep inside the body report through `ctx.progress` too, so
    // Desktop's idle timer sees each one begin (bounded-wait-progress.ts).
    result = await withBoundedWaitProgress(ctx.progress, () => fn(ctx));
  } catch (err) {
    markCommandSettled();
    if (err instanceof CommandCancelled) {
      // No envelope and no line: a process the signal ended wrote neither.
      runtime.logger.info("CLI command cancelled", { signal: err.signal });
      await endBySignal(err.signal);
      return;
    }
    const cliErr = toCliError(err);
    // Classify before reporting. Leave a Sentry breadcrumb for expected
    // errors so later unexpected failures have context.
    const expected = EXPECTED_CLI_ERROR_CODES.has(cliErr.code);
    if (expected) {
      Sentry.addBreadcrumb({
        category: "cli",
        message: "CLI command failed with an expected code",
        data: { code: cliErr.code },
      });
    }
    // Deferring an update when this account cannot restart the service is
    // expected. Log the reason at info. The reconciler can latch this exit
    // for the latest launch if the CLI slot identity is known.
    if (cliErr.exitCode === HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE) {
      runtime.logger.info("CLI command deferred", {
        code: cliErr.code,
        exitCode: cliErr.exitCode,
        emittedAsJson: runtime.json,
      });
    } else {
      runtime.logger.error(
        "CLI command failed",
        {
          code: cliErr.code,
          exitCode: cliErr.exitCode,
          emittedAsJson: runtime.json,
        },
        errorFromUnknown(err),
      );
    }
    output.emitError(cliErr.code, cliErr.message, cliErr.details);
    // The log line and the envelope go out before the repeat gate's file read,
    // the first yield on this path: a process-fatal handler that fires inside
    // that await must find the command's answer already written.
    if (!expected) {
      await reportCommandFailure(runtime, cliErr, err);
    }
    await finish(cliErr.exitCode);
    return;
  }
  markCommandSettled();
  // Desktop trusts terminal ok over a nonzero exit, even if the process
  // failed while the command was running.
  if (isProcessFatal()) {
    runtime.logger.error(
      "CLI command completed after a process-fatal failure",
      { commandExitCode: result.exitCode, emittedAsJson: runtime.json },
      // The originating error was already captured and logged by the fatal
      // handler; this record is about the result going out under an error.
      null,
    );
    // Preserve the command result alongside the fatal error so callers can
    // tell whether the requested action, such as a host restart, completed.
    if (result.human !== null) {
      output.human(result.human);
    }
    const error = processFatalCommandError(result);
    output.emitError(error.code, error.message, error.details);
    await finish(error.exitCode);
    return;
  }
  runtime.logger.info("CLI command completed", {
    exitCode: result.exitCode,
    emittedAsJson: runtime.json,
    hasHumanOutput: result.human !== null,
  });
  if (runtime.json) {
    output.emitResult(result.data);
  } else if (result.human !== null && !runtime.quiet) {
    output.human(result.human);
  }
  await finish(result.exitCode);
}

// Reports a failure the classification above let through, once per kind per
// machine per window (see sentry-repeat-gate.ts). A build without a DSN has no
// client, and then there is nothing to gate and no ledger to write.
async function reportCommandFailure(
  runtime: RuntimeContext,
  cliErr: CliError,
  err: unknown,
): Promise<void> {
  if (Sentry.getClient() === undefined) return;
  const decision = await recordCliFailureForSentry(
    runtime.environment,
    cliSentryRepeatKey(cliErr.code, err, cliErr.message),
    defaultRepeatGateIo,
  );
  if (decision.kind === "report") {
    const { repeatsSinceLastReport } = decision;
    const extra = { repeatsSinceLastReport, ...cliErr.verification };
    const tags =
      err instanceof WindowsStartEvidenceTimeout
        ? err.sentryTags()
        : (spawnAckSentryTags(err) ?? windowsHandoffSentryTags(cliErr));
    Sentry.captureException(err, tags === null ? { extra } : { extra, tags });
    return;
  }
  Sentry.addBreadcrumb({
    category: "cli",
    message: "CLI command failure repeated inside the report window",
    data: { code: cliErr.code, repeatsInWindow: decision.repeatsInWindow },
  });
}
