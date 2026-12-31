// Desktop reads CLI output through pipes. Writes can be asynchronous, and
// process.exit() can discard buffered bytes even on success, truncating the
// final NDJSON line when it exceeds the pipe's capacity.
//
// Track each write's completion callback and await both stream tails in
// flushStdio() before exiting. On Bun an empty write's callback can run
// before earlier writes finish, and writableLength can be zero with bytes
// outstanding. A drain event requires a write that returned false.
//
// Use process.stdout and process.stderr so callers and tests observe the
// same streams. Keep the supervisor's synchronous exception here too.

import { writeSync } from "node:fs";

const FLUSH_TIMEOUT_MS = 10_000;

/**
 * Bound for the EAGAIN retry in `writeStdoutSync`. A non-blocking pipe can
 * refuse a write; the bound keeps a wedged reader from hanging a supervisor
 * start rather than letting it spin forever.
 */
const MAX_SYNC_WRITE_RETRIES = 1_000;

/**
 * `traycer host start` exits directly (see runner/exit.ts) without awaiting
 * flushStdio(). Write synchronously so even the incumbent-declined and
 * invalid-probe paths deliver the banner or JSON event before exiting.
 */
export function writeStdoutSync(chunk: Buffer): void {
  let written = 0;
  let attempts = 0;
  while (written < chunk.length && attempts < MAX_SYNC_WRITE_RETRIES) {
    try {
      written += writeSync(1, chunk, written, chunk.length - written);
    } catch (cause) {
      const code =
        typeof cause === "object" && cause !== null && "code" in cause
          ? (cause as { readonly code: unknown }).code
          : null;
      // Anything but a "try again" is unrecoverable here - a closed or broken
      // pipe has no reader left to serve.
      if (code !== "EAGAIN") return;
      attempts += 1;
    }
  }
}

// Tail of the write-completion chain per descriptor. Replaced on every write,
// so resolved links are collectable and a long-running `host logs --follow`
// does not accumulate them.
let stdoutTail: Promise<void> = Promise.resolve();
let stderrTail: Promise<void> = Promise.resolve();

// Streams that already carry the `error` listener below. A WeakSet so a
// stream a test swaps out is not kept alive by this module.
const guardedStreams = new WeakSet<NodeJS.WriteStream>();

// Aborted, once, the first time a write to `process.stdout` fails with EPIPE.
// One controller for the process: a reader that went away does not come back.
const stdoutReaderClosedController = new AbortController();

/**
 * On stdout EPIPE, streaming commands such as `host logs --follow` run
 * interrupt cleanup and exit 0. One-shot commands keep their own exit code
 * so a reader disconnect cannot interrupt `host update` mid-swap.
 */
export function stdoutReaderClosed(): AbortSignal {
  return stdoutReaderClosedController.signal;
}

function noteWriteError(
  stream: NodeJS.WriteStream,
  error: Error | null | undefined,
): void {
  if (stream !== process.stdout) return;
  if (error === null || error === undefined) return;
  if (!("code" in error) || error.code !== "EPIPE") return;
  if (stdoutReaderClosedController.signal.aborted) return;
  stdoutReaderClosedController.abort();
}

/**
 * Even when the write callback settles, EPIPE also emits an `error` event
 * that would be fatal without a listener. Absorb EPIPE and rethrow other
 * errors only when this guard is the sole listener. A relocated command
 * installs its own handler to survive a closed PTY.
 *
 * Prepend the guard so it counts even `once` listeners. Node removes them
 * before invoking them, so a later guard could rethrow a handled error.
 */
function ignoreClosedReader(stream: NodeJS.WriteStream): void {
  if (guardedStreams.has(stream)) return;
  guardedStreams.add(stream);
  stream.prependListener("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") {
      noteWriteError(stream, error);
      return;
    }
    if (stream.listenerCount("error") > 1) return;
    throw error;
  });
}

/**
 * Install once at process entry, before writers that bypass this module
 * (maintenance-lease frames, relayed output and console calls) can hit
 * EPIPE. Repeated installation is safe.
 */
export function installStdioErrorGuards(): void {
  ignoreClosedReader(process.stdout);
  ignoreClosedReader(process.stderr);
}

function tracked(
  stream: NodeJS.WriteStream,
  chunk: string | Buffer,
  tail: Promise<void>,
): Promise<void> {
  const written = new Promise<void>((resolve) => {
    // The callback fires once the chunk has been handed off, INCLUDING on
    // error (e.g. EPIPE when the reader closed), so this always settles and
    // a failed write cannot wedge the flush.
    stream.write(chunk, (error) => {
      noteWriteError(stream, error);
      resolve();
    });
  });
  return tail.then(() => written);
}

export function writeStdout(text: string): void {
  stdoutTail = tracked(process.stdout, text, stdoutTail);
}

// Raw byte passthrough for callers already holding a Buffer (`host logs
// --follow` streams file chunks verbatim). Kept separate from `writeStdout`
// so those bytes are never round-tripped through a string.
export function writeStdoutBytes(chunk: Buffer): void {
  stdoutTail = tracked(process.stdout, chunk, stdoutTail);
}

export function writeStderr(text: string): void {
  stderrTail = tracked(process.stderr, text, stderrTail);
}

/**
 * Await every write issued through this module. MUST be awaited before any
 * `process.exit()` that follows CLI output - see the module comment for what
 * gets lost otherwise.
 *
 * Never rejects, and never blocks teardown indefinitely: a write whose
 * completion callback never arrives (a stubbed stream in a test, an exotic
 * descriptor) falls back to a bounded wait rather than hanging the CLI. The
 * timer is cleared on the normal path so it cannot hold the event loop open.
 */
export async function flushStdio(): Promise<void> {
  await Promise.all([bounded(stdoutTail), bounded(stderrTail)]);
}

function bounded(tail: Promise<void>): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
    void tail.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });
}
