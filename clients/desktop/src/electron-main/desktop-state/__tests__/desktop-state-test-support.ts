import { basename } from "node:path";
import { nodeDesktopStateFs } from "../desktop-state-service";
import type {
  DesktopStateClock,
  DesktopStateFs,
  DesktopStateLogger,
  DesktopStateTimer,
} from "../desktop-state-service";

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

  constructor() {
    this.hold = null;
    this.holdWhen = () => false;
  }
}

export interface TrackedFs extends DesktopStateFs {
  settled(): Promise<void>;
}

export function createTrackedFs(control: FsControl): TrackedFs {
  let depth = 0;
  const waiters: Array<() => void> = [];

  function leave(): void {
    depth -= 1;
    if (depth !== 0) return;
    const ready = waiters.splice(0);
    for (const waiter of ready) waiter();
  }

  async function wrap<T>(run: () => Promise<T>): Promise<T> {
    depth += 1;
    try {
      return await run();
    } finally {
      leave();
    }
  }

  return {
    mkdir: (path) => wrap(() => nodeDesktopStateFs.mkdir(path)),
    readdir: (path) => wrap(() => nodeDesktopStateFs.readdir(path)),
    readFile: (path) => wrap(() => nodeDesktopStateFs.readFile(path)),
    writeFile: (path, data) =>
      wrap(async () => {
        const hold = control.hold;
        if (hold !== null && control.holdWhen(path)) {
          const heldError = await hold.capture(path);
          if (heldError !== null) throw heldError;
        }
        await nodeDesktopStateFs.writeFile(path, data);
      }),
    rename: (from, to) => wrap(() => nodeDesktopStateFs.rename(from, to)),
    syncDirectory: (path) => wrap(() => nodeDesktopStateFs.syncDirectory(path)),
    unlink: (path) => wrap(() => nodeDesktopStateFs.unlink(path)),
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
