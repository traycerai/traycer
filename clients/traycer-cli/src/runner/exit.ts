import { writeSync } from "node:fs";
import * as Sentry from "@sentry/node";
import { getGlobalDispatcher } from "undici";
import { destroySentryTransportRequests } from "../sentry-transport";
import type { CancelSignal, CliError } from "./errors";
import { flushStdio } from "./std-write";

// Let the loop drain with process.exitCode. On Windows, process.exit() can
// interrupt libuv teardown so a late uv_async_send targets a closing handle
// and aborts an otherwise successful command.
//
// The host-start supervisor exits directly after its own bounded drains and
// terminal marker. Waiting here on stderr inherited by a grandchild could
// delay the service manager’s relaunch decision by another watchdog interval.
// Signal listeners alone do not keep the loop alive.
//
// Record the code and arm the watchdog before the first await in finishAndExit.
// Even teardown can hang, so each blocking step also needs its own timeout.

// Keep the watchdog above the combined timeouts for stdio (10s), Sentry
// (2s) and dispatcher close and destroy (1s each). Desktop's 45s JSON
// timeout covers the command too. After a fatal, the watchdog bounds
// lingering dispatcher sockets.
export const DRAIN_WATCHDOG_MS = 15_000;

const SENTRY_CLOSE_TIMEOUT_MS = 2_000;

// Graceful first, then forced. `close()` waits for running requests with no
// timeout of its own, so it can outlive the process it is trying to end.
const DISPATCHER_CLOSE_TIMEOUT_MS = 1_000;

// The code the process will exit with. Not read back off `process.exitCode`:
// anything else in the process may write that, and arbitration here has to be
// over the codes THIS module was actually given.
let recordedExitCode: number | null = null;
let watchdogTimer: NodeJS.Timeout | null = null;
let networkTeardown: Promise<void> | null = null;
// An unhandled rejection or uncaught exception can fail the process even
// while the command continues. A nonzero command exit alone is insufficient.
let processFatal: { readonly refusal: CliError | null } | null = null;

/** Returns whether the active command owns the terminal output. */
export function markProcessFatal(refusal: CliError | null): boolean {
  processFatal = { refusal };
  return commandInFlight;
}

export function processFatalRefusal(): CliError | null {
  return processFatal?.refusal ?? null;
}

// Suppress terminal ok after a fatal. Desktop trusts it over a nonzero exit.
export function isProcessFatal(): boolean {
  return processFatal !== null;
}

let commandInFlight = false;

export function markCommandStarted(): void {
  commandInFlight = true;
}

export function markCommandSettled(): void {
  commandInFlight = false;
  if (fatalInFlightCeiling !== null) {
    clearTimeout(fatalInFlightCeiling);
    fatalInFlightCeiling = null;
  }
}

// Allow time for a download, install swap, service restart and health probe.
// If a fatal broke the command's resolver and a socket keeps the loop alive,
// this separate ceiling starts shutdown even if the command never settles.
const FATAL_IN_FLIGHT_CEILING_MS = 10 * 60_000;
let fatalInFlightCeiling: NodeJS.Timeout | null = null;

// Record failure immediately in case the loop drains before the command
// settles. The runner owns shutdown while the command is active, subject to
// the ceiling above. Arming the short drain watchdog mid-swap could leave
// the service stopped and the install half replaced. Outside a command,
// start shutdown here because there may be no runner to finish it.
export function finishAfterProcessFatal(): Promise<void> {
  if (!commandInFlight) return finishAndExit(1);
  recordExitCode(1);
  if (fatalInFlightCeiling === null) {
    const timer = setTimeout(() => {
      fatalInFlightCeiling = null;
      void finishAndExit(1);
    }, FATAL_IN_FLIGHT_CEILING_MS);
    timer.unref();
    fatalInFlightCeiling = timer;
  }
  return Promise.resolve();
}

/**
 * Finish the process: record the code, arm the backstop, flush output, shut
 * down what we own, then let the event loop end naturally.
 *
 * Callers should `return` immediately after awaiting this - it does not stop
 * execution the way `process.exit()` did.
 */
export async function finishAndExit(exitCode: number): Promise<void> {
  recordExitCode(exitCode);
  armDrainWatchdog();

  // Pipe writes can be async. Flush each caller's new output so a terminal
  // NDJSON line larger than the pipe buffer isn't truncated.
  await flushStdio();

  // All callers share the same network clients.
  networkTeardown ??= closeNetworkClients();
  await networkTeardown;
}

const SIGNAL_NUMBERS: Record<CancelSignal, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGTERM: 15,
};

/**
 * End the process by `signal`, for a command that took it, finished its own
 * cleanup and removed its listeners. What was written is flushed, then the
 * signal is raised again: with no listener left it ends the process as it
 * would have without this command's handling, and the work the command
 * abandoned ends with it rather than being drained.
 *
 * Where the signal cannot be raised (a closed console's SIGHUP on Windows)
 * the process finishes with the status a shell shows for that signal.
 */
export async function endBySignal(signal: CancelSignal): Promise<void> {
  await flushStdio();
  try {
    process.kill(process.pid, signal);
  } catch {
    await finishAndExit(128 + SIGNAL_NUMBERS[signal]);
  }
}

// Keep the first nonzero code so later success cannot erase a fatal error.
function recordExitCode(exitCode: number): void {
  if (recordedExitCode === null || (recordedExitCode === 0 && exitCode !== 0)) {
    recordedExitCode = exitCode;
  }
  process.exitCode = recordedExitCode;
}

// Arm once to avoid competing exits. Unref so a healthy drain never waits
// on the watchdog itself.
function armDrainWatchdog(): void {
  if (watchdogTimer !== null) return;
  const timer = setTimeout(() => {
    // Read the code at FIRE time, not at arm time: a later `finishAndExit` may
    // legitimately have upgraded it.
    const code = recordedExitCode ?? 0;
    // Write the stall diagnostic synchronously. Async output might not
    // reach stderr before process.exit().
    try {
      writeSync(
        2,
        `traycer: exit stalled ${DRAIN_WATCHDOG_MS}ms after completion; forcing exit ${code}\n`,
      );
    } catch {
      // A closed or broken stderr must not turn a forced exit into a throw.
    }
    process.exit(code);
  }, DRAIN_WATCHDOG_MS);
  timer.unref();
  watchdogTimer = timer;
}

// Bound network shutdown so stalled requests cannot prevent exit.
async function closeNetworkClients(): Promise<void> {
  // `close()` rather than `flush()`: flush drains the queue but leaves the
  // client enabled. Neither, however, retires the transport's SOCKETS - in
  // Sentry 10.x `close` is `flush` plus `enabled = false`, and its request
  // path installs no timeout. So bound the flush, then destroy whatever is
  // still in flight. See sentry-transport.ts for the measurement.
  await bounded(
    quietly(() => Sentry.close(SENTRY_CLOSE_TIMEOUT_MS)),
    SENTRY_CLOSE_TIMEOUT_MS,
  );
  // Silently drop outstanding telemetry rather than delay the user's command.
  destroySentryTransportRequests();

  // After a fatal, work outside the runner (relocation or maintenance)
  // may still need the shared dispatcher. After close, undici rejects dispatch
  // with ClientClosedError. Fetch surfaces a generic TypeError that can mimic
  // a registry outage. Memoized teardown keeps the skip in effect for the
  // rest of the process. The watchdog bounds lingering sockets.
  // On normal exit, bound close because a stalled response can block it.
  if (processFatal !== null) return;

  const dispatcher = getGlobalDispatcher();
  const closed = await bounded(
    quietly(() => dispatcher.close()),
    DISPATCHER_CLOSE_TIMEOUT_MS,
  );
  if (!closed) {
    // `destroy()` aborts in-flight requests instead of waiting them out.
    await bounded(
      quietly(() => dispatcher.destroy()),
      DISPATCHER_CLOSE_TIMEOUT_MS,
    );
  }
}

// False on timeout lets the caller escalate. Clear the timer on completion
// so it cannot delay exit.
function bounded(work: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    void work.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

// Ignore teardown errors so they cannot replace the command's exit code.
async function quietly(step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch {
    // Intentionally silent - see above.
  }
}
