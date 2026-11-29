import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  DesktopStateRecordId,
  DesktopStateRoute,
  JsonValue,
} from "../../../ipc-contracts/desktop-state-types";
import {
  accountHash,
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateClock,
  type DesktopStateFs,
  type DesktopStateLogger,
  type DesktopStateTimer,
} from "../desktop-state-service";

const START_MS = 1_735_689_600_000;
const LAYOUT_KEY = "layout";
const SEEN_KEY = "team-host-disclosure-seen";
const CLEARS_KEY = "local-snapshot-clears";
const PINS_KEY = "surface-host-selection";
const HELD_IMPORT = "held-value";

const routes: readonly DesktopStateRoute[] = [
  {
    key: LAYOUT_KEY,
    file: "layout",
    scope: "device",
    members: null,
  },
  {
    key: PINS_KEY,
    file: "surface-host-selection",
    scope: "account",
    members: { kind: "surface-host-selection" },
  },
  {
    key: SEEN_KEY,
    file: "team-host-disclosure-seen",
    scope: "device",
    members: { kind: "seen", cap: 2 },
  },
  {
    key: CLEARS_KEY,
    file: "local-snapshot-clears",
    scope: "device",
    members: { kind: "local-snapshot-clears" },
  },
];

const layoutId: DesktopStateRecordId = {
  key: LAYOUT_KEY,
  accountId: null,
};

interface LogRecord {
  readonly level: "info" | "warn" | "error";
  readonly message: string;
  readonly meta: unknown;
}

interface ScheduledTimer {
  readonly id: number;
  at: number;
  cancelled: boolean;
  readonly callback: () => void;
}

class FakeClock implements DesktopStateClock {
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

class RecordingLogger implements DesktopStateLogger {
  readonly records: LogRecord[] = [];
  private readonly warnWaiters: Array<(record: LogRecord) => void> = [];

  info(message: string, meta: unknown): void {
    this.records.push({ level: "info", message, meta });
  }

  warn(message: string, meta: unknown): void {
    const record: LogRecord = { level: "warn", message, meta };
    this.records.push(record);
    const waiters = this.warnWaiters.splice(0);
    for (const waiter of waiters) waiter(record);
  }

  error(message: string, meta: unknown): void {
    this.records.push({ level: "error", message, meta });
  }

  nextWarn(): Promise<LogRecord> {
    return new Promise((resolve) => {
      this.warnWaiters.push(resolve);
    });
  }
}

interface HeldWrite {
  readonly path: string;
  readonly data: string;
  finish(error: NodeJS.ErrnoException | null): void;
}

class WriteHold {
  private pending: HeldWrite | null = null;
  private readonly waiters: Array<(held: HeldWrite) => void> = [];

  wait(): Promise<HeldWrite> {
    const pending = this.pending;
    if (pending !== null) return Promise.resolve(pending);
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  capture(path: string, data: string): Promise<NodeJS.ErrnoException | null> {
    return new Promise((resolve) => {
      const held: HeldWrite = {
        path,
        data,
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

class FsControl {
  readFileError: (path: string) => NodeJS.ErrnoException | null;
  writeFileError: (path: string) => NodeJS.ErrnoException | null;
  renameError: (from: string, to: string) => NodeJS.ErrnoException | null;
  syncDirectoryError: (path: string) => NodeJS.ErrnoException | null;
  hold: WriteHold | null;
  holdWhen: (path: string) => boolean;

  constructor() {
    this.readFileError = () => null;
    this.writeFileError = () => null;
    this.renameError = () => null;
    this.syncDirectoryError = () => null;
    this.hold = null;
    this.holdWhen = () => false;
  }
}

interface TrackedFs extends DesktopStateFs {
  readonly layoutWrites: number;
  settled(): Promise<void>;
}

interface TrackedState {
  depth: number;
  layoutWrites: number;
  readonly waiters: Array<() => void>;
}

function createTrackedFs(control: FsControl): TrackedFs {
  const state: TrackedState = { depth: 0, layoutWrites: 0, waiters: [] };

  function enter(): void {
    state.depth += 1;
  }

  function leave(): void {
    state.depth -= 1;
    if (state.depth !== 0) return;
    const waiters = state.waiters.splice(0);
    for (const waiter of waiters) waiter();
  }

  async function wrap<T>(run: () => Promise<T>): Promise<T> {
    enter();
    try {
      return await run();
    } finally {
      leave();
    }
  }

  function idle(): Promise<void> {
    if (state.depth === 0) return Promise.resolve();
    return new Promise((resolve) => {
      state.waiters.push(resolve);
    });
  }

  return {
    get layoutWrites(): number {
      return state.layoutWrites;
    },
    mkdir: (path) => wrap(() => nodeDesktopStateFs.mkdir(path)),
    readdir: (path) => wrap(() => nodeDesktopStateFs.readdir(path)),
    readFile: (path) =>
      wrap(async () => {
        const failure = control.readFileError(path);
        if (failure !== null) throw failure;
        return nodeDesktopStateFs.readFile(path);
      }),
    writeFile: (path, data) =>
      wrap(async () => {
        if (isLayoutTemp(path)) state.layoutWrites += 1;
        const hold = control.hold;
        if (hold !== null && control.holdWhen(path)) {
          const heldError = await hold.capture(path, data);
          if (heldError !== null) throw heldError;
        }
        const failure = control.writeFileError(path);
        if (failure !== null) throw failure;
        await nodeDesktopStateFs.writeFile(path, data);
      }),
    rename: (from, to) =>
      wrap(async () => {
        const failure = control.renameError(from, to);
        if (failure !== null) throw failure;
        await nodeDesktopStateFs.rename(from, to);
      }),
    syncDirectory: (path) =>
      wrap(async () => {
        const failure = control.syncDirectoryError(path);
        if (failure !== null) throw failure;
        await nodeDesktopStateFs.syncDirectory(path);
      }),
    unlink: (path) => wrap(() => nodeDesktopStateFs.unlink(path)),
    async settled(): Promise<void> {
      let quiet = 0;
      while (quiet < 2) {
        if (state.depth === 0) {
          quiet += 1;
        } else {
          quiet = 0;
          await idle();
        }
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
    },
  };
}

interface Harness {
  readonly clock: FakeClock;
  readonly logger: RecordingLogger;
  readonly fs: TrackedFs;
  readonly service: DesktopStateService;
}

function start(directory: string, control: FsControl): Harness {
  const clock = new FakeClock(START_MS);
  const logger = new RecordingLogger();
  const fs = createTrackedFs(control);
  const service = new DesktopStateService({
    directory,
    routes,
    fs,
    clock,
    logger,
  });
  return { clock, logger, fs, service };
}

function errno(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(code);
  error.code = code;
  return error;
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  if (!("code" in error)) return null;
  const code = error.code;
  return typeof code === "string" ? code : null;
}

function metaStore(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null) return null;
  if (!("store" in meta)) return null;
  const store = meta.store;
  return typeof store === "string" ? store : null;
}

function warningsFor(
  logger: RecordingLogger,
  store: string,
): readonly LogRecord[] {
  return logger.records.filter(
    (record) => record.level === "warn" && metaStore(record.meta) === store,
  );
}

function saveWarnings(logger: RecordingLogger): readonly LogRecord[] {
  return warningsFor(logger, LAYOUT_KEY).filter((record) =>
    record.message.includes("could not save"),
  );
}

function isStoreTemp(path: string, stem: string): boolean {
  const name = basename(path);
  return name.startsWith(`${stem}.`) && name.endsWith(".tmp");
}

function isLayoutTemp(path: string): boolean {
  return isStoreTemp(path, "layout");
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") {
    return Object.values(value).every(isJsonValue);
  }
  return false;
}

async function writeStore(
  directory: string,
  stem: string,
  formatVersion: number,
  body: JsonValue,
): Promise<string> {
  const text = `${JSON.stringify({ formatVersion, body }, null, 2)}\n`;
  await writeFile(join(directory, `${stem}.json`), text);
  return text;
}

interface Envelope {
  readonly formatVersion: number;
  readonly body: JsonValue;
}

async function readEnvelope(path: string): Promise<Envelope> {
  const raw = await readFile(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`store file is not JSON: ${path}`, { cause: error });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`store file is not an envelope: ${path}`);
  }
  if (!("formatVersion" in parsed) || !("body" in parsed)) {
    throw new Error(`store file is not an envelope: ${path}`);
  }
  const formatVersion = parsed.formatVersion;
  const body = parsed.body;
  if (typeof formatVersion !== "number" || !isJsonValue(body)) {
    throw new Error(`store file is not an envelope: ${path}`);
  }
  return { formatVersion, body };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function retiredKeys(directory: string): Promise<readonly string[]> {
  const envelope = await readEnvelope(join(directory, "import.json"));
  if (!Array.isArray(envelope.body)) {
    throw new Error("import.json body is not a list");
  }
  const keys: string[] = [];
  for (const entry of envelope.body) {
    if (typeof entry !== "string") {
      throw new Error("import.json body is not a list of keys");
    }
    keys.push(entry);
  }
  return keys;
}

async function directoryHasText(
  directory: string,
  needle: string,
): Promise<boolean> {
  const names = await readdir(directory);
  for (const name of names) {
    const text = await readFile(join(directory, name), "utf8");
    if (text.includes(needle)) return true;
  }
  return false;
}

async function advanceSettled(
  clock: FakeClock,
  fs: TrackedFs,
  ms: number,
): Promise<void> {
  clock.advance(ms);
  await fs.settled();
}

async function advanceForWarn(
  clock: FakeClock,
  fs: TrackedFs,
  logger: RecordingLogger,
  ms: number,
): Promise<void> {
  const warned = logger.nextWarn();
  clock.advance(ms);
  await warned;
  await fs.settled();
}

let directory: string | null = null;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-desktop-state-"));
});

afterEach(async () => {
  if (directory === null) return;
  await rm(directory, { recursive: true, force: true });
  directory = null;
});

function requireDirectory(): string {
  if (directory === null) throw new Error("temp directory was not created");
  return directory;
}

describe("DesktopStateService", () => {
  it("serves defaults when the store file is missing", async () => {
    const { logger, service } = start(requireDirectory(), new FsControl());
    await service.load();

    const snapshot = await service.open({
      requestId: "open-missing",
      importReport: { kind: "complete", values: {} },
    });

    expect(snapshot.records[LAYOUT_KEY]).toEqual({
      value: null,
      revision: 0,
    });
    expect(snapshot.retiredKeys).not.toContain(LAYOUT_KEY);
    expect(warningsFor(logger, LAYOUT_KEY)).toEqual([]);
    expect(await fileExists(join(requireDirectory(), "layout.json"))).toBe(
      false,
    );
  });

  it("sets an unreadable store aside and retires its key", async () => {
    const dir = requireDirectory();
    const original = "<<not json>>";
    await writeFile(join(dir, "layout.json"), original);
    const { logger, service } = start(dir, new FsControl());
    await service.load();

    const aside = join(dir, `layout.unreadable-${START_MS}.json`);
    expect(await readFile(aside, "utf8")).toBe(original);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(warningsFor(logger, LAYOUT_KEY)).toHaveLength(1);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);

    const snapshot = await service.open({
      requestId: "open-unreadable",
      importReport: { kind: "failed" },
    });
    expect(snapshot.records[LAYOUT_KEY]).toEqual({
      value: null,
      revision: 0,
    });
    expect(snapshot.retiredKeys).toEqual([LAYOUT_KEY]);
  });

  it("leaves a newer build's file untouched and serves defaults", async () => {
    const dir = requireDirectory();
    const future: JsonValue = { state: { theme: "from-future" }, version: 4 };
    const bytes = await writeStore(dir, "layout", 2, future);
    const { clock, logger, fs, service } = start(dir, new FsControl());
    await service.load();

    const snapshot = await service.open({
      requestId: "open-newer",
      importReport: { kind: "failed" },
    });
    expect(snapshot.records[LAYOUT_KEY]).toEqual({
      value: null,
      revision: 0,
    });
    expect(warningsFor(logger, LAYOUT_KEY)).toHaveLength(1);

    service.setItem({
      requestId: "write-newer",
      id: layoutId,
      value: { state: { theme: "local-edit" }, version: 1 },
    });
    await service.flush();
    await advanceSettled(clock, fs, 100);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(bytes);
  });

  it("keeps a file that could not be read and writes nothing this launch", async () => {
    const dir = requireDirectory();
    const stored: JsonValue = { state: { theme: "kept" }, version: 1 };
    const bytes = await writeStore(dir, "layout", 1, stored);
    const control = new FsControl();
    control.readFileError = (path) =>
      basename(path) === "layout.json" ? errno("EIO") : null;
    const { clock, logger, fs, service } = start(dir, control);
    await service.load();

    const snapshot = await service.open({
      requestId: "open-eio",
      importReport: { kind: "failed" },
    });
    expect(snapshot.records[LAYOUT_KEY]).toEqual({
      value: null,
      revision: 0,
    });
    expect(warningsFor(logger, LAYOUT_KEY)).toHaveLength(1);

    service.setItem({
      requestId: "write-eio",
      id: layoutId,
      value: { state: { theme: "should-not-land" }, version: 1 },
    });
    await service.flush();
    await advanceSettled(clock, fs, 100);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(bytes);
    expect(fs.layoutWrites).toBe(0);
  });

  it("retries a full disk at 1s, 5s, then 30s and warns once per streak", async () => {
    const dir = requireDirectory();
    const previous: JsonValue = { state: { theme: "previous" }, version: 1 };
    const next: JsonValue = { state: { theme: "next" }, version: 1 };
    const later: JsonValue = { state: { theme: "later" }, version: 1 };
    await writeStore(dir, "layout", 1, previous);
    const control = new FsControl();
    let failuresLeft = 3;
    control.writeFileError = (path) => {
      if (!isLayoutTemp(path) || failuresLeft <= 0) return null;
      failuresLeft -= 1;
      return errno("ENOSPC");
    };
    const { clock, logger, fs, service } = start(dir, control);
    await service.load();
    const written = service.setItem({
      requestId: "fill-disk",
      id: layoutId,
      value: next,
    });

    await advanceForWarn(clock, fs, logger, 100);
    expect(fs.layoutWrites).toBe(1);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      previous,
    );
    const during = await service.open({
      requestId: "while-full",
      importReport: { kind: "failed" },
    });
    expect(during.records[LAYOUT_KEY]).toEqual(written.record);

    await advanceSettled(clock, fs, 999);
    expect(fs.layoutWrites).toBe(1);
    await advanceSettled(clock, fs, 1);
    expect(fs.layoutWrites).toBe(2);

    await advanceSettled(clock, fs, 4_999);
    expect(fs.layoutWrites).toBe(2);
    await advanceSettled(clock, fs, 1);
    expect(fs.layoutWrites).toBe(3);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      previous,
    );
    expect(saveWarnings(logger)).toHaveLength(1);

    await advanceSettled(clock, fs, 29_999);
    expect(fs.layoutWrites).toBe(3);
    await advanceSettled(clock, fs, 1);
    expect(fs.layoutWrites).toBe(4);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(next);
    expect(saveWarnings(logger)).toHaveLength(1);

    failuresLeft = 1;
    service.setItem({
      requestId: "fill-again",
      id: layoutId,
      value: later,
    });
    await advanceForWarn(clock, fs, logger, 100);
    expect(saveWarnings(logger)).toHaveLength(2);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(next);
    await advanceSettled(clock, fs, 999);
    expect(fs.layoutWrites).toBe(5);
    await advanceSettled(clock, fs, 1);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(later);
    expect(saveWarnings(logger)).toHaveLength(2);
  });

  it("keeps the old file when rename fails and drops a leftover temp on the next start", async () => {
    const dir = requireDirectory();
    const first: JsonValue = { state: { theme: "first" }, version: 1 };
    const second: JsonValue = { state: { theme: "second" }, version: 1 };
    const control = new FsControl();
    let layoutRenames = 0;
    control.renameError = (from, to) => {
      if (basename(to) !== "layout.json" || !from.endsWith(".tmp")) {
        return null;
      }
      layoutRenames += 1;
      if (layoutRenames === 1) return null;
      return errno("EIO");
    };
    const { clock, logger, fs, service } = start(dir, control);
    await service.load();
    service.setItem({ requestId: "first", id: layoutId, value: first });
    await advanceSettled(clock, fs, 100);
    const preserved = await readFile(join(dir, "layout.json"), "utf8");

    service.setItem({ requestId: "second", id: layoutId, value: second });
    await advanceForWarn(clock, fs, logger, 100);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(preserved);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(first);

    const leftover = join(dir, "layout.crash.tmp");
    await writeFile(leftover, "partial");
    const restarted = new DesktopStateService({
      directory: dir,
      routes,
      fs: nodeDesktopStateFs,
      clock: new FakeClock(START_MS),
      logger: new RecordingLogger(),
    });
    await restarted.load();
    expect(await fileExists(leftover)).toBe(false);
    const names = await readdir(dir);
    expect(names.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(preserved);
  });

  it("keeps two windows' different pin changes", async () => {
    const dir = requireDirectory();
    const accountId = "acct-17";
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    const id: DesktopStateRecordId = { key: PINS_KEY, accountId };
    service.setPins({
      requestId: "window-a",
      id,
      version: 3,
      changes: [{ surfaceKey: "composer", hostId: "host-a" }],
    });
    service.setPins({
      requestId: "window-b",
      id,
      version: 3,
      changes: [{ surfaceKey: "terminal", hostId: "host-b" }],
    });
    await advanceSettled(clock, fs, 100);

    const stem = `surface-host-selection.${accountHash(accountId)}`;
    const envelope = await readEnvelope(join(dir, `${stem}.json`));
    expect(envelope).toEqual({
      formatVersion: 1,
      body: {
        version: 3,
        state: {
          selections: {
            composer: "host-a",
            terminal: "host-b",
          },
        },
      },
    });
    expect(basename(`${stem}.json`).includes(accountId)).toBe(false);
  });

  it("rejects saveConfirmed when the base revision is stale", async () => {
    const dir = requireDirectory();
    const current: JsonValue = { state: { theme: "current" }, version: 1 };
    const rejected: JsonValue = { state: { theme: "rejected" }, version: 1 };
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    const first = service.setItem({
      requestId: "base",
      id: layoutId,
      value: { state: { theme: "base" }, version: 1 },
    });
    const second = service.setItem({
      requestId: "current",
      id: layoutId,
      value: current,
    });
    await advanceSettled(clock, fs, 100);

    const result = await service.saveConfirmed({
      requestId: "stale",
      id: layoutId,
      value: rejected,
      baseRevision: first.record.revision,
    });

    expect(result.saved).toBe(false);
    expect(result.record).toEqual(second.record);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      current,
    );
    expect(await directoryHasText(dir, "rejected")).toBe(false);
  });

  it("reports saveConfirmed unsaved when the folder sync fails", async () => {
    const dir = requireDirectory();
    const value: JsonValue = { state: { theme: "night" }, version: 1 };
    const control = new FsControl();
    let failSync = true;
    control.syncDirectoryError = () => {
      if (!failSync) return null;
      failSync = false;
      return errno("EIO");
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();

    const result = await service.saveConfirmed({
      requestId: "uncertain",
      id: layoutId,
      value,
      baseRevision: 0,
    });

    const envelope = await readEnvelope(join(dir, "layout.json"));
    expect(result.saved).toBe(false);
    expect(result.record.value).toEqual(envelope.body);
    expect(envelope.body).toEqual(value);
    const writes = fs.layoutWrites;
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(fs.layoutWrites).toBe(writes);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(value);
  });

  it("removeItem drops a held import write and retires the key", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = new WriteHold();
    control.hold = hold;
    let heldOnce = false;
    control.holdWhen = (path) => {
      if (heldOnce || !isLayoutTemp(path)) return false;
      heldOnce = true;
      return true;
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const imported: JsonValue = {
      state: { marker: HELD_IMPORT },
      version: 1,
    };
    const opened = service.open({
      requestId: "open-import",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(imported) },
      },
    });
    const held = await hold.wait();
    const removedPromise = service.removeItem({
      requestId: "remove-import",
      id: layoutId,
    });
    held.finish(null);
    const removed = await removedPromise;
    await opened;

    expect(removed.removeLocalStorage).toBe(true);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);
    await advanceSettled(clock, fs, 100);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
  });

  it("a write after removeItem lands even when an older write was queued", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = new WriteHold();
    control.hold = hold;
    let heldOnce = false;
    control.holdWhen = (path) => {
      if (heldOnce || !isStoreTemp(path, SEEN_KEY)) return false;
      heldOnce = true;
      return true;
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const queued: JsonValue = { state: { theme: "queued" }, version: 1 };
    const afterDelete: JsonValue = {
      state: { theme: "after-delete" },
      version: 1,
    };
    service.setItem({
      requestId: "hold-seen",
      id: { key: SEEN_KEY, accountId: null },
      value: { state: { seen: {} }, version: 1 },
    });
    clock.advance(100);
    const held = await hold.wait();

    service.setItem({
      requestId: "queue-layout",
      id: layoutId,
      value: queued,
    });
    clock.advance(100);
    const removedPromise = service.removeItem({
      requestId: "remove-layout",
      id: layoutId,
    });
    service.setItem({
      requestId: "after-remove",
      id: layoutId,
      value: afterDelete,
    });
    held.finish(null);
    await removedPromise;
    await advanceSettled(clock, fs, 100);

    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      afterDelete,
    );
  });

  it("clear drops a held import write and retires the key", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = new WriteHold();
    control.hold = hold;
    let heldOnce = false;
    control.holdWhen = (path) => {
      if (heldOnce || !isLayoutTemp(path)) return false;
      heldOnce = true;
      return true;
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const imported: JsonValue = {
      state: { marker: HELD_IMPORT },
      version: 1,
    };
    const opened = service.open({
      requestId: "open-before-clear",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(imported) },
      },
    });
    const held = await hold.wait();
    const clearedPromise = service.clear({ requestId: "clear-import" });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    held.finish(null);
    await clearedPromise;
    await opened;

    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY, CLEARS_KEY, SEEN_KEY]);
    await advanceSettled(clock, fs, 100);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
  });

  it("flush writes a batched change before its delay", async () => {
    const dir = requireDirectory();
    const value: JsonValue = { state: { theme: "quit" }, version: 1 };
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    service.setItem({ requestId: "batched", id: layoutId, value });
    expect(clock.now()).toBe(START_MS);

    await service.flush();

    expect(clock.now()).toBe(START_MS);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(value);
    const writes = fs.layoutWrites;
    await advanceSettled(clock, fs, 100);
    expect(fs.layoutWrites).toBe(writes);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(value);
  });
});
