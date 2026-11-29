import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  DesktopStateChange,
  DesktopStateRecordId,
  DesktopStateRecordValue,
  DesktopStateRoute,
  JsonValue,
} from "../../../ipc-contracts/desktop-state-types";
import {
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

const seenId: DesktopStateRecordId = {
  key: SEEN_KEY,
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
  readdirError: (path: string) => NodeJS.ErrnoException | null;
  unlinkError: (path: string) => NodeJS.ErrnoException | null;
  hold: WriteHold | null;
  holdWhen: (path: string) => boolean;
  unlinkHold: WriteHold | null;
  unlinkHoldWhen: (path: string) => boolean;

  constructor() {
    this.readFileError = () => null;
    this.writeFileError = () => null;
    this.renameError = () => null;
    this.syncDirectoryError = () => null;
    this.readdirError = () => null;
    this.unlinkError = () => null;
    this.hold = null;
    this.holdWhen = () => false;
    this.unlinkHold = null;
    this.unlinkHoldWhen = () => false;
  }
}

interface TrackedFs extends DesktopStateFs {
  readonly layoutWrites: number;
  readonly layoutRenames: number;
  settled(): Promise<void>;
}

interface TrackedState {
  depth: number;
  layoutWrites: number;
  layoutRenames: number;
  readonly waiters: Array<() => void>;
}

function createTrackedFs(control: FsControl): TrackedFs {
  const state: TrackedState = {
    depth: 0,
    layoutWrites: 0,
    layoutRenames: 0,
    waiters: [],
  };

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
    get layoutRenames(): number {
      return state.layoutRenames;
    },
    mkdir: (path) => wrap(() => nodeDesktopStateFs.mkdir(path)),
    readdir: (path) =>
      wrap(async () => {
        const failure = control.readdirError(path);
        if (failure !== null) throw failure;
        return nodeDesktopStateFs.readdir(path);
      }),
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
        if (basename(to) === "layout.json") state.layoutRenames += 1;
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
    unlink: (path) =>
      wrap(async () => {
        const hold = control.unlinkHold;
        if (hold !== null && control.unlinkHoldWhen(path)) {
          const heldError = await hold.capture(path, "");
          if (heldError !== null) throw heldError;
        }
        const failure = control.unlinkError(path);
        if (failure !== null) throw failure;
        await nodeDesktopStateFs.unlink(path);
      }),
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

function accountHash(accountId: string): string {
  return createHash("sha256")
    .update(accountId, "utf8")
    .digest("hex")
    .slice(0, 16);
}

function themeRecord(theme: string): DesktopStateRecordValue {
  const state: DesktopStateRecordValue = { theme };
  return { version: 1, state };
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

function warningMessages(
  logger: RecordingLogger,
  store: string,
): readonly string[] {
  return warningsFor(logger, store).map((record) => record.message);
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

function listen(service: DesktopStateService): DesktopStateChange[] {
  const changes: DesktopStateChange[] = [];
  service.onChange((change) => {
    changes.push(change);
  });
  return changes;
}

function carriesValue(
  change: DesktopStateChange,
  value: DesktopStateRecordValue,
): boolean {
  if (change.kind !== "record" || change.record.value === null) return false;
  return JSON.stringify(change.record.value) === JSON.stringify(value);
}

function nullRecordBroadcasts(
  changes: readonly DesktopStateChange[],
): readonly DesktopStateChange[] {
  return changes.filter(
    (change) => change.kind === "record" && change.record.value === null,
  );
}

async function scanEmpty(service: DesktopStateService): Promise<void> {
  await service.open({
    requestId: "scan-empty",
    importReport: { kind: "complete", values: {} },
  });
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

function holdFirstWrite(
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

    await service.setItem({
      requestId: "write-newer",
      id: layoutId,
      value: themeRecord("local-edit"),
    });
    await service.flush();
    await advanceSettled(clock, fs, 100);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(bytes);
  });

  it("keeps a file that could not be read and writes nothing this launch", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("kept");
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

    await service.setItem({
      requestId: "write-eio",
      id: layoutId,
      value: themeRecord("should-not-land"),
    });
    await service.flush();
    await advanceSettled(clock, fs, 100);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(bytes);
    expect(fs.layoutWrites).toBe(0);
  });

  it("retries a full disk at 1s, 5s, then 30s and warns once per streak", async () => {
    const dir = requireDirectory();
    const previous = themeRecord("previous");
    const next = themeRecord("next");
    const later = themeRecord("later");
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
    const written = await service.setItem({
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
    await service.setItem({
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
    const first = themeRecord("first");
    const second = themeRecord("second");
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
    await scanEmpty(service);
    await service.setItem({ requestId: "first", id: layoutId, value: first });
    await advanceSettled(clock, fs, 100);
    const preserved = await readFile(join(dir, "layout.json"), "utf8");

    await service.setItem({
      requestId: "second",
      id: layoutId,
      value: second,
    });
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
    await service.setPins({
      requestId: "window-a",
      id,
      version: 3,
      changes: [{ surfaceKey: "composer", hostId: "host-a" }],
    });
    await service.setPins({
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
    const current = themeRecord("current");
    const rejected = themeRecord("rejected");
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    await scanEmpty(service);
    const first = await service.setItem({
      requestId: "base",
      id: layoutId,
      value: themeRecord("base"),
    });
    const second = await service.setItem({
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

  it("does not retry a saveConfirmed when the folder sync fails, and a failed read-back leaves the served record", async () => {
    const dir = requireDirectory();
    const value = themeRecord("night");
    const control = new FsControl();
    let failSync = true;
    control.syncDirectoryError = () => {
      if (!failSync) return null;
      failSync = false;
      return errno("EIO");
    };
    const matching = start(dir, control);
    await matching.service.load();
    await scanEmpty(matching.service);

    const result = await matching.service.saveConfirmed({
      requestId: "uncertain",
      id: layoutId,
      value,
      baseRevision: 0,
    });

    const envelope = await readEnvelope(join(dir, "layout.json"));
    expect(result.saved).toBe(false);
    expect(result.record.value).toEqual(envelope.body);
    expect(envelope.body).toEqual(value);
    const served = await matching.service.open({
      requestId: "served-uncertain",
      importReport: { kind: "failed" },
    });
    expect(served.records[LAYOUT_KEY]).toEqual(result.record);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);
    const matchingMessages = warningMessages(matching.logger, LAYOUT_KEY);
    expect(
      matchingMessages.some((message) => message.includes("will retry")),
    ).toBe(false);
    expect(
      matchingMessages.some((message) => message.includes("it was refused")),
    ).toBe(true);
    const writes = matching.fs.layoutWrites;
    await advanceSettled(matching.clock, matching.fs, 1_000);
    await advanceSettled(matching.clock, matching.fs, 5_000);
    await advanceSettled(matching.clock, matching.fs, 30_000);
    expect(matching.fs.layoutWrites).toBe(writes);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(value);

    const previous = themeRecord("served-before");
    const confirmed = themeRecord("read-back-failed");
    await writeStore(dir, "layout", 1, previous);
    await writeStore(dir, "import", 1, [LAYOUT_KEY]);
    const readControl = new FsControl();
    let failReadBackSync = false;
    let failReadBack = false;
    readControl.syncDirectoryError = () => {
      if (!failReadBackSync) return null;
      failReadBackSync = false;
      failReadBack = true;
      return errno("EIO");
    };
    readControl.readFileError = (path) =>
      failReadBack && basename(path) === "layout.json" ? errno("EIO") : null;
    const unreadable = start(dir, readControl);
    await unreadable.service.load();
    const before = await unreadable.service.open({
      requestId: "before-read-back",
      importReport: { kind: "failed" },
    });
    expect(before.records[LAYOUT_KEY].value).toEqual(previous);
    failReadBackSync = true;

    const readBack = await unreadable.service.saveConfirmed({
      requestId: "uncertain-read-back",
      id: layoutId,
      value: confirmed,
      baseRevision: before.records[LAYOUT_KEY].revision,
    });

    expect(readBack.saved).toBe(false);
    expect(readBack.record).toEqual(before.records[LAYOUT_KEY]);
    const after = await unreadable.service.open({
      requestId: "after-read-back",
      importReport: { kind: "failed" },
    });
    expect(after.records[LAYOUT_KEY]).toEqual(before.records[LAYOUT_KEY]);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      confirmed,
    );
    const readBackMessages = warningMessages(unreadable.logger, LAYOUT_KEY);
    expect(
      readBackMessages.some((message) => message.includes("unknown")),
    ).toBe(true);
    expect(
      readBackMessages.some((message) => message.includes("will retry")),
    ).toBe(false);
    const readBackWrites = unreadable.fs.layoutWrites;
    await advanceSettled(unreadable.clock, unreadable.fs, 1_000);
    await advanceSettled(unreadable.clock, unreadable.fs, 5_000);
    await advanceSettled(unreadable.clock, unreadable.fs, 30_000);
    expect(unreadable.fs.layoutWrites).toBe(readBackWrites);
    const later = await unreadable.service.open({
      requestId: "served-after-read-back-wait",
      importReport: { kind: "failed" },
    });
    expect(later.records[LAYOUT_KEY]).toEqual(before.records[LAYOUT_KEY]);
  });

  it("removeItem drops a held import write before rename and retires the key", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, isLayoutTemp);
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const imported = themeRecord(HELD_IMPORT);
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
    expect(fs.layoutRenames).toBe(0);
    await advanceSettled(clock, fs, 100);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(fs.layoutRenames).toBe(0);
  });

  it("a write after removeItem lands even when an older write was queued", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, SEEN_KEY));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const queued = themeRecord("queued");
    const afterDelete = themeRecord("after-delete");
    await service.setItem({
      requestId: "hold-seen",
      id: seenId,
      value: themeRecord("seen-hold"),
    });
    clock.advance(100);
    const held = await hold.wait();

    await service.setItem({
      requestId: "queue-layout",
      id: layoutId,
      value: queued,
    });
    clock.advance(100);
    const removedPromise = service.removeItem({
      requestId: "remove-layout",
      id: layoutId,
    });
    const afterPromise = service.setItem({
      requestId: "after-remove",
      id: layoutId,
      value: afterDelete,
    });
    held.finish(null);
    await removedPromise;
    await afterPromise;
    await advanceSettled(clock, fs, 100);

    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      afterDelete,
    );
  });

  it("clear drops a held import write before rename and retires the key", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, isLayoutTemp);
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const imported = themeRecord(HELD_IMPORT);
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
    expect(fs.layoutRenames).toBe(0);
    expect(await retiredKeys(dir)).toEqual([
      LAYOUT_KEY,
      CLEARS_KEY,
      `${PINS_KEY}@*`,
      SEEN_KEY,
    ]);
    await advanceSettled(clock, fs, 100);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(fs.layoutRenames).toBe(0);
  });

  it("flush writes a batched change before its delay", async () => {
    const dir = requireDirectory();
    const value = themeRecord("quit");
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    await scanEmpty(service);
    await service.setItem({ requestId: "batched", id: layoutId, value });
    expect(clock.now()).toBe(START_MS);

    await service.flush();

    expect(clock.now()).toBe(START_MS);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(value);
    const writes = fs.layoutWrites;
    await advanceSettled(clock, fs, 100);
    expect(fs.layoutWrites).toBe(writes);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(value);
  });

  it("does not broadcast a confirmed save before its bytes are on disk, and a later setItem stays newer", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, isLayoutTemp);
    const confirmed = themeRecord("confirmed-a");
    const later = themeRecord("later-b");
    const { clock, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const changes = listen(service);

    const saving = service.saveConfirmed({
      requestId: "confirm-a",
      id: layoutId,
      value: confirmed,
      baseRevision: 0,
    });
    const held = await hold.wait();
    const written = await service.setItem({
      requestId: "later-b",
      id: layoutId,
      value: later,
    });
    expect(changes.some((change) => carriesValue(change, confirmed))).toBe(
      false,
    );

    held.finish(null);
    const result = await saving;
    expect(result.saved).toBe(true);
    expect(result.record.value).toEqual(confirmed);
    expect(result.record.revision).toBeLessThan(written.record.revision);
    expect(changes.some((change) => carriesValue(change, confirmed))).toBe(
      false,
    );

    await advanceSettled(clock, fs, 100);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(later);
  });

  it("does not retry or broadcast a saveConfirmed whose write fails before rename", async () => {
    const dir = requireDirectory();
    const confirmed = themeRecord("confirmed-a");
    const control = new FsControl();
    control.writeFileError = (path) =>
      isLayoutTemp(path) ? errno("ENOSPC") : null;
    const { clock, logger, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const before = await service.open({
      requestId: "before-confirm",
      importReport: { kind: "failed" },
    });
    const changes = listen(service);

    const result = await service.saveConfirmed({
      requestId: "confirm-full",
      id: layoutId,
      value: confirmed,
      baseRevision: before.records[LAYOUT_KEY].revision,
    });

    expect(result.saved).toBe(false);
    expect(result.record).toEqual(before.records[LAYOUT_KEY]);
    expect(changes.some((change) => carriesValue(change, confirmed))).toBe(
      false,
    );
    const after = await service.open({
      requestId: "after-confirm",
      importReport: { kind: "failed" },
    });
    expect(after.records[LAYOUT_KEY]).toEqual(before.records[LAYOUT_KEY]);
    const writes = fs.layoutWrites;
    await advanceSettled(clock, fs, 100);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(fs.layoutWrites).toBe(writes);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, "confirmed-a")).toBe(false);
    const messages = warningMessages(logger, LAYOUT_KEY);
    expect(messages.some((message) => message.includes("will retry"))).toBe(
      false,
    );
    expect(messages.some((message) => message.includes("it was refused"))).toBe(
      true,
    );
  });

  it("lands an owed ordinary write on retry when a later saveConfirmed fails", async () => {
    const dir = requireDirectory();
    const ordinary = themeRecord("ordinary-owed");
    const confirmed = themeRecord("confirmed-never");
    const control = new FsControl();
    let layoutFailures = 0;
    control.writeFileError = (path) => {
      if (!isLayoutTemp(path)) return null;
      layoutFailures += 1;
      if (layoutFailures <= 2) return errno("ENOSPC");
      return null;
    };
    const { clock, logger, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const written = await service.setItem({
      requestId: "owe",
      id: layoutId,
      value: ordinary,
    });
    await advanceForWarn(clock, fs, logger, 100);
    expect(fs.layoutWrites).toBe(1);

    const result = await service.saveConfirmed({
      requestId: "confirm-fail",
      id: layoutId,
      value: confirmed,
      baseRevision: written.record.revision,
    });

    expect(result.saved).toBe(false);
    expect(result.record.value).toEqual(ordinary);
    expect(fs.layoutWrites).toBe(2);
    await advanceSettled(clock, fs, 1_000);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      ordinary,
    );
    expect(await directoryHasText(dir, "confirmed-never")).toBe(false);
  });

  it("retries an ordinary write after an uncertain folder sync, and a failed read-back leaves the served record in place", async () => {
    const dir = requireDirectory();
    const first = themeRecord("ordinary-a");
    const second = themeRecord("ordinary-b");
    const control = new FsControl();
    let failSync = true;
    control.syncDirectoryError = () => (failSync ? errno("EIO") : null);
    const { clock, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    await service.setItem({
      requestId: "ordinary-sync",
      id: layoutId,
      value: first,
    });
    await advanceSettled(clock, fs, 100);

    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(first);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);
    const uncertainWrites = fs.layoutWrites;
    failSync = false;
    await advanceSettled(clock, fs, 1_000);
    expect(fs.layoutWrites).toBe(uncertainWrites + 1);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(first);

    failSync = true;
    let failRead = true;
    control.readFileError = (path) =>
      failRead && basename(path) === "layout.json" ? errno("EIO") : null;
    const written = await service.setItem({
      requestId: "ordinary-readback",
      id: layoutId,
      value: second,
    });
    await advanceSettled(clock, fs, 100);
    const served = await service.open({
      requestId: "served-after-readback",
      importReport: { kind: "failed" },
    });
    expect(served.records[LAYOUT_KEY]).toEqual(written.record);
    expect(served.records[LAYOUT_KEY].value).not.toBeNull();
    const retryWrites = fs.layoutWrites;
    failSync = false;
    failRead = false;
    await advanceSettled(clock, fs, 1_000);
    expect(fs.layoutWrites).toBe(retryWrites + 1);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(second);
  });

  it("removeItem rejects until the retirement and the file are both on disk, and keeps a newer build's file", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("still-served");
    const original = await writeStore(dir, "layout", 1, stored);
    const failingLedger = new FsControl();
    failingLedger.writeFileError = (path) =>
      isStoreTemp(path, "import") ? errno("ENOSPC") : null;
    const blockedImport = start(dir, failingLedger);
    await blockedImport.service.load();
    const importChanges = listen(blockedImport.service);
    await expect(
      blockedImport.service.removeItem({
        requestId: "remove-ledger-fails",
        id: layoutId,
      }),
    ).rejects.toThrow(/retired keys/);
    expect(nullRecordBroadcasts(importChanges)).toEqual([]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(original);
    const stillServed = await blockedImport.service.open({
      requestId: "still-served",
      importReport: { kind: "failed" },
    });
    expect(stillServed.records[LAYOUT_KEY].value).toEqual(stored);

    const unlinkControl = new FsControl();
    unlinkControl.unlinkError = (path) =>
      basename(path) === "layout.json" ? errno("EIO") : null;
    const unlinkService = start(dir, unlinkControl).service;
    await unlinkService.load();
    const unlinkChanges = listen(unlinkService);
    await expect(
      unlinkService.removeItem({
        requestId: "remove-unlink-fails",
        id: layoutId,
      }),
    ).rejects.toMatchObject({ code: "EIO" });
    expect(unlinkChanges).toEqual([]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(original);

    const future: JsonValue = { state: { theme: "from-future" }, version: 4 };
    const bytes = await writeStore(dir, "layout", 2, future);
    const newer = start(dir, new FsControl());
    await newer.service.load();
    const removed = await newer.service.removeItem({
      requestId: "remove-newer",
      id: layoutId,
    });
    expect(removed.removeLocalStorage).toBe(true);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(bytes);
    await newer.service.setItem({
      requestId: "rewrite-newer",
      id: layoutId,
      value: themeRecord("should-not-replace"),
    });
    await newer.service.flush();
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(bytes);
  });

  it("a write sent during clear lands after the cleared broadcast", async () => {
    const dir = requireDirectory();
    await writeStore(dir, "layout", 1, themeRecord("before-clear"));
    const control = new FsControl();
    const hold = new WriteHold();
    control.unlinkHold = hold;
    let heldOnce = false;
    control.unlinkHoldWhen = (path) => {
      if (heldOnce || basename(path) !== "layout.json") return false;
      heldOnce = true;
      return true;
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const changes = listen(service);
    const next = themeRecord("after-clear");
    const clearing = service.clear({ requestId: "clear-during" });
    const held = await hold.wait();
    const removed = service.removeItem({
      requestId: "remove-during-clear",
      id: seenId,
    });
    const written = service.setItem({
      requestId: "during-clear",
      id: layoutId,
      value: next,
    });
    held.finish(null);
    const clearResult = await clearing;
    await expect(removed).resolves.toMatchObject({
      removeLocalStorage: true,
    });
    const writeResult = await written;
    expect(writeResult.record.revision).toBeGreaterThan(clearResult.revision);

    const clearedAt = changes.findIndex((change) => change.kind === "cleared");
    const writtenAt = changes.findIndex(
      (change) =>
        change.kind === "record" && change.requestId === "during-clear",
    );
    expect(clearedAt).toBeGreaterThanOrEqual(0);
    expect(writtenAt).toBeGreaterThan(clearedAt);
    await advanceSettled(clock, fs, 100);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(next);
    expect(await retiredKeys(dir)).toContain(`${PINS_KEY}@*`);
  });

  it("retires a loaded file that is missing from the ledger", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("backfill");
    await writeStore(dir, "layout", 1, stored);
    const { service } = start(dir, new FsControl());
    await service.load();

    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(stored);
    const snapshot = await service.open({
      requestId: "open-backfill",
      importReport: { kind: "failed" },
    });
    expect(snapshot.retiredKeys).toEqual([LAYOUT_KEY]);
    expect(snapshot.records[LAYOUT_KEY].value).toEqual(stored);
  });

  it("broadcasts retired when an import lands after open stops waiting", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    let importFailures = 0;
    control.writeFileError = (path) => {
      if (!isStoreTemp(path, "import")) return null;
      importFailures += 1;
      if (importFailures <= 2) return errno("ENOSPC");
      return null;
    };
    const { clock, logger, fs, service } = start(dir, control);
    const changes = listen(service);
    const value = themeRecord("imported-late");
    const warned = logger.nextWarn();
    const opened = service.open({
      requestId: "open-late",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(value) },
      },
    });
    await warned;
    await fs.settled();
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    await advanceSettled(clock, fs, 1_000);
    expect(importFailures).toBe(2);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);
    await advanceSettled(clock, fs, 1_000);
    const snapshot = await opened;
    expect(snapshot.retiredKeys).not.toContain(LAYOUT_KEY);
    expect(changes.filter((change) => change.kind === "retired")).toEqual([]);

    await advanceSettled(clock, fs, 4_000);
    expect(changes.filter((change) => change.kind === "retired")).toEqual([
      { kind: "retired", keys: [LAYOUT_KEY] },
    ]);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);
  });

  it("sets aside a null body and a scalar body", async () => {
    const dir = requireDirectory();
    const nullBody = await writeStore(dir, "layout", 1, null);
    const scalarBody = await writeStore(dir, SEEN_KEY, 1, "scalar");
    const { logger, service } = start(dir, new FsControl());
    await service.load();

    const layoutAside = join(dir, `layout.unreadable-${START_MS}.json`);
    const seenAside = join(dir, `${SEEN_KEY}.unreadable-${START_MS}.json`);
    expect(await readFile(layoutAside, "utf8")).toBe(nullBody);
    expect(await readFile(seenAside, "utf8")).toBe(scalarBody);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, `${SEEN_KEY}.json`))).toBe(false);
    expect(warningsFor(logger, LAYOUT_KEY)).toHaveLength(1);
    expect(warningsFor(logger, SEEN_KEY)).toHaveLength(1);
    const snapshot = await service.open({
      requestId: "open-non-records",
      importReport: { kind: "failed" },
    });
    expect(snapshot.records[LAYOUT_KEY]).toEqual({
      value: null,
      revision: 0,
    });
    expect(snapshot.records[SEEN_KEY]).toEqual({ value: null, revision: 0 });
  });

  it("rejects setItem for a key still served from Local Storage", async () => {
    const { service } = start(requireDirectory(), new FsControl());
    await service.load();
    const snapshot = await service.open({
      requestId: "failed-scan",
      importReport: { kind: "failed" },
    });
    expect(snapshot.localStorageKeys).toContain(LAYOUT_KEY);
    expect(snapshot.records[LAYOUT_KEY]).toBeUndefined();

    await expect(
      service.setItem({
        requestId: "rejected-write",
        id: layoutId,
        value: themeRecord("from-main"),
      }),
    ).rejects.toThrow(/Local Storage/);
    await expect(
      service.removeItem({
        requestId: "remove-still-allowed",
        id: layoutId,
      }),
    ).resolves.toMatchObject({ removeLocalStorage: true });
  });

  it("does not write an account bucket when the folder could not be listed", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    control.readdirError = () => errno("EIO");
    const { clock, fs, service } = start(dir, control);
    await service.load();
    await service.setPins({
      requestId: "pins-unlisted",
      id: { key: PINS_KEY, accountId: "acct-unlisted" },
      version: 3,
      changes: [{ surfaceKey: "composer", hostId: "host-a" }],
    });
    await service.flush();
    await advanceSettled(clock, fs, 100);

    const names = await readdir(dir);
    expect(names.some((name) => name.startsWith(`${PINS_KEY}.`))).toBe(false);
  });

  it("drops an older incoming seen mark and evicts the oldest for a newer one", async () => {
    const { service } = start(requireDirectory(), new FsControl());
    await service.load();
    await scanEmpty(service);
    await service.markSeen({
      requestId: "seen-old",
      id: seenId,
      version: 1,
      markKey: "old",
      seenAt: 10,
    });
    const kept = await service.markSeen({
      requestId: "seen-mid",
      id: seenId,
      version: 1,
      markKey: "mid",
      seenAt: 20,
    });
    const dropped = await service.markSeen({
      requestId: "seen-older",
      id: seenId,
      version: 1,
      markKey: "older",
      seenAt: 5,
    });
    expect(dropped.record).toEqual(kept.record);
    expect(dropped.record.value).toEqual({
      version: 1,
      state: { seen: { old: 10, mid: 20 } },
    });

    const evicted = await service.markSeen({
      requestId: "seen-new",
      id: seenId,
      version: 1,
      markKey: "new",
      seenAt: 30,
    });
    expect(evicted.record.value).toEqual({
      version: 1,
      state: { seen: { mid: 20, new: 30 } },
    });
  });

  it("flush writes a setItem queued behind clear with no clock advance", async () => {
    const dir = requireDirectory();
    await writeStore(dir, "layout", 1, themeRecord("before-flush"));
    const control = new FsControl();
    const hold = new WriteHold();
    control.unlinkHold = hold;
    let heldOnce = false;
    control.unlinkHoldWhen = (path) => {
      if (heldOnce || basename(path) !== "layout.json") return false;
      heldOnce = true;
      return true;
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const next = themeRecord("flushed-behind-clear");
    const clearing = service.clear({ requestId: "clear-before-flush" });
    const held = await hold.wait();
    const written = service.setItem({
      requestId: "second-window",
      id: layoutId,
      value: next,
    });
    const flushing = service.flush();
    held.finish(null);
    await flushing;

    expect(clock.now()).toBe(START_MS);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(next);
    const writes = fs.layoutWrites;
    await written;
    await clearing;
    await advanceSettled(clock, fs, 100);
    expect(fs.layoutWrites).toBe(writes);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(next);
  });

  it("keeps a snapshot revision below a confirmed save that has not landed", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, isLayoutTemp);
    const { service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const changes = listen(service);
    const confirmed = themeRecord("confirmed-theme");
    const ordinary = themeRecord("ordinary-seen");
    const saving = service.saveConfirmed({
      requestId: "confirm-held",
      id: layoutId,
      value: confirmed,
      baseRevision: 0,
    });
    const held = await hold.wait();
    await service.setItem({
      requestId: "other-store",
      id: seenId,
      value: ordinary,
    });
    const snapshot = await service.open({
      requestId: "open-during-confirm",
      importReport: { kind: "failed" },
    });
    expect(snapshot.records[LAYOUT_KEY].value).toBeNull();
    expect(snapshot.records[SEEN_KEY].value).toEqual(ordinary);

    held.finish(null);
    const result = await saving;
    expect(result.saved).toBe(true);
    expect(result.record.value).toEqual(confirmed);
    expect(snapshot.revision).toBeLessThan(result.record.revision);
    let broadcastRevision = -1;
    for (const change of changes) {
      if (change.kind === "record" && change.requestId === "confirm-held") {
        broadcastRevision = change.record.revision;
      }
    }
    expect(broadcastRevision).toBe(result.record.revision);
    expect(broadcastRevision).toBeGreaterThan(snapshot.revision);
  });

  it("removeItem and clear reject when the import ledger is blocked, and removeItem rejects when the folder sync fails after unlink", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("kept-blocked");
    const original = await writeStore(dir, "layout", 1, stored);
    await writeStore(dir, "import", 2, []);
    const newer = start(dir, new FsControl());
    await newer.service.load();
    const newerChanges = listen(newer.service);
    await expect(
      newer.service.removeItem({
        requestId: "remove-newer-ledger",
        id: layoutId,
      }),
    ).rejects.toThrow(/cannot save retired keys/);
    await expect(
      newer.service.clear({ requestId: "clear-newer-ledger" }),
    ).rejects.toThrow(/cannot save retired keys/);
    expect(nullRecordBroadcasts(newerChanges)).toEqual([]);
    expect(newerChanges.some((change) => change.kind === "cleared")).toBe(
      false,
    );
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(original);

    const unreadableLedger = new FsControl();
    unreadableLedger.readFileError = (path) =>
      basename(path) === "import.json" ? errno("EIO") : null;
    const unreadable = start(dir, unreadableLedger);
    await unreadable.service.load();
    await expect(
      unreadable.service.removeItem({
        requestId: "remove-unreadable-ledger",
        id: layoutId,
      }),
    ).rejects.toThrow(/cannot save retired keys/);
    await expect(
      unreadable.service.clear({ requestId: "clear-unreadable-ledger" }),
    ).rejects.toThrow(/cannot save retired keys/);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(original);

    await writeStore(dir, "import", 1, [LAYOUT_KEY]);
    const syncControl = new FsControl();
    let failSync = true;
    syncControl.syncDirectoryError = () => {
      if (!failSync) return null;
      failSync = false;
      return errno("EIO");
    };
    const syncing = start(dir, syncControl);
    await syncing.service.load();
    const beforeRemove = await syncing.service.open({
      requestId: "before-unsynced-unlink",
      importReport: { kind: "failed" },
    });
    expect(beforeRemove.records[LAYOUT_KEY].value).toEqual(stored);
    const syncChanges = listen(syncing.service);
    await expect(
      syncing.service.removeItem({
        requestId: "remove-sync-after-unlink",
        id: layoutId,
      }),
    ).rejects.toMatchObject({ code: "EIO" });
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(nullRecordBroadcasts(syncChanges)).toEqual([]);
    const stillServed = await syncing.service.open({
      requestId: "served-after-unsynced-unlink",
      importReport: { kind: "failed" },
    });
    expect(stillServed.records[LAYOUT_KEY].value).toEqual(stored);
    expect(stillServed.records[LAYOUT_KEY].revision).toBeGreaterThan(
      beforeRemove.records[LAYOUT_KEY].revision,
    );
    const owedBroadcasts = syncChanges.filter(
      (change) => change.kind === "record" && change.requestId === null,
    );
    expect(owedBroadcasts).toHaveLength(1);
    const owedBroadcast = owedBroadcasts[0];
    if (owedBroadcast === undefined || owedBroadcast.kind !== "record") {
      throw new Error("owed broadcast missing");
    }
    expect(owedBroadcast.id).toEqual(layoutId);
    expect(owedBroadcast.record).toEqual(stillServed.records[LAYOUT_KEY]);
    await advanceSettled(syncing.clock, syncing.fs, 1_000);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(stored);
  });

  it("clear rejects when an unlink fails and writes back a file it already deleted", async () => {
    const dir = requireDirectory();
    const layoutValue = themeRecord("layout-before-clear");
    const seenValue = themeRecord("seen-before-clear");
    await writeStore(dir, "layout", 1, layoutValue);
    const seenBytes = await writeStore(dir, SEEN_KEY, 1, seenValue);
    const control = new FsControl();
    let seenWrites = 0;
    control.unlinkError = (path) =>
      basename(path) === `${SEEN_KEY}.json` ? errno("EIO") : null;
    control.writeFileError = (path) => {
      if (isStoreTemp(path, SEEN_KEY)) seenWrites += 1;
      return null;
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();

    await expect(
      service.clear({ requestId: "clear-seen-unlink-fails" }),
    ).rejects.toThrow(/could not delete/);

    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await readFile(join(dir, `${SEEN_KEY}.json`), "utf8")).toBe(
      seenBytes,
    );
    await advanceSettled(clock, fs, 1_000);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      layoutValue,
    );
    expect(await readFile(join(dir, `${SEEN_KEY}.json`), "utf8")).toBe(
      seenBytes,
    );
    expect(seenWrites).toBe(0);
  });

  it("warns once per folder-sync failure streak, and a refused confirmed save does not say it will retry", async () => {
    const dir = requireDirectory();
    const ordinary = themeRecord("ordinary-sync");
    const confirmed = themeRecord("confirmed-sync");
    const control = new FsControl();
    control.syncDirectoryError = () => errno("EIO");
    const { clock, logger, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const written = await service.setItem({
      requestId: "sync-streak",
      id: layoutId,
      value: ordinary,
    });

    await advanceForWarn(clock, fs, logger, 100);
    expect(fs.layoutWrites).toBe(1);
    await advanceSettled(clock, fs, 1_000);
    expect(fs.layoutWrites).toBe(2);
    await advanceSettled(clock, fs, 5_000);
    expect(fs.layoutWrites).toBe(3);
    await advanceSettled(clock, fs, 30_000);
    expect(fs.layoutWrites).toBe(4);
    const duringStreak = warningMessages(logger, LAYOUT_KEY);
    expect(
      duringStreak.filter((message) => message.includes("will retry")),
    ).toHaveLength(1);

    const result = await service.saveConfirmed({
      requestId: "confirm-during-streak",
      id: layoutId,
      value: confirmed,
      baseRevision: written.record.revision,
    });
    expect(result.saved).toBe(false);
    expect(result.record.value).toEqual(confirmed);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      confirmed,
    );
    const writes = fs.layoutWrites;
    expect(writes).toBe(5);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(fs.layoutWrites).toBe(writes);
    const messages = warningMessages(logger, LAYOUT_KEY);
    expect(
      messages.filter((message) => message.includes("will retry")),
    ).toHaveLength(1);
    expect(
      messages.filter((message) => message.includes("it was refused")),
    ).toHaveLength(1);
  });

  it("sets aside an empty record and a record missing its version", async () => {
    const dir = requireDirectory();
    const scanning = start(dir, new FsControl());
    await scanning.service.load();
    const imported = await scanning.service.open({
      requestId: "import-empty-shapes",
      importReport: {
        kind: "complete",
        values: {
          [LAYOUT_KEY]: "{}",
          [SEEN_KEY]: JSON.stringify({ state: { theme: "scan" } }),
        },
      },
    });
    expect(imported.records[LAYOUT_KEY]).toEqual({ value: null, revision: 0 });
    expect(imported.records[SEEN_KEY]).toEqual({ value: null, revision: 0 });
    expect(imported.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(imported.localStorageKeys).not.toContain(SEEN_KEY);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, `${SEEN_KEY}.json`))).toBe(false);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);
    await expect(
      scanning.service.setItem({
        requestId: "reject-empty",
        id: layoutId,
        value: {},
      }),
    ).rejects.toThrow(/persisted store record/);
    await expect(
      scanning.service.saveConfirmed({
        requestId: "reject-missing-version",
        id: layoutId,
        value: { state: { theme: "no-version" } },
        baseRevision: 0,
      }),
    ).rejects.toThrow(/persisted store record/);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);

    const emptyBody = await writeStore(dir, "layout", 1, {});
    const missingVersion = await writeStore(dir, SEEN_KEY, 1, {
      state: { theme: "kept" },
    });
    const loading = start(dir, new FsControl());
    await loading.service.load();
    const layoutAside = join(dir, `layout.unreadable-${START_MS}.json`);
    const seenAside = join(dir, `${SEEN_KEY}.unreadable-${START_MS}.json`);
    expect(await readFile(layoutAside, "utf8")).toBe(emptyBody);
    expect(await readFile(seenAside, "utf8")).toBe(missingVersion);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, `${SEEN_KEY}.json`))).toBe(false);
    expect(warningsFor(loading.logger, LAYOUT_KEY)).toHaveLength(1);
    expect(warningsFor(loading.logger, SEEN_KEY)).toHaveLength(1);
    const snapshot = await loading.service.open({
      requestId: "open-bad-records",
      importReport: { kind: "failed" },
    });
    expect(snapshot.records[LAYOUT_KEY]).toEqual({ value: null, revision: 0 });
    expect(snapshot.records[SEEN_KEY]).toEqual({ value: null, revision: 0 });
    expect(snapshot.retiredKeys).toEqual([LAYOUT_KEY, SEEN_KEY]);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY, SEEN_KEY]);
  });
});
