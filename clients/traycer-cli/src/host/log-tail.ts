import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";

// `tail -f` over a file OTHER processes append to, behind `host logs --follow`.
//
// Keep TTY mirroring off the supervisor event loop. Blocking writes can
// prevent Ctrl-C from reaching the host.
//
// Poll file stats. fs.watch can miss FSEvents truncation on
// macOS and races on the read offset under concurrent appends, and the host
// log is rotated (renamed aside, recreated) by `rotateHostLogIfOversized`
// while a follower is attached.
//
// The file is re-opened every tick rather than held: that is what makes a
// rotation transparent (the next open lands on whatever file now holds the
// path) and closes the TOCTOU window between "stat the path" and "read the
// handle".
export const LOG_TAIL_POLL_INTERVAL_MS = 500;
/** ~30s at the default poll interval. */
export const LOG_TAIL_MAX_MISSING_RETRIES = 60;

// Bound for ONE poll's read. `host.log` grows to the host's own 10 MB rotation
// threshold within a lifetime, and past it when that rotation cannot happen
// (nothing truncates it; the supervisor rotates only at a start), so a follower
// that allocated `size - offset` in one go would size a buffer off a file
// another process controls. Advance by bytes read and resume next tick.
const MAX_TICK_READ_BYTES = 1024 * 1024;

// Trailing bytes remembered from what has already been consumed, re-verified
// at the same position before each read. This is the RELIABLE replacement
// check; the inode below is only a fast path.
//
// Inode comparison is not sufficient on its own: `unlink` followed by
// `writeFileSync` routinely REUSES the just-freed inode, so a rotation can
// present the same inode. Changed bytes reveal replacement.
const CONTINUITY_BYTES = 64;

export interface LogTailOptions {
  readonly path: string;
  /**
   * Sink for newly appended bytes. Called OUTSIDE the file I/O try/catch, so a
   * throwing sink can never be mistaken for a missing file and rewind the
   * offset to zero (which would replay the whole log).
   */
  onBytes(chunk: Buffer): void;
  /** The file stayed unreadable past `maxMissingRetries`; the tail has stopped. */
  onExhausted(): void;
  readonly pollIntervalMs: number;
  readonly maxMissingRetries: number;
}

export interface LogTail {
  /** Stop polling. Idempotent; never emits again afterwards. */
  stop(): void;
}

/**
 * Follow `path` from its CURRENT end, so a follower never replays history it
 * was not asked for. `host logs` prints the existing tail itself first.
 */
export function startLogTail(options: LogTailOptions): LogTail {
  // Capture identity with size to detect replacement before the first poll.
  const start = initialPosition(options.path);
  let offset = start.size;
  let stopped = false;
  let missingRetries = 0;
  let timer: NodeJS.Timeout | null = null;
  // Identity of the file the current `offset` counts bytes in. Size alone
  // cannot answer "same file or a replacement?": a follower that consumed N
  // bytes, missed the file during a rotation, and returns to a REPLACEMENT
  // already past N bytes sees `size > offset` and resumes at N - silently
  // eating the new file's first N bytes. That is reachable whenever the log is
  // rotated under a live `host logs --follow` and the host is reinstalled
  // promptly.
  //
  // Two independent signals, because neither covers every platform:
  //   - the inode, when the OS supplies a real one. Definitive on POSIX;
  //     `fs.Stats.ino` is frequently 0 on Windows, hence the second.
  //   - a CONFIRMED disappearance (ENOENT) since the last successful read.
  //     Narrower than "any error on purpose": an EACCES or a locked handle
  //     must NOT rewind, which is the whole point of preserving the offset
  //     across transient failures.
  let fileIdentity: number | null = start.identity;
  let sawFileMissing = false;
  let continuity: Buffer | null = start.continuity;
  // The initial stat failed for a reason that is NOT "the file is absent" - a
  // transient EACCES, a Windows sharing violation. Offset 0 would then treat a
  // pre-existing log as newly appended and replay all of it into a terminal
  // that asked to start at the end, so instead the first successful
  // observation establishes EOF and emits nothing.
  let establishEofOnFirstRead = start.kind === "unreadable";

  /**
   * Is the file under `path` still the one `offset` counts bytes in? Rewinds
   * when it is not, so a rotation cannot make the follower skip the new file's
   * first N bytes.
   */
  const rewindIfReplaced = (
    identity: number | null,
    size: number,
    continuityHolds: boolean,
  ): void => {
    const replaced =
      sawFileMissing ||
      !continuityHolds ||
      (identity !== null && fileIdentity !== null && identity !== fileIdentity);
    // Truncated in place, or replaced: re-read from the top either way. Size
    // is still the right signal for truncation - same file, fewer bytes.
    if (replaced || size < offset) {
      offset = 0;
      continuity = null;
    }
    fileIdentity = identity;
    sawFileMissing = false;
  };

  const rememberTail = (chunk: Buffer): void => {
    const combined =
      continuity === null ? chunk : Buffer.concat([continuity, chunk]);
    continuity =
      combined.length <= CONTINUITY_BYTES
        ? Buffer.from(combined)
        : Buffer.from(combined.subarray(combined.length - CONTINUITY_BYTES));
  };

  const schedule = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      // `tick` catches its own I/O, but a throwing sink (or anything else
      // unexpected) would otherwise surface as an unhandled rejection from a
      // detached timer. Stop polling and contain it.
      void tick().catch(() => {
        stopped = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      });
    }, options.pollIntervalMs);
  };

  const tick = async (): Promise<void> => {
    if (stopped) return;
    let chunk: Buffer | null = null;
    try {
      const handle = await open(options.path, "r");
      try {
        const stats = await handle.stat();
        if (establishEofOnFirstRead && !sawFileMissing) {
          // Adopt EOF to skip history and seed from the same handle to detect
          // later rewrites.
          offset = stats.size;
          establishEofOnFirstRead = false;
          fileIdentity = stats.ino > 0 ? stats.ino : null;
          continuity = null;
          const seed = Math.min(stats.size, CONTINUITY_BYTES);
          if (seed > 0) {
            const seedBuffer = Buffer.alloc(seed);
            const seedRead = await handle.read(
              seedBuffer,
              0,
              seed,
              stats.size - seed,
            );
            if (seedRead.bytesRead === seed) continuity = seedBuffer;
          }
          sawFileMissing = false;
        } else {
          // A confirmed disappearance after the unreadable construction-time
          // observation means this readable file is a replacement. Its bytes
          // did not predate the follower, so consume it from byte zero instead
          // of adopting its current EOF and silently dropping its prefix.
          if (establishEofOnFirstRead) {
            establishEofOnFirstRead = false;
            offset = 0;
            continuity = null;
          }
          let continuityHolds = true;
          if (continuity !== null && offset >= continuity.length) {
            const probe = Buffer.alloc(continuity.length);
            const read = await handle.read(
              probe,
              0,
              continuity.length,
              offset - continuity.length,
            );
            continuityHolds =
              read.bytesRead === continuity.length && probe.equals(continuity);
          }
          rewindIfReplaced(
            stats.ino > 0 ? stats.ino : null,
            stats.size,
            continuityHolds,
          );
        }
        if (stats.size > offset) {
          const length = Math.min(stats.size - offset, MAX_TICK_READ_BYTES);
          const buffer = Buffer.alloc(length);
          const { bytesRead } = await handle.read(buffer, 0, length, offset);
          if (bytesRead > 0) chunk = buffer.subarray(0, bytesRead);
        }
      } finally {
        await handle.close();
      }
      // Reset after close so persistent read or close failures exhaust
      // retries.
      missingRetries = 0;
    } catch (cause) {
      // A CONFIRMED disappearance is the one error that licenses a rewind on
      // the next successful open - see `sawFileMissing`. Everything else
      // (EACCES, a Windows scanner lock, a failed close) leaves the offset and
      // the recorded identity alone.
      if (isFileMissingError(cause)) sawFileMissing = true;
      // Allow rotation gaps. Rewinding on transient errors replays history.
      missingRetries += 1;
      if (missingRetries > options.maxMissingRetries) {
        stopped = true;
        options.onExhausted();
        return;
      }
    }
    // stop() may run during I/O. Recheck before advancing by the chunk size
    // or emitting bytes so a stopped follower cannot write to a closed pipe.
    if (stopped) return;
    if (chunk !== null) {
      // Advanced BEFORE the sink runs, so the bytes are accounted for exactly
      // once whatever the sink does with them.
      offset += chunk.length;
      rememberTail(chunk);
      options.onBytes(chunk);
    }
    schedule();
  };

  schedule();

  return {
    stop: (): void => {
      if (stopped) return;
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

function isFileMissingError(cause: unknown): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    (cause as { readonly code: unknown }).code === "ENOENT"
  );
}

function initialPosition(path: string): {
  readonly size: number;
  readonly identity: number | null;
  readonly continuity: Buffer | null;
  readonly kind: "observed" | "absent" | "unreadable";
} {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const stats = fstatSync(fd);
    // Seed from the same descriptor to detect in-place rewrites before the
    // first poll, even if the file grows.
    const length = Math.min(stats.size, CONTINUITY_BYTES);
    let continuity: Buffer | null = null;
    if (length > 0) {
      const buffer = Buffer.alloc(length);
      const read = readSync(fd, buffer, 0, length, stats.size - length);
      if (read === length) continuity = buffer;
    }
    return {
      size: stats.size,
      identity: stats.ino > 0 ? stats.ino : null,
      continuity,
      kind: "observed",
    };
  } catch (cause) {
    // Absent is a real observation - the file starts empty, so offset 0 IS its
    // end. Unreadable is not: an EACCES or sharing violation says nothing
    // about the size, and treating it as 0 replays an existing log in full.
    return {
      size: 0,
      identity: null,
      continuity: null,
      kind: isFileMissingError(cause) ? "absent" : "unreadable",
    };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Nothing useful to do with a failed close here.
      }
    }
  }
}
