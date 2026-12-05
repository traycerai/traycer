import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { LegacyFamily } from "@traycer-clients/shared/legacy-import";
import type {
  CredentialAccountRetirement,
  CredentialRetirementHistory,
} from "@traycer/protocol/config/credentials-wal";
import { nodeDesktopStateFs } from "../desktop-state-service";
import type {
  DesktopStateClock,
  DesktopStateFs,
  DesktopStateLogger,
  DesktopStateTimer,
} from "../desktop-state-service";

/**
 * What main leaves when it stops after a family's mark and before its
 * stage's proven removal: the stage, at the mark's generation.
 */
export async function writeLegacyStage(
  directory: string,
  family: LegacyFamily,
  generation: number,
  batch: unknown,
): Promise<void> {
  await writeFile(
    join(directory, `legacy-${family}.staged.json`),
    JSON.stringify({
      formatVersion: 1,
      generation,
      body: { batch: JSON.stringify(batch) },
    }),
  );
}

interface ScheduledTimer {
  readonly id: number;
  at: number;
  cancelled: boolean;
  readonly callback: () => void;
}

/** A clock that moves only when a test calls `advance`. */
export class FakeClock implements DesktopStateClock {
  private timeMs: number;
  private nextId = 1;
  private readonly timers: ScheduledTimer[] = [];

  constructor(startMs: number) {
    this.timeMs = startMs;
  }

  now(): number {
    return this.timeMs;
  }

  schedule(delayMs: number, callback: () => void): DesktopStateTimer {
    const id = this.nextId;
    this.nextId += 1;
    const timer: ScheduledTimer = {
      id,
      at: this.timeMs + delayMs,
      cancelled: false,
      callback,
    };
    this.timers.push(timer);
    return {
      cancel: () => {
        timer.cancelled = true;
      },
    };
  }

  advance(ms: number): void {
    const target = this.timeMs + ms;
    for (;;) {
      let next: ScheduledTimer | null = null;
      for (const timer of this.timers) {
        if (timer.cancelled || timer.at > target) continue;
        if (
          next === null ||
          timer.at < next.at ||
          (timer.at === next.at && timer.id < next.id)
        ) {
          next = timer;
        }
      }
      if (next === null) break;
      this.timeMs = next.at;
      next.cancelled = true;
      next.callback();
    }
    this.timeMs = target;
  }
}

export class RecordingLogger implements DesktopStateLogger {
  info(message: string, meta: unknown): void {
    void message;
    void meta;
  }

  warn(message: string, meta: unknown): void {
    void message;
    void meta;
  }

  error(message: string, meta: unknown): void {
    void message;
    void meta;
  }
}

export interface HeldWrite {
  readonly path: string;
  finish(error: NodeJS.ErrnoException | null): void;
}

export class WriteHold {
  private pending: HeldWrite | null = null;
  private readonly waiters: Array<(held: HeldWrite) => void> = [];

  wait(): Promise<HeldWrite> {
    const pending = this.pending;
    if (pending !== null) return Promise.resolve(pending);
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  capture(path: string): Promise<NodeJS.ErrnoException | null> {
    return new Promise((resolve) => {
      const held: HeldWrite = {
        path,
        finish: (error) => {
          this.pending = null;
          resolve(error);
        },
      };
      this.pending = held;
      const waiters = this.waiters.splice(0);
      for (const waiter of waiters) waiter(held);
    });
  }
}

/** Which temp writes a test holds, and the hold that releases them. */
export class FsControl {
  hold: WriteHold | null;
  holdWhen: (path: string) => boolean;
  readFileError: (path: string) => NodeJS.ErrnoException | null;

  constructor() {
    this.hold = null;
    this.holdWhen = () => false;
    this.readFileError = () => null;
  }
}

export interface TrackedFs extends DesktopStateFs {
  settled(): Promise<void>;
}

/**
 * The depth counter and `settled()` wait shared by the desktop-state suites.
 * A suite keeps its own fault hooks; this only decides when the filesystem
 * is quiet.
 */
export interface FsActivity {
  wrap<T>(run: () => Promise<T>): Promise<T>;
  settled(): Promise<void>;
}

export function createFsActivity(): FsActivity {
  let depth = 0;
  const waiters: Array<() => void> = [];

  function leave(): void {
    depth -= 1;
    if (depth !== 0) return;
    const ready = waiters.splice(0);
    for (const waiter of ready) waiter();
  }

  return {
    async wrap<T>(run: () => Promise<T>): Promise<T> {
      depth += 1;
      try {
        return await run();
      } finally {
        leave();
      }
    },
    async settled(): Promise<void> {
      let quiet = 0;
      while (quiet < 2) {
        if (depth === 0) {
          quiet += 1;
        } else {
          quiet = 0;
          await new Promise<void>((resolve) => {
            waiters.push(resolve);
          });
        }
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
    },
  };
}

export function createTrackedFs(control: FsControl): TrackedFs {
  const activity = createFsActivity();

  return {
    mkdir: (path) => activity.wrap(() => nodeDesktopStateFs.mkdir(path)),
    readdir: (path) => activity.wrap(() => nodeDesktopStateFs.readdir(path)),
    readFile: (path) =>
      activity.wrap(async () => {
        const error = control.readFileError(path);
        if (error !== null) throw error;
        return nodeDesktopStateFs.readFile(path);
      }),
    writeFile: (path, data) =>
      activity.wrap(async () => {
        const hold = control.hold;
        if (hold !== null && control.holdWhen(path)) {
          const heldError = await hold.capture(path);
          if (heldError !== null) throw heldError;
        }
        await nodeDesktopStateFs.writeFile(path, data);
      }),
    rename: (from, to) =>
      activity.wrap(() => nodeDesktopStateFs.rename(from, to)),
    syncDirectory: (path) =>
      activity.wrap(() => nodeDesktopStateFs.syncDirectory(path)),
    unlink: (path) => activity.wrap(() => nodeDesktopStateFs.unlink(path)),
    settled: () => activity.settled(),
  };
}

/** A store temp: `<file>.<account hash>.json.tmp`, not the ledger's temp. */
export function isStoreTemp(path: string, file: string): boolean {
  const name = basename(path);
  return name.startsWith(`${file}.`) && name.endsWith(".tmp");
}

/** Hold the first write `matches` selects. Later writes of that shape proceed. */
export function holdFirstWrite(
  control: FsControl,
  matches: (path: string) => boolean,
): WriteHold {
  const hold = new WriteHold();
  control.hold = hold;
  let heldOnce = false;
  control.holdWhen = (path) => {
    if (heldOnce || !matches(path)) return false;
    heldOnce = true;
    return true;
  };
  return hold;
}

/** A WAL history whose cap has dropped nothing. */
export function keptReceipts(
  receipts: readonly CredentialAccountRetirement[],
): CredentialRetirementHistory {
  return { receipts, evictedThrough: 0 };
}
