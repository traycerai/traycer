import * as Sentry from "@sentry/node";
import { HOST_UPDATE_SERVICE_UNSTARTABLE_EXIT_CODE } from "@traycer/protocol/host/lifecycle-constants";
import { spawnAckSentryTags } from "../host/spawn-ack-tags";
import { errorFromUnknown } from "../logger";
import { withBoundedWaitProgress } from "./bounded-wait-progress";
import {
  CLI_ERROR_CODES,
  cliError,
  type CliError,
  EXPECTED_CLI_ERROR_CODES,
  toCliError,
} from "./errors";
import {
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

// Context handed to every CommandFn. `progress(info)` is a thin
// convenience mirroring output.progress so command bodies don't have
// to reach into `ctx.output` for the common case. Field shape matches
// the NDJSON progress event 1:1 - pass `null` for unknown fields.
export interface CommandContext {
  readonly runtime: RuntimeContext;
  readonly output: Output;
  progress(info: ProgressInfo): void;
}

// What a command returns to the runner:
//   - `data` is the structured payload surfaced as `result.data` in NDJSON.
//   - `human` is the optional text to print on the human path.
//     `null` means "command already emitted its own human output" (e.g.
//     host-status renders its own multi-line block).
//   - `exitCode` defaults to 0; non-zero lets a command succeed in the
//     "we did our job, here's the answer" sense while still signalling a
//     state the shell convention treats as a failure (e.g. whoami when
//     not logged in).
export interface CommandResult {
  readonly data: unknown;
  readonly human: string | null;
  readonly exitCode: number;
}

export type CommandFn = (ctx: CommandContext) => Promise<CommandResult>;

export function processFatalCommandError(
  result: Pick<CommandResult, "exitCode" | "data"> | null,
): CliError {
  return cliError({
    code: CLI_ERROR_CODES.UNEXPECTED,
    message: "the CLI process failed while this command was running",
    details:
      result === null
        ? null
        : { commandExitCode: result.exitCode, commandResult: result.data },
    exitCode: 1,
  });
}

// Drives a single command end-to-end:
//   1. Resolve runtime flags + env into a RuntimeContext.
//   2. Build the appropriate Output (NDJSON or human).
//   3. Invoke the command function.
//   4. Render the human result OR emit the NDJSON `result` event.
//   5. On throw: emit the terminal `result` event with status=error and
//      exit with the code on the CliError (or 1 for unknown errors).
//
// The runner owns process termination - callers should not exit themselves.
// It terminates through `finishAndExit`, which records the code on
// `process.exitCode` and lets the loop end rather than calling
// `process.exit()`; see exit.ts for the win32 teardown abort that motivates it.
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
  // Bracketing the ONE await the command body lives in. A process-fatal
  // handler that fires inside it records its code but must leave the exit to
  // this function - it cannot know whether the command is mid-download or mid
  // install-directory swap - and the two `finishAndExit` calls below are where
  // that exit happens. See `finishAfterProcessFatal` in exit.ts.
  markCommandStarted();
  try {
    // The waits deep inside the body report through `ctx.progress` too, so
    // Desktop's idle timer sees each one begin (bounded-wait-progress.ts).
    result = await withBoundedWaitProgress(ctx.progress, () => fn(ctx));
  } catch (err) {
    markCommandSettled();
    const cliErr = toCliError(err);
    // Classify BEFORE reporting. An expired token, a missing argument or a
    // busy host is a typed outcome this command already answers for, and
    // reporting those made the CLI a quarter of the account's error volume.
    // A skipped code still leaves a breadcrumb, so an unexpected capture
    // later in the same process shows what preceded it.
    const expected = EXPECTED_CLI_ERROR_CODES.has(cliErr.code);
    if (expected) {
      Sentry.addBreadcrumb({
        category: "cli",
        message: "CLI command failed with an expected code",
        data: { code: cliErr.code },
      });
    }
    // An automatic update parked over a service this account cannot start
    // again is an expected state, not a failure: one INFO line naming the
    // code (which says why - disabled, or another account's task), never an
    // ERROR with a stack. The park stays visible in the log once per run, and
    // the host's reconciler latches on the exit, so it runs about once per
    // state change (`host/update-service-unstartable.ts`).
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
    // The error envelope was just written to a possibly-piped stdout, and the
    // Sentry client is still live. `finishAndExit` flushes the first and shuts
    // down the second before letting the loop end - see exit.ts for why the
    // process no longer tears itself down here.
    await finish(cliErr.exitCode);
    return;
  }
  markCommandSettled();
  // A process-fatal handler (unhandled rejection / uncaught exception) may
  // have fired WHILE this command was running. Draining is what makes that
  // survivable - the command keeps going and can still return a result - but
  // the process has already failed, and Desktop now trusts a terminal `ok`
  // over a non-zero exit. Emitting success here would report a failed
  // install/update/ensure as successful, so report what actually happened.
  // This is also where the drain watchdog is armed for such a process: the
  // fatal handler recorded its 1 at once but deferred the arming to here, so
  // its `process.exit` cannot land inside the work the command was doing.
  if (isProcessFatal()) {
    runtime.logger.error(
      "CLI command completed after a process-fatal failure",
      { commandExitCode: result.exitCode, emittedAsJson: runtime.json },
      // The originating error was already captured and logged by the fatal
      // handler; this record is about the result going out under an error.
      null,
    );
    // The status stays `error`, but what the command did is not thrown away:
    // by now it has run to its end, and a `host restart` that reports only
    // "the process failed" leaves the caller unable to tell whether the host
    // was restarted (traycerai/traycer#2093). The envelope carries the
    // command's own result beside its exit code, and the human path prints the
    // command's text ahead of the error line.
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
  // Terminal `result` line just went out. `finishAndExit` still flushes it
  // first - that is the flush the `host available --include-pre-releases`
  // truncation turned on, and it is unrelated to the teardown abort the rest
  // of that helper addresses. See std-write.ts and exit.ts.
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
    const extra = { repeatsSinceLastReport: decision.repeatsSinceLastReport };
    const tags = spawnAckSentryTags(err);
    Sentry.captureException(err, tags === null ? { extra } : { extra, tags });
    return;
  }
  Sentry.addBreadcrumb({
    category: "cli",
    message: "CLI command failure repeated inside the report window",
    data: { code: cliErr.code, repeatsInWindow: decision.repeatsInWindow },
  });
}
