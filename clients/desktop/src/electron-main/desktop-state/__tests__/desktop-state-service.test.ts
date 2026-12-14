import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  DesktopStateChange,
  DesktopStateRecordId,
  DesktopStateRecordValue,
  DesktopStateRoute,
  DesktopStateSaveConfirmedRequest,
  JsonValue,
} from "../../../ipc-contracts/desktop-state-types";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import { preferenceEditOutcome } from "@/lib/persist/apply-preference-operation";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateClock,
  type DesktopStateFs,
  type DesktopStateLogger,
  type DesktopStateTimer,
} from "../desktop-state-service";
import { createFsActivity } from "./desktop-state-test-support";
import {
  draftDestinationId,
  type DesktopOpeningDraftRequest,
  type OpeningDraftRequest,
} from "@traycer-clients/shared/opening-chat-draft";
import { chatDraftKey } from "@traycer-clients/shared/chat-draft-address";
import type { AuthoredDraftEdit } from "@traycer-clients/shared/draft-take-operations";

const START_MS = 1_735_689_600_000;
const LAYOUT_KEY = "traycer-gui-app:command-palette";
const SEEN_KEY = "team-host-disclosure-seen";
const CLEARS_KEY = "local-snapshot-clears";
const PINS_KEY = "surface-host-selection";
const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const HELD_IMPORT = "held-value";
const BATCH_MS = 100;

const routes: readonly DesktopStateRoute[] = [
  {
    key: LAYOUT_KEY,
    file: "layout",
    scope: "device",
    record: "persist",
    members: null,
  },
  {
    key: PINS_KEY,
    file: "surface-host-selection",
    scope: "account",
    record: "persist",
    members: { kind: "surface-host-selection" },
  },
  {
    key: SEEN_KEY,
    file: "team-host-disclosure-seen",
    scope: "device",
    record: "persist",
    members: { kind: "seen", cap: 2 },
  },
  {
    key: CLEARS_KEY,
    file: "local-snapshot-clears",
    scope: "device",
    record: "persist",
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

const THEME_LIBRARY_KEY = "traycer-gui-app:theme-library";

const themeLibraryRoute: DesktopStateRoute = {
  key: THEME_LIBRARY_KEY,
  file: "theme-library",
  scope: "device",
  record: "object",
  members: null,
};

const themeLibraryId: DesktopStateRecordId = {
  key: THEME_LIBRARY_KEY,
  accountId: null,
};

function themeLibrary(selected: string): DesktopStateRecordValue {
  return {
    version: 2,
    themes: [{ id: selected, name: selected }],
    selected,
  };
}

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
  syncHold: WriteHold | null;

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
    this.syncHold = null;
  }
}

interface TrackedFs extends DesktopStateFs {
  readonly layoutWrites: number;
  readonly layoutRenames: number;
  settled(): Promise<void>;
}

function createTrackedFs(control: FsControl): TrackedFs {
  const activity = createFsActivity();
  const counts = { layoutWrites: 0, layoutRenames: 0 };

  return {
    get layoutWrites(): number {
      return counts.layoutWrites;
    },
    get layoutRenames(): number {
      return counts.layoutRenames;
    },
    mkdir: (path) => activity.wrap(() => nodeDesktopStateFs.mkdir(path)),
    readdir: (path) =>
      activity.wrap(async () => {
        const failure = control.readdirError(path);
        if (failure !== null) throw failure;
        return nodeDesktopStateFs.readdir(path);
      }),
    readFile: (path) =>
      activity.wrap(async () => {
        const failure = control.readFileError(path);
        if (failure !== null) throw failure;
        return nodeDesktopStateFs.readFile(path);
      }),
    writeFile: (path, data) =>
      activity.wrap(async () => {
        if (isLayoutTemp(path)) counts.layoutWrites += 1;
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
      activity.wrap(async () => {
        if (basename(to) === "layout.json") counts.layoutRenames += 1;
        const failure = control.renameError(from, to);
        if (failure !== null) throw failure;
        await nodeDesktopStateFs.rename(from, to);
      }),
    syncDirectory: (path) =>
      activity.wrap(async () => {
        const syncHold = control.syncHold;
        if (syncHold !== null) {
          control.syncHold = null;
          const heldError = await syncHold.capture(path, "");
          if (heldError !== null) throw heldError;
        }
        const failure = control.syncDirectoryError(path);
        if (failure !== null) throw failure;
        await nodeDesktopStateFs.syncDirectory(path);
      }),
    unlink: (path) =>
      activity.wrap(async () => {
        const hold = control.unlinkHold;
        if (hold !== null && control.unlinkHoldWhen(path)) {
          const heldError = await hold.capture(path, "");
          if (heldError !== null) throw heldError;
        }
        const failure = control.unlinkError(path);
        if (failure !== null) throw failure;
        await nodeDesktopStateFs.unlink(path);
      }),
    settled: () => activity.settled(),
  };
}

interface Harness {
  readonly clock: FakeClock;
  readonly logger: RecordingLogger;
  readonly fs: TrackedFs;
  readonly service: DesktopStateService;
}

function start(directory: string, control: FsControl): Harness {
  return startWithRoutes(directory, control, routes);
}

function startWithRoutes(
  directory: string,
  control: FsControl,
  serviceRoutes: readonly DesktopStateRoute[],
): Harness {
  const clock = new FakeClock(START_MS);
  const logger = new RecordingLogger();
  const fs = createTrackedFs(control);
  const service = new DesktopStateService({
    directory,
    routes: serviceRoutes,
    fs,
    clock,
    logger,
  });
  return { clock, logger, fs, service };
}

type DesktopOpeningDraftWrite = OpeningDraftRequest & {
  readonly clearRevision: number;
  readonly admissionId: number;
};

async function seedAdoptableOpeningDraft(
  directory: string,
  control: FsControl,
): Promise<{
  readonly harness: Harness;
  readonly request: DesktopOpeningDraftWrite;
  readonly finish: DesktopOpeningDraftWrite;
  readonly key: string;
  readonly row: string;
  readonly stemPath: string;
}> {
  const openingRoutes: readonly DesktopStateRoute[] = [
    ...routes,
    {
      key: COMPOSER_KEY,
      file: "composer-drafts-by-task",
      scope: "device",
      record: "persist",
      members: null,
    },
  ];
  const scope = {
    accountId: "account-a",
    environmentId: null,
    hostId: "host-a",
    epicId: "epic-a",
    chatId: "chat-a",
    ownerUserId: "account-a",
    baseOwnerUserId: "account-a",
  };
  const key = chatDraftKey(scope);
  const row = JSON.stringify({
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "existing" }] },
      ],
    },
    selection: null,
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 1,
    draftId: "normal-draft",
    hostRevision: 0,
    lastTouchedAt: START_MS,
    generation: 1,
    syncedGeneration: 0,
    ownerHostId: "host-a",
    origin: "own",
    supersedes: null,
    publication: null,
    chatTitle: null,
    epicTitle: null,
  });
  const request: DesktopOpeningDraftWrite = {
    scope,
    writer: "window-a",
    epoch: "epoch-a",
    clearRevision: 0,
    admissionId: 0,
    action: { kind: "begin", draftId: "opening-a" },
  };
  const harness = startWithRoutes(directory, control, openingRoutes);
  harness.service.trackMirroredDraftRetirements({
    retirementReady: () => true,
    retiredState: () => "live",
    onRetirementChange: () => () => undefined,
  });
  await harness.service.load();
  await harness.service.setItem({
    requestId: "seed-normal-draft",
    id: { key: COMPOSER_KEY, accountId: null },
    value: { version: 1, state: { drafts: { [key]: row } } },
  });
  expect(
    await harness.service.openingDraft(
      request,
      () => true,
      () => true,
    ),
  ).toMatchObject({
    kind: "opened",
    note: { text: "existing", separate: false },
  });
  expect(
    await harness.service.openingDraft(
      {
        ...request,
        action: {
          kind: "save",
          edit: {
            text: "private note survives conflict",
            selection: { from: 31, to: 31 },
            sequence: 1,
            edited: true,
          },
        },
      },
      () => true,
      () => true,
    ),
  ).toEqual({ kind: "saved" });
  const finish: DesktopOpeningDraftWrite = {
    ...request,
    action: { kind: "finish", sequence: 1, draftId: "opening-a" },
  };
  return {
    harness,
    request,
    finish,
    key,
    row,
    stemPath: join(directory, "composer-drafts-by-task.json"),
  };
}

function accountHash(accountId: string): string {
  return createHash("sha256")
    .update(accountId, "utf8")
    .digest("hex")
    .slice(0, 16);
}

/** A pin added to the command palette's record: an operation the confirmed lane carries. */
function pinOf(item: string): DevicePreferenceOperation {
  return { kind: "list-add", list: "palette-pins", item };
}

/** The record a pin of `item` leaves on `base`, as main applies it. */
function pinnedOn(
  base: DesktopStateRecordValue | null,
  item: string,
): DesktopStateRecordValue {
  const outcome = preferenceEditOutcome(base, {
    version: 1,
    fields: [],
    operation: pinOf(item),
  });
  if (outcome.kind !== "applied") throw new Error(`pin ${item} not applied`);
  return outcome.record;
}

/** A confirmed save whose result is `expected`: the last pin it holds. */
function confirmPin(
  requestId: string,
  expected: DesktopStateRecordValue,
): DesktopStateSaveConfirmedRequest {
  const state: unknown = expected.state;
  const pins: unknown =
    typeof state === "object" && state !== null && "pinnedIds" in state
      ? state.pinnedIds
      : undefined;
  const item: unknown = Array.isArray(pins) ? pins.at(-1) : undefined;
  if (typeof item !== "string") throw new Error("the record holds no pin");
  return {
    requestId,
    id: layoutId,
    operation: pinOf(item),
    version: 1,
    clearRevision: 0,
  };
}

function themeRecord(theme: string): DesktopStateRecordValue {
  const state: DesktopStateRecordValue = { theme };
  return { version: 1, state };
}

function pinRecord(hostId: string): DesktopStateRecordValue {
  return {
    version: 3,
    state: { selections: { composer: hostId } },
  };
}

async function shownPins(
  service: DesktopStateService,
  requestId: string,
  accountId: string,
): Promise<DesktopStateRecordValue | null> {
  const loaded = await service.loadAccount({
    requestId,
    accountId,
    importReport: { kind: "complete", values: {} },
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  });
  if (loaded === null) throw new Error("loadAccount refused an admitted load");
  const record = Object.hasOwn(loaded.records, PINS_KEY)
    ? loaded.records[PINS_KEY]
    : undefined;
  if (record === undefined) {
    throw new Error("loadAccount left the pins out of the records");
  }
  return record.value;
}

/** Fail the Nth directory sync after `arm` (1-based). Earlier syncs commit. */
function failArmedSync(
  control: FsControl,
  which: number,
): { arm(): void; consumed(): boolean } {
  let armed = false;
  let seen = 0;
  let injected = false;
  control.syncDirectoryError = () => {
    if (!armed) return null;
    seen += 1;
    if (seen === which) {
      armed = false;
      injected = true;
      return errno("EIO");
    }
    return null;
  };
  return {
    arm(): void {
      armed = true;
      seen = 0;
      injected = false;
    },
    consumed: () => injected,
  };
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

/** An imported record: the envelope carries the mark beside the value. */
async function writeMarkedStore(
  directory: string,
  stem: string,
  formatVersion: number,
  body: JsonValue,
): Promise<string> {
  const text = `${JSON.stringify(
    { formatVersion, imported: true, body },
    null,
    2,
  )}\n`;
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

async function fileImported(path: string): Promise<boolean> {
  const raw = await readFile(path, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  return "imported" in parsed && parsed.imported === true;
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

/**
 * Import `value`, lose the ledger write, then edit the marked file to `next`
 * while that write is still failing. The folder is left with a marked file
 * and no `import.json`.
 */
async function importEditedWhileLedgerUnwritten(
  dir: string,
  value: DesktopStateRecordValue,
  next: DesktopStateRecordValue,
): Promise<void> {
  const control = new FsControl();
  control.writeFileError = (path) =>
    isStoreTemp(path, "import") ? errno("ENOSPC") : null;
  const { clock, logger, fs, service } = start(dir, control);
  const warned = logger.nextWarn();
  const opened = service.open({
    requestId: "import-while-ledger-unwritten",
    importReport: {
      kind: "complete",
      values: { [LAYOUT_KEY]: JSON.stringify(value) },
    },
  });
  await warned;
  await fs.settled();
  await advanceSettled(clock, fs, 1_000);
  await advanceSettled(clock, fs, 1_000);
  const imported = await opened;
  expect(imported.retiredKeys).not.toContain(LAYOUT_KEY);
  expect(await fileExists(join(dir, "import.json"))).toBe(false);
  expect(await fileImported(join(dir, "layout.json"))).toBe(true);
  expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(value);

  await service.setItem({
    requestId: "edit-while-ledger-unwritten",
    id: layoutId,
    value: next,
  });
  await service.flush();
  expect(await fileExists(join(dir, "import.json"))).toBe(false);
  expect(await fileImported(join(dir, "layout.json"))).toBe(true);
  expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(next);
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
  it("adopts a saved opening note with its receipt and replays it after restart", async () => {
    const openingRoutes: readonly DesktopStateRoute[] = [
      ...routes,
      {
        key: COMPOSER_KEY,
        file: "composer-drafts-by-task",
        scope: "device",
        record: "persist",
        members: null,
      },
    ];
    const scope = {
      accountId: "account-a",
      environmentId: null,
      hostId: "host-a",
      epicId: "epic-a",
      chatId: "chat-a",
      ownerUserId: "account-a",
      baseOwnerUserId: "account-a",
    };
    const key = chatDraftKey(scope);
    const row = JSON.stringify({
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "existing" }] },
        ],
      },
      selection: null,
      browserAnnotations: [],
      resetEpoch: 0,
      revision: 1,
      draftId: "normal-draft",
      hostRevision: 0,
      lastTouchedAt: START_MS,
      generation: 1,
      syncedGeneration: 0,
      ownerHostId: "host-a",
      origin: "own",
      supersedes: null,
      publication: null,
      chatTitle: null,
      epicTitle: null,
    });
    const request: DesktopOpeningDraftRequest = {
      scope,
      writer: "window-a",
      epoch: "epoch-a",
      clearRevision: 0,
      admissionId: 0,
      action: { kind: "begin", draftId: "opening-a" },
    };
    const dir = requireDirectory();
    const control = new FsControl();
    const first = startWithRoutes(dir, control, openingRoutes);
    first.service.trackMirroredDraftRetirements({
      retirementReady: () => true,
      retiredState: () => "live",
      onRetirementChange: () => () => undefined,
    });
    await first.service.load();
    await first.service.setItem({
      requestId: "seed-normal-draft",
      id: { key: COMPOSER_KEY, accountId: null },
      value: { version: 1, state: { drafts: { [key]: row } } },
    });
    const missingOwnerEvidence: DesktopOpeningDraftRequest = {
      ...request,
      scope: {
        accountId: scope.accountId,
        environmentId: scope.environmentId,
        hostId: scope.hostId,
        epicId: scope.epicId,
        chatId: scope.chatId,
        ownerUserId: scope.ownerUserId,
      },
      writer: "window-b",
      action: { kind: "begin", draftId: "opening-b" },
    };
    expect(
      await first.service.openingDraft(
        missingOwnerEvidence,
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      note: { text: "", separate: true, unverified: true },
    });
    expect(
      await first.service.openingDraft(
        {
          ...missingOwnerEvidence,
          action: { kind: "release" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "unchanged" });
    expect(
      await first.service.openingDraft(
        request,
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      note: { text: "existing", separate: false },
    });
    const edit = {
      text: "adopted text",
      selection: { from: 12, to: 12 },
      sequence: 1,
      edited: true,
    } as const;
    expect(
      await first.service.openingDraft(
        { ...request, action: { kind: "save", edit } },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "saved" });
    const finish = {
      ...request,
      action: { kind: "finish", sequence: 1, draftId: "opening-a" },
    } satisfies DesktopOpeningDraftRequest;
    const adoptionSync = new WriteHold();
    control.syncHold = adoptionSync;
    const finishing = first.service.openingDraft(
      finish,
      () => true,
      () => true,
    );
    const heldSync = await adoptionSync.wait();
    const competingEdit: AuthoredDraftEdit = {
      address: { kind: "chat-composer", key },
      draftId: "normal-draft",
      row,
      clearRevision: 0,
      editorId: "window-b",
      sequence: 1,
    };
    expect(first.service.admitDraftAuthorEdit(competingEdit)).toBeNull();
    heldSync.finish(null);
    expect(await finishing).toEqual({
      kind: "adopted",
      draftId: "normal-draft",
    });

    const restarted = startWithRoutes(dir, new FsControl(), openingRoutes);
    restarted.service.trackMirroredDraftRetirements({
      retirementReady: () => true,
      retiredState: () => "live",
      onRetirementChange: () => () => undefined,
    });
    await restarted.service.load();
    expect(
      await restarted.service.openingDraft(
        finish,
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "adopted", draftId: "normal-draft" });
    const snapshot = await restarted.service.open({
      requestId: "read-adopted-draft",
      importReport: { kind: "complete", values: {} },
    });
    expect(snapshot.records[COMPOSER_KEY]?.value).toMatchObject({
      state: { drafts: { [key]: expect.stringContaining("adopted text") } },
    });
    const privateRecord = JSON.stringify(snapshot.records[COMPOSER_KEY]?.value);
    expect(privateRecord).not.toContain('"writer":"window-a"');
    expect(snapshot.records[COMPOSER_KEY]?.value).toMatchObject({
      state: {
        drafts: {
          [key]: expect.stringContaining(
            `"draftDestinationId":"${draftDestinationId(scope)}"`,
          ),
        },
      },
    });
    expect(
      await restarted.service.openingDraft(
        {
          ...missingOwnerEvidence,
          writer: "window-c",
          epoch: "epoch-c",
          action: { kind: "begin", draftId: "opening-c" },
        },
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      note: {
        text: "adopted text",
        selection: { from: 12, to: 12 },
        separate: false,
        unverified: false,
      },
      otherNotes: false,
    });
  });

  it("keeps both drafts unchanged when another active sibling tile opens before adoption finishes", async () => {
    const control = new FsControl();
    const { harness, request, finish, key, row, stemPath } =
      await seedAdoptableOpeningDraft(requireDirectory(), control);
    const beforeConflict = await readFile(stemPath, "utf8");

    expect(
      await harness.service.openingDraft(
        {
          ...request,
          writer: "window-a:tile-2",
          epoch: "epoch-sibling",
          action: { kind: "begin", draftId: "opening-sibling" },
        },
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      note: { text: "existing", separate: false },
      otherNotes: false,
    });

    expect(
      await harness.service.openingDraft(
        finish,
        () => true,
        () => true,
      ),
    ).toEqual({
      kind: "conflict",
    });
    expect(await readFile(stemPath, "utf8")).toBe(beforeConflict);
    expect((await readEnvelope(stemPath)).body).toMatchObject({
      state: { drafts: { [key]: row } },
    });
  });

  it("treats an existing isolated destination slot as a separate-note conflict at begin and finish", async () => {
    const control = new FsControl();
    const { harness, request, finish, key, row, stemPath } =
      await seedAdoptableOpeningDraft(requireDirectory(), control);
    const isolatedKey = chatDraftKey({
      ...request.scope,
      destination: { id: draftDestinationId(request.scope), isolated: true },
    });
    const isolatedRow = JSON.stringify({
      ...JSON.parse(row),
      draftId: "isolated-draft",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "isolated tile draft" }],
          },
        ],
      },
    });
    await harness.service.setItem({
      requestId: "write-isolated-draft",
      id: { key: COMPOSER_KEY, accountId: null },
      value: {
        version: 1,
        state: { drafts: { [key]: row, [isolatedKey]: isolatedRow } },
      },
    });

    expect(
      await harness.service.openingDraft(
        finish,
        () => true,
        () => true,
      ),
    ).toEqual({
      kind: "conflict",
    });
    expect(
      await harness.service.openingDraft(
        {
          ...request,
          writer: "window-a:original-tile",
          epoch: "epoch-original",
          action: { kind: "begin", draftId: "opening-original" },
        },
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      note: { text: "", selection: null, separate: true, unverified: false },
    });
    await advanceSettled(harness.clock, harness.fs, BATCH_MS);
    await harness.service.flush();
    expect((await readEnvelope(stemPath)).body).toMatchObject({
      state: { drafts: { [key]: row, [isolatedKey]: isolatedRow } },
    });
  });

  it("recovers abandoned private notes for the same scope across restarts while excluding active siblings", async () => {
    const openingRoutes: readonly DesktopStateRoute[] = [
      ...routes,
      {
        key: COMPOSER_KEY,
        file: "composer-drafts-by-task",
        scope: "device",
        record: "persist",
        members: null,
      },
    ];
    const scope = {
      accountId: "account-a",
      environmentId: null,
      hostId: "host-a",
      epicId: "epic-a",
      chatId: "chat-a",
      ownerUserId: "account-a",
    };
    const key = chatDraftKey(scope);
    const unknownRow = JSON.stringify({
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "unknown normal" }],
          },
        ],
      },
      selection: null,
      browserAnnotations: [],
      resetEpoch: 0,
      revision: 1,
      draftId: "normal-draft",
      hostRevision: 0,
      lastTouchedAt: START_MS,
      generation: 1,
      syncedGeneration: 0,
      ownerHostId: "host-a",
      origin: "own",
      supersedes: null,
      publication: null,
      chatTitle: null,
      epicTitle: null,
    });
    const dir = requireDirectory();
    const stemPath = join(dir, "composer-drafts-by-task.json");
    const first = startWithRoutes(dir, new FsControl(), openingRoutes);
    await first.service.load();
    await first.service.setItem({
      requestId: "seed-unknown-normal-draft",
      id: { key: COMPOSER_KEY, accountId: null },
      value: { version: 1, state: { drafts: { [key]: unknownRow } } },
    });

    const abandonedWriter: DesktopOpeningDraftRequest = {
      scope,
      writer: "window-a:tile-1",
      epoch: "epoch-a",
      clearRevision: 0,
      admissionId: 0,
      action: { kind: "begin", draftId: "opening-a" },
    };
    expect(
      await first.service.openingDraft(
        abandonedWriter,
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      note: { text: "", separate: true, unverified: true },
      otherNotes: false,
    });
    expect(
      await first.service.openingDraft(
        {
          ...abandonedWriter,
          action: {
            kind: "save",
            edit: {
              text: "abandoned private note",
              selection: { from: 22, to: 22 },
              sequence: 1,
              edited: true,
            },
          },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "saved" });
    expect(
      await first.service.openingDraft(
        {
          ...abandonedWriter,
          action: { kind: "finish", sequence: 1, draftId: "opening-a" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "conflict" });

    const emptyWriter: DesktopOpeningDraftRequest = {
      ...abandonedWriter,
      writer: "window-a:empty",
      epoch: "epoch-empty",
      action: { kind: "begin", draftId: "opening-empty" },
    };
    expect(
      await first.service.openingDraft(
        emptyWriter,
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
    });
    expect(
      await first.service.openingDraft(
        {
          ...emptyWriter,
          action: {
            kind: "save",
            edit: { text: "", selection: null, sequence: 1, edited: true },
          },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "saved" });
    expect(
      await first.service.openingDraft(
        {
          ...emptyWriter,
          action: { kind: "release" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "unchanged" });

    for (const [index, otherScope] of [
      { ...scope, environmentId: "env-other" },
      { ...scope, hostId: "host-other" },
      { ...scope, chatId: "chat-other" },
    ].entries()) {
      const otherRequest: DesktopOpeningDraftRequest = {
        scope: otherScope,
        writer: `window-other:${index}`,
        epoch: `epoch-other-${index}`,
        clearRevision: 0,
        admissionId: 0,
        action: { kind: "begin", draftId: `opening-other-${index}` },
      };
      expect(
        await first.service.openingDraft(
          otherRequest,
          () => true,
          () => true,
        ),
      ).toMatchObject({
        kind: "opened",
      });
      expect(
        await first.service.openingDraft(
          {
            ...otherRequest,
            action: {
              kind: "save",
              edit: {
                text: `other scope note ${index}`,
                selection: null,
                sequence: 1,
                edited: true,
              },
            },
          },
          () => true,
          () => true,
        ),
      ).toEqual({ kind: "saved" });
    }

    const activeProbe: DesktopOpeningDraftRequest = {
      ...abandonedWriter,
      writer: "window-a:tile-probe",
      epoch: "epoch-probe",
      action: { kind: "begin", draftId: "opening-probe" },
    };
    expect(
      await first.service.openingDraft(
        activeProbe,
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      otherNotes: false,
    });
    expect(
      await first.service.openingDraft(
        {
          ...activeProbe,
          action: { kind: "recover" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "recovered", notes: [] });

    const restarted = startWithRoutes(dir, new FsControl(), openingRoutes);
    await restarted.service.load();
    const activeSibling: DesktopOpeningDraftRequest = {
      ...abandonedWriter,
      writer: "window-b:tile-active",
      epoch: "epoch-active",
      action: { kind: "begin", draftId: "opening-active" },
    };
    expect(
      await restarted.service.openingDraft(
        activeSibling,
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      otherNotes: true,
    });
    expect(
      await restarted.service.openingDraft(
        {
          ...activeSibling,
          action: {
            kind: "save",
            edit: {
              text: "active sibling note",
              selection: { from: 19, to: 19 },
              sequence: 1,
              edited: true,
            },
          },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "saved" });

    const reopened: DesktopOpeningDraftRequest = {
      ...abandonedWriter,
      writer: "window-c:tile-2",
      epoch: "epoch-reopened",
      action: { kind: "begin", draftId: "opening-reopened" },
    };
    expect(
      await restarted.service.openingDraft(
        reopened,
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      note: { text: "", separate: true, unverified: true, edited: false },
      otherNotes: true,
    });
    const beforeRecover = await readFile(stemPath, "utf8");
    expect(
      await restarted.service.openingDraft(
        {
          ...reopened,
          action: { kind: "recover" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({
      kind: "recovered",
      notes: ["abandoned private note"],
    });
    expect(await readFile(stemPath, "utf8")).toBe(beforeRecover);
    expect(
      await restarted.service.openingDraft(
        {
          ...reopened,
          action: { kind: "recover" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({
      kind: "recovered",
      notes: ["abandoned private note"],
    });
    expect(
      await restarted.service.openingDraft(
        {
          ...reopened,
          epoch: "wrong-epoch",
          action: { kind: "recover" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "stale" });
    expect(
      await restarted.service.openingDraft(
        {
          ...reopened,
          action: { kind: "release" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "unchanged" });
    expect(
      await restarted.service.openingDraft(
        {
          ...reopened,
          action: { kind: "recover" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "stale" });
    expect((await readEnvelope(stemPath)).body).toMatchObject({
      state: { drafts: { [key]: unknownRow } },
    });
  });

  it("keeps both drafts unchanged when an unseen owner writer prevents adoption", async () => {
    const control = new FsControl();
    const { harness, request, finish, key, row, stemPath } =
      await seedAdoptableOpeningDraft(requireDirectory(), control);
    const beforeConflict = await readFile(stemPath, "utf8");

    expect(
      await harness.service.openingDraft(
        finish,
        () => true,
        () => false,
      ),
    ).toEqual({
      kind: "conflict",
    });
    expect(await readFile(stemPath, "utf8")).toBe(beforeConflict);
    expect((await readEnvelope(stemPath)).body).toMatchObject({
      state: { drafts: { [key]: row } },
    });

    const restarted = startWithRoutes(requireDirectory(), new FsControl(), [
      ...routes,
      {
        key: COMPOSER_KEY,
        file: "composer-drafts-by-task",
        scope: "device",
        record: "persist",
        members: null,
      },
    ]);
    await restarted.service.load();
    expect(
      await restarted.service.openingDraft(
        {
          ...request,
          epoch: "epoch-b",
          action: { kind: "begin", draftId: "opening-b" },
        },
        () => true,
        () => true,
      ),
    ).toMatchObject({
      kind: "opened",
      note: {
        text: "private note survives conflict",
        selection: { from: 31, to: 31 },
        edited: true,
      },
    });
  });

  it("rechecks owner exclusivity immediately before renaming an adopted draft", async () => {
    const control = new FsControl();
    const { harness, finish, key, row, stemPath } =
      await seedAdoptableOpeningDraft(requireDirectory(), control);
    const hold = holdFirstWrite(control, (path) => path.endsWith(".tmp"));
    const beforeAdoption = await readFile(stemPath, "utf8");
    let soleWriter = true;
    const finishing = harness.service.openingDraft(
      finish,
      () => true,
      () => soleWriter,
    );
    const held = await hold.wait();
    soleWriter = false;
    held.finish(null);

    expect(await finishing).toEqual({ kind: "conflict" });
    expect(await readFile(stemPath, "utf8")).toBe(beforeAdoption);
    expect((await readEnvelope(stemPath)).body).toMatchObject({
      state: { drafts: { [key]: row } },
    });
  });

  it("keeps opening notes private across owner restart and leaves normal drafts untouched", async () => {
    const openingRoutes: readonly DesktopStateRoute[] = [
      ...routes,
      {
        key: COMPOSER_KEY,
        file: "composer-drafts-by-task",
        scope: "device",
        record: "persist",
        members: null,
      },
    ];
    const request: DesktopOpeningDraftRequest = {
      scope: {
        accountId: "account-a",
        environmentId: null,
        hostId: "host-a",
        epicId: "epic-a",
        chatId: "chat-a",
        ownerUserId: "account-a",
      },
      writer: "window-a",
      epoch: "epoch-a",
      clearRevision: 0,
      admissionId: 0,
      action: { kind: "begin", draftId: "opening-a" },
    };
    const dir = requireDirectory();
    const first = startWithRoutes(dir, new FsControl(), openingRoutes);
    await first.service.load();

    const opened = await first.service.openingDraft(
      request,
      () => true,
      () => true,
    );
    expect(opened).toMatchObject({
      kind: "opened",
      note: { text: "", separate: true },
    });
    const saved = await first.service.openingDraft(
      {
        ...request,
        action: {
          kind: "save",
          edit: {
            text: "private note",
            selection: { from: 12, to: 12 },
            sequence: 1,
            edited: true,
          },
        },
      },
      () => true,
      () => true,
    );
    expect(saved).toEqual({ kind: "saved" });

    const restarted = startWithRoutes(dir, new FsControl(), openingRoutes);
    await restarted.service.load();
    const recovered = await restarted.service.openingDraft(
      {
        ...request,
        epoch: "epoch-b",
        action: { kind: "begin", draftId: "opening-b" },
      },
      () => true,
      () => true,
    );
    expect(recovered).toMatchObject({
      kind: "opened",
      note: {
        text: "private note",
        selection: { from: 12, to: 12 },
        edited: true,
      },
    });

    const snapshot = await restarted.service.open({
      requestId: "open-after-private-note",
      importReport: { kind: "complete", values: {} },
    });
    expect(JSON.stringify(snapshot.records[COMPOSER_KEY])).not.toContain(
      "private note",
    );

    expect(
      await restarted.service.openingDraft(
        {
          ...request,
          epoch: "epoch-b",
          action: { kind: "withdraw" },
        },
        () => true,
        () => true,
      ),
    ).toEqual({ kind: "withdrawn" });
    expect(
      await restarted.service.openingDraft(
        {
          ...request,
          epoch: "epoch-c",
          action: { kind: "begin", draftId: "opening-c" },
        },
        () => true,
        () => true,
      ),
    ).toMatchObject({ kind: "opened", note: { text: "", edited: false } });
  });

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

  it("sets an unreadable store aside and leaves its key open", async () => {
    const dir = requireDirectory();
    const original = "<<not json>>";
    await writeFile(join(dir, "layout.json"), original);
    const { logger, service } = start(dir, new FsControl());
    await service.load();

    const aside = join(dir, `layout.unreadable-${START_MS}.json`);
    expect(await readFile(aside, "utf8")).toBe(original);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(warningsFor(logger, LAYOUT_KEY)).toHaveLength(1);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    const snapshot = await service.open({
      requestId: "open-unreadable",
      importReport: { kind: "failed" },
    });
    expect(snapshot.records[LAYOUT_KEY]).toBeUndefined();
    expect(snapshot.localStorageKeys).toContain(LAYOUT_KEY);
    expect(snapshot.retiredKeys).not.toContain(LAYOUT_KEY);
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

    await expect(
      service.setItem({
        requestId: "write-newer",
        id: layoutId,
        value: themeRecord("local-edit"),
      }),
    ).rejects.toThrow(/cannot be saved this launch/);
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
    await writeMarkedStore(dir, "layout", 1, previous);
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
      clearRevision: 0,
      id,
      version: 3,
      changes: [{ surfaceKey: "composer", hostId: "host-a" }],
    });
    await service.setPins({
      requestId: "window-b",
      clearRevision: 0,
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

  it("applies a confirmed save to the live record, whatever the window last read", async () => {
    const dir = requireDirectory();
    const current = themeRecord("current");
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

    expect(first.record.revision).toBeLessThan(second.record.revision);
    const confirmed = pinnedOn(current, "confirmed");

    const result = await service.saveConfirmed(
      confirmPin("after-current", confirmed),
    );

    expect(result.saved).toBe(true);
    expect(result.record.value).toEqual(confirmed);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      confirmed,
    );
  });

  it("rolls back a confirmed save before refusing and leaves nothing to retry", async () => {
    const dir = requireDirectory();
    const previous = themeRecord("served-before");
    const confirmed = pinnedOn(previous, "confirmed-never");
    const control = new FsControl();
    const sync = failArmedSync(control, 1);
    const { clock, logger, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const written = await service.setItem({
      requestId: "served-before",
      id: layoutId,
      value: previous,
    });
    await advanceSettled(clock, fs, 100);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      previous,
    );
    const changes = listen(service);
    sync.arm();

    const result = await service.saveConfirmed(
      confirmPin("uncertain-confirm", confirmed),
    );

    expect(sync.consumed()).toBe(true);
    expect(result.saved).toBe(false);
    expect(result.record).toEqual(written.record);
    expect(changes.some((change) => carriesValue(change, confirmed))).toBe(
      false,
    );
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      previous,
    );
    const messages = warningMessages(logger, LAYOUT_KEY);
    expect(messages.some((message) => message.includes("will retry"))).toBe(
      false,
    );
    expect(messages.some((message) => message.includes("it was refused"))).toBe(
      true,
    );
    const writes = fs.layoutWrites;
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(fs.layoutWrites).toBe(writes);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      previous,
    );
    expect(await directoryHasText(dir, "confirmed-never")).toBe(false);
    const later = await service.open({
      requestId: "served-after-uncertain-confirm",
      importReport: { kind: "failed" },
    });
    expect(later.records[LAYOUT_KEY]).toEqual(written.record);
  });

  it("removeItem waits for a held import, then the file is gone and the key stays retired", async () => {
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
      clearRevision: 0,
      id: layoutId,
    });
    held.finish(null);
    const removed = await removedPromise;
    await opened;

    expect(removed.removeLocalStorage).toBe(true);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);
    expect(fs.layoutRenames).toBe(1);
    await advanceSettled(clock, fs, 100);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(fs.layoutRenames).toBe(1);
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

    const queuedWrite = service.setItem({
      requestId: "queue-layout",
      id: layoutId,
      value: queued,
    });
    clock.advance(100);
    const removedPromise = service.removeItem({
      requestId: "remove-layout",
      clearRevision: 0,
      id: layoutId,
    });
    const afterPromise = service.setItem({
      requestId: "after-remove",
      id: layoutId,
      value: afterDelete,
    });
    held.finish(null);
    await queuedWrite;
    await removedPromise;
    await afterPromise;
    await advanceSettled(clock, fs, 100);

    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      afterDelete,
    );
    expect(await directoryHasText(dir, "queued")).toBe(false);
  });

  it("clear waits for a held import, then the file is gone and the key stays retired", async () => {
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
    held.finish(null);
    await clearedPromise;
    await opened;

    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(fs.layoutRenames).toBe(1);
    expect(await retiredKeys(dir)).toEqual(
      [LAYOUT_KEY, CLEARS_KEY, `${PINS_KEY}@*`, SEEN_KEY].sort(),
    );
    await advanceSettled(clock, fs, 100);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(await directoryHasText(dir, HELD_IMPORT)).toBe(false);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(fs.layoutRenames).toBe(1);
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
    const confirmed = pinnedOn(null, "confirmed-a");
    const later = themeRecord("later-b");
    const { clock, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const changes = listen(service);

    const saving = service.saveConfirmed(confirmPin("confirm-a", confirmed));
    const held = await hold.wait();
    const writtenPromise = service.setItem({
      requestId: "later-b",
      id: layoutId,
      value: later,
    });
    expect(changes.some((change) => carriesValue(change, confirmed))).toBe(
      false,
    );

    held.finish(null);
    const result = await saving;
    const written = await writtenPromise;
    expect(result.saved).toBe(true);
    expect(result.record.value).toEqual(confirmed);
    expect(result.record.revision).toBeLessThan(written.record.revision);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      confirmed,
    );
    const confirmedAt = changes.findIndex((change) =>
      carriesValue(change, confirmed),
    );
    const laterAt = changes.findIndex((change) => carriesValue(change, later));
    expect(confirmedAt).toBeGreaterThanOrEqual(0);
    expect(laterAt).toBeGreaterThan(confirmedAt);

    await advanceSettled(clock, fs, 100);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(later);
  });

  it("does not retry or broadcast a saveConfirmed whose write fails before rename", async () => {
    const dir = requireDirectory();
    const confirmed = pinnedOn(null, "confirmed-a");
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

    const result = await service.saveConfirmed(
      confirmPin("confirm-full", confirmed),
    );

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
    const confirmed = pinnedOn(ordinary, "confirmed-never");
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

    const result = await service.saveConfirmed(
      confirmPin("confirm-fail", confirmed),
    );

    expect(result.saved).toBe(false);
    expect(result.record.value).toEqual(ordinary);
    expect(fs.layoutWrites).toBe(2);
    await advanceSettled(clock, fs, 1_000);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      ordinary,
    );
    expect(await directoryHasText(dir, "confirmed-never")).toBe(false);
  });

  it("a failed read leaves the served record in place, and the retry lands the newer write", async () => {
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
    expect(await fileExists(join(dir, "import.json"))).toBe(false);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(first);

    failSync = true;
    let failRead = true;
    control.readFileError = (path) =>
      failRead && basename(path) === "layout.json" ? errno("EIO") : null;
    const written = await service.setItem({
      requestId: "ordinary-newer",
      id: layoutId,
      value: second,
    });
    await advanceSettled(clock, fs, 100);
    const served = await service.open({
      requestId: "served-after-failed-read",
      importReport: { kind: "failed" },
    });
    expect(served.records[LAYOUT_KEY]).toEqual(written.record);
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
    let failLedger = true;
    failingLedger.writeFileError = (path) =>
      failLedger && isStoreTemp(path, "import") ? errno("ENOSPC") : null;
    const blockedImport = start(dir, failingLedger);
    await blockedImport.service.load();
    const importChanges = listen(blockedImport.service);
    await expect(
      blockedImport.service.removeItem({
        requestId: "remove-ledger-fails",
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/retired keys/);
    expect(importChanges).toEqual([]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(original);
    const stillServed = await blockedImport.service.open({
      requestId: "still-served",
      importReport: { kind: "failed" },
    });
    expect(stillServed.records[LAYOUT_KEY].value).toEqual(stored);
    failLedger = false;
    await advanceSettled(blockedImport.clock, blockedImport.fs, 1_000);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);

    const restoredService = start(dir, new FsControl());
    await restoredService.service.load();
    await restoredService.service.setItem({
      requestId: "restore-after-delete",
      id: layoutId,
      value: stored,
    });
    await restoredService.service.flush();
    const restored = await readFile(join(dir, "layout.json"), "utf8");
    const unlinkControl = new FsControl();
    let failUnlink = true;
    unlinkControl.unlinkError = (path) =>
      failUnlink && basename(path) === "layout.json" ? errno("EIO") : null;
    const unlinkHarness = start(dir, unlinkControl);
    await unlinkHarness.service.load();
    const unlinkChanges = listen(unlinkHarness.service);
    await expect(
      unlinkHarness.service.removeItem({
        requestId: "remove-unlink-fails",
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/could not delete/);
    expect(nullRecordBroadcasts(unlinkChanges)).toEqual([
      {
        kind: "record",
        requestId: "remove-unlink-fails",
        id: layoutId,
        record: { value: null, revision: 1 },
      },
    ]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(restored);
    failUnlink = false;
    await advanceSettled(unlinkHarness.clock, unlinkHarness.fs, 1_000);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);

    const future: JsonValue = { state: { theme: "from-future" }, version: 4 };
    const bytes = await writeStore(dir, "layout", 2, future);
    const newer = start(dir, new FsControl());
    await newer.service.load();
    const removed = await newer.service.removeItem({
      requestId: "remove-newer",
      clearRevision: 0,
      id: layoutId,
    });
    expect(removed.removeLocalStorage).toBe(true);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(bytes);
    await expect(
      newer.service.setItem({
        requestId: "rewrite-newer",
        id: layoutId,
        value: themeRecord("should-not-replace"),
      }),
    ).rejects.toThrow(/cannot be saved this launch/);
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
      clearRevision: 0,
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

  it("retires a marked file missing from the ledger and leaves an unmarked file", async () => {
    const dir = requireDirectory();
    const marked = themeRecord("backfill");
    const unmarked = themeRecord("app-written");
    await writeMarkedStore(dir, "layout", 1, marked);
    await writeStore(dir, SEEN_KEY, 1, unmarked);
    const { service } = start(dir, new FsControl());
    await service.load();

    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(marked);
    expect(await fileImported(join(dir, "layout.json"))).toBe(true);
    const seen = await readEnvelope(join(dir, `${SEEN_KEY}.json`));
    expect(seen.body).toEqual(unmarked);
    expect(await fileImported(join(dir, `${SEEN_KEY}.json`))).toBe(false);
    const snapshot = await service.open({
      requestId: "open-backfill",
      importReport: { kind: "failed" },
    });
    expect(snapshot.retiredKeys).toEqual([LAYOUT_KEY]);
    expect(snapshot.records[LAYOUT_KEY].value).toEqual(marked);
    expect(snapshot.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(snapshot.records[SEEN_KEY].value).toEqual(unmarked);
    expect(snapshot.localStorageKeys).not.toContain(SEEN_KEY);
    expect(snapshot.retiredKeys).not.toContain(SEEN_KEY);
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
    expect(snapshot.records[LAYOUT_KEY]).toBeUndefined();
    expect(snapshot.records[SEEN_KEY]).toBeUndefined();
    expect(snapshot.localStorageKeys).toContain(LAYOUT_KEY);
    expect(snapshot.localStorageKeys).toContain(SEEN_KEY);
    expect(snapshot.retiredKeys).not.toContain(LAYOUT_KEY);
    expect(snapshot.retiredKeys).not.toContain(SEEN_KEY);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);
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
        clearRevision: 0,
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
      clearRevision: 0,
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
      clearRevision: 0,
      id: seenId,
      version: 1,
      markKey: "old",
      seenAt: 10,
    });
    const kept = await service.markSeen({
      requestId: "seen-mid",
      clearRevision: 0,
      id: seenId,
      version: 1,
      markKey: "mid",
      seenAt: 20,
    });
    const dropped = await service.markSeen({
      requestId: "seen-older",
      clearRevision: 0,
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
      clearRevision: 0,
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

  it("keeps a new seen mark that ties the oldest timestamp at the cap", async () => {
    const { service } = start(requireDirectory(), new FsControl());
    await service.load();
    await scanEmpty(service);
    await service.markSeen({
      requestId: "seen-tie-old",
      clearRevision: 0,
      id: seenId,
      version: 1,
      markKey: "old",
      seenAt: 10,
    });
    await service.markSeen({
      requestId: "seen-tie-mid",
      clearRevision: 0,
      id: seenId,
      version: 1,
      markKey: "mid",
      seenAt: 20,
    });
    const tied = await service.markSeen({
      requestId: "seen-tie-new",
      clearRevision: 0,
      id: seenId,
      version: 1,
      markKey: "tied",
      seenAt: 10,
    });
    expect(tied.record.value).toEqual({
      version: 1,
      state: { seen: { mid: 20, tied: 10 } },
    });
  });

  it("syncs the parent when it creates desktop-state, and not when the folder already exists", async () => {
    const parent = requireDirectory();
    const created = join(parent, "desktop-state");
    const creating = new FsControl();
    const createdParents: string[] = [];
    creating.syncDirectoryError = (path) => {
      if (path === parent) createdParents.push(path);
      return null;
    };
    const createdService = start(created, creating);
    await createdService.service.load();
    expect(createdParents).toEqual([parent]);

    const existing = new FsControl();
    const existingParents: string[] = [];
    existing.syncDirectoryError = (path) => {
      if (path === dirname(parent)) existingParents.push(path);
      return null;
    };
    const existingService = start(parent, existing);
    await existingService.service.load();
    await scanEmpty(existingService.service);
    await existingService.service.setItem({
      requestId: "existing-dir-write",
      id: layoutId,
      value: themeRecord("already-there"),
    });
    await advanceSettled(existingService.clock, existingService.fs, 100);
    expect(existingParents).toEqual([]);
    expect((await readEnvelope(join(parent, "layout.json"))).body).toEqual(
      themeRecord("already-there"),
    );
  });

  it("keeps an edit after an accepted clear's unlink fails", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const { service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    await service.setItem({
      requestId: "before-clear",
      id: layoutId,
      value: themeRecord("before"),
    });
    await service.flush();

    control.unlinkError = (path) =>
      basename(path) === "layout.json" ? errno("EIO") : null;
    await expect(
      service.clear({ requestId: "clear-before-edit" }),
    ).resolves.toMatchObject({ requestId: "clear-before-edit" });
    const edit = themeRecord("after");
    await service.setItem({
      requestId: "after-clear",
      id: layoutId,
      value: edit,
    });
    await service.flush();

    const fresh = start(dir, new FsControl());
    const opened = await fresh.service.open({
      requestId: "reopen-edited",
      importReport: { kind: "failed" },
    });
    expect(opened.records[LAYOUT_KEY].value).toEqual(edit);
  });

  it("clears a pick newer than the preceding clear across two restarts", async () => {
    const dir = requireDirectory();
    const first = start(dir, new FsControl());
    await first.service.load();
    await first.service.clear({ requestId: "first-clear" });
    await first.service.setItem({
      requestId: "between-clears",
      id: layoutId,
      value: themeRecord("between-clears"),
    });
    await first.service.flush();

    const control = new FsControl();
    control.unlinkError = (path) =>
      path.endsWith(".json") ? errno("EIO") : null;
    const second = start(dir, control);
    await second.service.load();
    second.service.onChange((change) => {
      if (change.kind === "cleared") {
        control.writeFileError = () => errno("EIO");
      }
    });
    const accepted = await second.service.clear({ requestId: "second-clear" });
    expect(accepted.requestId).toBe("second-clear");
    expect(await fileExists(join(dir, "layout.json"))).toBe(true);

    const fresh = start(dir, new FsControl());
    const opened = await fresh.service.open({
      requestId: "reopen-second-clear",
      importReport: { kind: "failed" },
    });
    expect(opened.records[LAYOUT_KEY].value).toBeNull();
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
  });

  it("tells no window a Clear until the Clear is proven on disk", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const { service, clock } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const value = themeRecord("before-unproven-clear");
    await service.setItem({ requestId: "seed-unproven", id: layoutId, value });
    await service.flush();
    let failLedgerSync = false;
    control.renameError = (_from, to) => {
      if (basename(to) === "import.json") failLedgerSync = true;
      return null;
    };
    control.syncDirectoryError = () => (failLedgerSync ? errno("EIO") : null);
    const clearing = service.clear({ requestId: "unproven-clear" });
    await service.flush();

    // A window opening now reads only the clears proven on disk: its
    // records, its revisions and the staging cutoff are from before this one.
    const opened = await service.open({
      requestId: "open-before-proof",
      importReport: { kind: "failed" },
    });
    expect(opened.clearRevision).toBe(0);
    expect(opened.records[LAYOUT_KEY]?.value).toEqual(value);
    expect(service.publishedClearRevision()).toBe(0);
    expect(service.stagingCutoffs()?.global).toBe(0);

    failLedgerSync = false;
    control.renameError = () => null;
    control.syncDirectoryError = () => null;
    for (let step = 0; step < 5; step += 1) {
      clock.advance(60_000);
      await service.flush();
    }
    const { revision } = await clearing;
    // Newer than every revision served before the proof, so no window has
    // seen it.
    expect(revision).toBeGreaterThan(opened.revision);
    const reopened = await service.open({
      requestId: "open-after-proof",
      importReport: { kind: "failed" },
    });
    expect(reopened.clearRevision).toBe(revision);
    expect(reopened.records[LAYOUT_KEY]?.value ?? null).toBeNull();
    expect(service.publishedClearRevision()).toBe(revision);
    expect(service.stagingCutoffs()?.global).toBeGreaterThan(0);
  });

  it("unlinks a record first written while a Clear awaited its proof, before the next launch", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const { service, clock } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    let failLedgerSync = false;
    control.renameError = (_from, to) => {
      if (basename(to) === "import.json") failLedgerSync = true;
      return null;
    };
    control.syncDirectoryError = () => (failLedgerSync ? errno("EIO") : null);
    const clearing = service.clear({ requestId: "clear-before-first-write" });
    await service.flush();
    await service.setItem({
      requestId: "first-write-before-proof",
      id: layoutId,
      value: themeRecord("written-before-proof"),
    });
    await service.flush();
    expect(await fileExists(join(dir, "layout.json"))).toBe(true);

    failLedgerSync = false;
    control.renameError = () => null;
    control.syncDirectoryError = () => null;
    for (let step = 0; step < 5; step += 1) {
      clock.advance(60_000);
      await service.flush();
    }
    await clearing;
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
  });

  it("leaves no set-aside copy of a cleared record after a restart between the Clear's proof and its cleanup", async () => {
    const dir = requireDirectory();
    await writeFile(join(dir, "layout.json"), "not a record");
    const control = new FsControl();
    let failLayoutRead = true;
    control.readFileError = (path) =>
      failLayoutRead && basename(path) === "layout.json" ? errno("EIO") : null;
    const { service, clock } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    let failLedgerSync = false;
    control.renameError = (_from, to) => {
      if (basename(to) === "import.json") failLedgerSync = true;
      return null;
    };
    control.syncDirectoryError = () => (failLedgerSync ? errno("EIO") : null);
    const clearing = service.clear({ requestId: "clear-over-unreadable" });
    await service.flush();
    // The record's read retry runs while the Clear awaits its proof, and
    // finds bytes it cannot read.
    failLayoutRead = false;
    clock.advance(60_000);
    await service.flush();
    expect(service.clearAwaitingProof()).toBe(true);

    // The proof lands; the cleanup's folder listing fails, and main stops.
    failLedgerSync = false;
    control.readdirError = () => errno("EIO");
    for (let step = 0; step < 5 && service.clearAwaitingProof(); step += 1) {
      clock.advance(60_000);
      await service.flush();
    }
    await clearing;

    const next = start(dir, new FsControl());
    await next.service.load();
    await next.service.flush();
    const left = (await readdir(dir)).filter((name) =>
      name.startsWith("layout"),
    );
    expect(left).toEqual([]);
  });

  it("unlinks a confirmed save first written while a Clear awaited its proof, before the next launch", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const { service, clock } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    // The syncs after the Clear's ledger rename fail; the confirmed save's
    // own sync, after its rename, succeeds before the proof's retry runs.
    let failSync = false;
    control.renameError = (_from, to) => {
      if (basename(to) === "import.json") failSync = true;
      if (basename(to) === "layout.json") failSync = false;
      return null;
    };
    control.syncDirectoryError = () => (failSync ? errno("EIO") : null);
    const clearing = service.clear({ requestId: "clear-before-confirmed" });
    const saved = await service.saveConfirmed(
      confirmPin(
        "confirmed-before-proof",
        pinnedOn(themeRecord("confirmed-before-proof"), "pin"),
      ),
    );
    expect(saved.saved).toBe(true);
    expect(service.clearAwaitingProof()).toBe(true);
    expect(await fileExists(join(dir, "layout.json"))).toBe(true);

    control.renameError = () => null;
    for (let step = 0; step < 5; step += 1) {
      clock.advance(60_000);
      await service.flush();
    }
    await clearing;
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
  });

  it("answers a Clear asked while another awaits its proof with its own proven revision", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const { service, clock } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const cleared: Array<{ requestId: string; revision: number }> = [];
    service.onChange((change) => {
      if (change.kind === "cleared") {
        cleared.push({
          requestId: change.requestId,
          revision: change.revision,
        });
      }
    });
    let failLedgerSync = false;
    control.renameError = (_from, to) => {
      if (basename(to) === "import.json") failLedgerSync = true;
      return null;
    };
    control.syncDirectoryError = () => (failLedgerSync ? errno("EIO") : null);
    const first = service.clear({ requestId: "first-clear" });
    await service.flush();
    const second = service.clear({ requestId: "second-clear" });
    await service.flush();
    expect(cleared).toEqual([]);

    failLedgerSync = false;
    control.renameError = () => null;
    control.syncDirectoryError = () => null;
    for (let step = 0; step < 5; step += 1) {
      clock.advance(60_000);
      await service.flush();
    }
    const firstDone = await first;
    const secondDone = await second;
    // Each reply authorizes one sweep: the second is a Clear of its own.
    expect(secondDone.revision).toBeGreaterThan(firstDone.revision);
    expect(cleared).toEqual([
      { requestId: "first-clear", revision: firstDone.revision },
      { requestId: "second-clear", revision: secondDone.revision },
    ]);
  });

  it("commits an account cutoff queued before a Clear's proof on top of the Clear", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const { service, clock } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    let failLedgerSync = false;
    control.renameError = (_from, to) => {
      if (basename(to) === "import.json") failLedgerSync = true;
      return null;
    };
    control.syncDirectoryError = () => (failLedgerSync ? errno("EIO") : null);
    const clearing = service.clear({ requestId: "clear-before-sign-out" });
    await service.flush();
    const accountId = "account-a";
    const retiring = service.retireAccount({
      requestId: "sign-out-before-proof",
      accountId,
      accepted: () => undefined,
    });

    failLedgerSync = false;
    control.renameError = () => null;
    control.syncDirectoryError = () => null;
    for (let step = 0; step < 5; step += 1) {
      clock.advance(60_000);
      await service.flush();
    }
    await clearing;
    await retiring;
    await service.flush();
    const ledger: unknown = JSON.parse(
      await readFile(join(dir, "import.json"), "utf8"),
    );
    expect(ledger).toMatchObject({
      recordCutoffs: {
        [`staging-account.${accountHash(accountId)}`]: expect.any(Number),
      },
    });
  });

  it.each(["rename", "sync"] as const)(
    "reopens the clear decision after a ledger %s failure",
    async (phase) => {
      const dir = requireDirectory();
      const control = new FsControl();
      const { service } = start(dir, control);
      await service.load();
      await scanEmpty(service);
      const value = themeRecord("before-clear-decision");
      await service.setItem({ requestId: "seed-clear", id: layoutId, value });
      await service.flush();

      const changes: DesktopStateChange[] = [];
      service.onChange((change) => changes.push(change));
      let failLedgerSync = false;
      control.renameError = (_from, to) => {
        if (basename(to) !== "import.json") return null;
        failLedgerSync = true;
        return phase === "rename" ? errno("EIO") : null;
      };
      control.syncDirectoryError = () => (failLedgerSync ? errno("EIO") : null);
      control.unlinkError = (path) =>
        path.endsWith(".json") ? errno("EIO") : null;
      const clearing = service.clear({ requestId: "faulted-clear" });
      if (phase === "rename") {
        await expect(clearing).rejects.toThrow(
          /could not save the retired keys/,
        );
      } else {
        // Accepted in main, not proven on disk: no reply yet.
        let replied = false;
        void clearing.then(
          () => {
            replied = true;
          },
          () => {
            replied = true;
          },
        );
        await service.flush();
        expect(replied).toBe(false);
      }
      // Nothing acts on a Clear before its proof.
      expect(changes.some((change) => change.kind === "cleared")).toBe(false);

      if (phase === "sync") {
        const bootFault = new FsControl();
        let unreadable = true;
        bootFault.readFileError = (path) =>
          unreadable && basename(path) === "import.json" ? errno("EIO") : null;
        const blocked = start(dir, bootFault);
        const snapshot = await blocked.service.open({
          requestId: "reopen-clear-with-unreadable-ledger",
          importReport: { kind: "failed" },
        });
        expect(snapshot.records[LAYOUT_KEY].value).toBeNull();
        expect(await fileExists(join(dir, "layout.json"))).toBe(true);
        unreadable = false;
        await blocked.service.flush();
      }

      const fresh = start(dir, new FsControl());
      const opened = await fresh.service.open({
        requestId: "reopen-clear-decision",
        importReport: { kind: "failed" },
      });
      expect(opened.records[LAYOUT_KEY].value).toEqual(
        phase === "sync" ? null : value,
      );
      expect(await fileExists(join(dir, "layout.json"))).toBe(
        phase === "rename",
      );
    },
  );

  it.each([
    "restore",
    "rollback-rename",
    "rollback-sync",
    "rollback-unlink",
  ] as const)(
    "answers a confirmed save by the live file after %s",
    async (phase) => {
      const dir = requireDirectory();
      const control = new FsControl();
      const { service } = start(dir, control);
      await service.load();
      await scanEmpty(service);
      const previous = themeRecord("previous");
      const hasPrevious = phase !== "rollback-unlink";
      const proposed = pinnedOn(hasPrevious ? previous : null, "proposed");
      let revision = 0;
      if (hasPrevious) {
        const before = await service.setItem({
          requestId: "seed-confirm",
          id: layoutId,
          value: previous,
        });
        revision = before.record.revision;
        await service.flush();
      }
      let recordRenames = 0;
      control.renameError = (_from, to) => {
        if (basename(to) !== "layout.json") return null;
        recordRenames += 1;
        return recordRenames === 2 && phase === "rollback-rename"
          ? errno("EIO")
          : null;
      };
      let failedSaveSync = false;
      control.syncDirectoryError = () => {
        if (recordRenames === 1 && !failedSaveSync) {
          failedSaveSync = true;
          return errno("EIO");
        }
        return recordRenames === 2 && phase === "rollback-sync"
          ? errno("EIO")
          : null;
      };
      control.unlinkError = (path) =>
        basename(path) === "layout.json" && phase === "rollback-unlink"
          ? errno("EIO")
          : null;

      const result = await service.saveConfirmed(
        confirmPin("faulted-confirm", proposed),
      );
      const saved = phase === "rollback-rename" || phase === "rollback-unlink";
      const expected = saved ? proposed : previous;
      const fresh = start(dir, new FsControl());
      const opened = await fresh.service.open({
        requestId: "reopen-confirm-decision",
        importReport: { kind: "failed" },
      });
      expect(opened.records[LAYOUT_KEY].value).toEqual(expected);
      expect(result.saved).toBe(saved);
      expect(result.record.value).toEqual(expected);
    },
  );

  it.each(["remove", "sign-out", "clear"] as const)(
    "uses the %s cutoff on an unlistable restart",
    async (scope) => {
      const dir = requireDirectory();
      const control = new FsControl();
      const { service } = start(dir, control);
      await service.load();
      const old = pinRecord("old-account");
      const other = pinRecord("other-account");
      for (const [accountId, value] of [
        ["account-a", old],
        ["account-b", other],
      ] as const) {
        await service.setItem({
          requestId: accountId,
          id: { key: PINS_KEY, accountId },
          value,
        });
      }
      await service.flush();
      control.unlinkError = (path) =>
        path.endsWith(".json") ? errno("EIO") : null;
      if (scope === "clear") {
        await expect(
          service.clear({ requestId: "clear-unlisted" }),
        ).resolves.toMatchObject({ requestId: "clear-unlisted" });
      } else if (scope === "remove") {
        await expect(
          service.removeItem({
            requestId: "remove-unlisted",
            clearRevision: 0,
            id: { key: PINS_KEY, accountId: "account-a" },
          }),
        ).rejects.toThrow(/could not delete/);
      } else {
        await service.retireAccount({
          requestId: "retire-unlisted",
          accountId: "account-a",
          accepted: () => undefined,
        });
        await service.flush();
      }

      const unlisted = new FsControl();
      unlisted.readdirError = () => errno("EACCES");
      unlisted.unlinkError = control.unlinkError;
      const fresh = start(dir, unlisted);
      expect(
        await shownPins(fresh.service, "reopen-a", "account-a"),
      ).toBeNull();
      expect(await shownPins(fresh.service, "reopen-b", "account-b")).toEqual(
        scope === "clear" ? null : other,
      );
      const accountFile = join(
        dir,
        `surface-host-selection.${accountHash("account-a")}.json`,
      );
      expect(await fileExists(accountFile)).toBe(true);
      const newPick = pinRecord("re-entered-account");
      await fresh.service.setItem({
        requestId: "account-re-entry",
        id: { key: PINS_KEY, accountId: "account-a" },
        value: newPick,
      });
      await fresh.service.flush();
      const reopened = start(dir, new FsControl());
      expect(
        await shownPins(reopened.service, "reopen-edited-a", "account-a"),
      ).toEqual(newPick);
    },
  );

  it.each(["stale", "later edit"] as const)(
    "retries a scoped cleanup after a startup read fault (%s)",
    async (live) => {
      const dir = requireDirectory();
      const control = new FsControl();
      const first = start(dir, control);
      const accountId = "account-a";
      const stem = `surface-host-selection.${accountHash(accountId)}.json`;
      await first.service.load();
      await first.service.setItem({
        requestId: "seed-scoped-cleanup",
        id: { key: PINS_KEY, accountId },
        value: pinRecord("stale"),
      });
      await first.service.flush();
      control.unlinkError = (path) =>
        basename(path) === stem ? errno("EIO") : null;
      await first.service.retireAccount({
        requestId: "retire-before-restart",
        accountId,
        accepted: () => undefined,
      });
      await first.service.flush();

      const boot = new FsControl();
      let unreadable = true;
      boot.readFileError = (path) =>
        unreadable && basename(path) === stem ? errno("EIO") : null;
      const recovered = start(dir, boot);
      await recovered.service.load();
      expect(
        await shownPins(recovered.service, "before-read-recovers", accountId),
      ).toBeNull();
      expect(await fileExists(join(dir, stem))).toBe(true);

      const later =
        live === "later edit" ? pinRecord("after-accepted-cutoff") : null;
      if (later !== null) {
        const editor = start(dir, new FsControl());
        await editor.service.load();
        await editor.service.setItem({
          requestId: "edit-after-cutoff",
          id: { key: PINS_KEY, accountId },
          value: later,
        });
        await editor.service.flush();
      }
      unreadable = false;
      await advanceSettled(recovered.clock, recovered.fs, 1_000);
      expect(await fileExists(join(dir, stem))).toBe(later !== null);
      expect(
        await shownPins(recovered.service, "after-recovery", accountId),
      ).toEqual(later);
      expect(
        await shownPins(
          start(dir, new FsControl()).service,
          "after-retry",
          accountId,
        ),
      ).toEqual(later);
    },
  );

  it.each(["before", "after"] as const)(
    "compares a listed newer-format file to the clear (%s)",
    async (when) => {
      const dir = requireDirectory();
      const writer = start(dir, new FsControl());
      const writeFile = writer.fs.writeFile;
      writer.fs.writeFile = async (path, data) => {
        const content = isLayoutTemp(path)
          ? data.replace('"formatVersion": 1', '"formatVersion": 2')
          : data;
        await writeFile(path, content);
      };
      await writer.service.load();
      await scanEmpty(writer.service);
      await writer.service.setItem({
        requestId: "newer-build-write",
        id: layoutId,
        value: themeRecord("newer-layout"),
      });
      await writer.service.flush();
      const path = join(dir, "layout.json");
      expect((await readEnvelope(path)).formatVersion).toBe(2);

      const control = new FsControl();
      const older = start(dir, control);
      await older.service.load();
      const clear = { requestId: "clear-from-older-build" };
      const newerPick = themeRecord("newer-edit-after-clear");
      if (when === "before") {
        await older.service.clear(clear);
      } else {
        control.unlinkError = (file) => (file === path ? errno("EIO") : null);
        await expect(older.service.clear(clear)).resolves.toMatchObject({
          requestId: clear.requestId,
        });
        const olderWrite = older.fs.writeFile;
        older.fs.writeFile = async (file, data) => {
          const content = isLayoutTemp(file)
            ? data.replace('"formatVersion": 1', '"formatVersion": 2')
            : data;
          await olderWrite(file, content);
        };
        await older.service.setItem({
          requestId: "newer-build-edit-after-clear",
          id: layoutId,
          value: newerPick,
        });
        await older.service.flush();
      }
      const fresh = start(dir, new FsControl());
      await fresh.service.load();
      if (when === "before") {
        expect(await fileExists(path)).toBe(false);
      } else {
        expect((await readEnvelope(path)).body).toEqual(newerPick);
      }
    },
  );

  it("keeps an unreadable preferences ledger from serving device or account records", async () => {
    const dir = requireDirectory();
    const first = start(dir, new FsControl());
    await first.service.load();
    await scanEmpty(first.service);
    const before = themeRecord("saved-device-theme");
    await first.service.setItem({
      requestId: "seed-device",
      id: layoutId,
      value: before,
    });
    const accountId = "account-a";
    await first.service.setItem({
      requestId: "seed-account",
      id: { key: PINS_KEY, accountId },
      value: pinRecord("saved-account"),
    });
    await first.service.flush();

    const control = new FsControl();
    control.readFileError = (path) =>
      basename(path) === "import.json" ? errno("EIO") : null;
    const blocked = new DesktopStateService({
      directory: dir,
      routes,
      fs: createTrackedFs(control),
      clock: new FakeClock(START_MS),
      logger: new RecordingLogger(),
    });
    const current = await blocked.open({
      requestId: "device-during-read-fault",
      importReport: { kind: "complete", values: {} },
    });
    expect(current.records[LAYOUT_KEY].value).toBeNull();
    expect(await shownPins(blocked, "hold-account", accountId)).toBeNull();
    const edited = pinnedOn(before, "picked-during-ledger-fault");
    const saved = await blocked.saveConfirmed(
      confirmPin("change-device-only", edited),
    );
    expect(saved.saved).toBe(false);

    const fresh = start(dir, new FsControl());
    expect(
      (
        await fresh.service.open({
          requestId: "device-reopen",
          importReport: { kind: "failed" },
        })
      ).records[LAYOUT_KEY].value,
    ).toEqual(before);
  });

  it("finishes a scoped cutoff against a newer-format leftover and leaves B alone", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const first = start(dir, control);
    await first.service.load();
    const a = "account-a";
    const b = "account-b";
    const aStem = `surface-host-selection.${accountHash(a)}`;
    const aFile = join(dir, `${aStem}.json`);
    const pinsB = pinRecord("keep-b");
    const writeFile = first.fs.writeFile;
    first.fs.writeFile = async (path, data) => {
      await writeFile(
        path,
        isStoreTemp(path, aStem)
          ? data.replace('"formatVersion": 1', '"formatVersion": 2')
          : data,
      );
    };
    for (const [accountId, value] of [
      [a, pinRecord("clear-a")],
      [b, pinsB],
    ] as const) {
      await first.service.setItem({
        requestId: "seed-scoped-newer",
        id: { key: PINS_KEY, accountId },
        value,
      });
    }
    await first.service.flush();
    expect((await readEnvelope(aFile)).formatVersion).toBe(2);
    control.unlinkError = (path) => (path === aFile ? errno("EIO") : null);
    await first.service.retireAccount({
      requestId: "sign-out-a",
      accountId: a,
      accepted: () => undefined,
    });
    await first.service.flush();

    const fresh = start(dir, new FsControl());
    expect(await shownPins(fresh.service, "reopen-a", a)).toBeNull();
    expect(await fileExists(aFile)).toBe(false);
    expect(await shownPins(fresh.service, "reopen-b", b)).toEqual(pinsB);
  });

  it("holds reads and member edits until the ledger cutoff can be reconciled", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const first = start(dir, control);
    await first.service.load();
    const cleared = await first.service.clear({
      requestId: "clear-before-hold",
    });
    await first.service.markSeen({
      requestId: "before-hold",
      clearRevision: cleared.revision,
      id: seenId,
      version: 1,
      markKey: "before",
      seenAt: START_MS,
    });
    await first.service.flush();

    let unreadable = true;
    control.readFileError = (path) =>
      unreadable && basename(path) === "import.json" ? errno("EIO") : null;
    const blocked = start(dir, control);
    await blocked.service.load();
    const held = await blocked.service.open({
      requestId: "held-open",
      importReport: { kind: "complete", values: {} },
    });
    expect(held.records[SEEN_KEY].value).toBeNull();
    expect(held.localStorageKeys).toEqual([]);
    await blocked.service.markSeen({
      requestId: "held-edit",
      clearRevision: 0,
      id: seenId,
      version: 1,
      markKey: "after",
      seenAt: START_MS + 1,
    });
    await blocked.service.flush();
    expect((await readEnvelope(join(dir, `${SEEN_KEY}.json`))).body).toEqual({
      version: 1,
      state: { seen: { before: START_MS } },
    });
    for (const delay of [1_000, 5_000, 30_000]) {
      await advanceSettled(blocked.clock, blocked.fs, delay);
    }
    const stillHeld = await blocked.service.open({
      requestId: "read-after-third-ledger-retry",
      importReport: { kind: "failed" },
    });
    expect(stillHeld.records[SEEN_KEY].value).toBeNull();

    const readingLastRecord = Promise.withResolvers<void>();
    const finishRead = Promise.withResolvers<void>();
    const read = blocked.fs.readFile;
    blocked.fs.readFile = async (path) => {
      if (basename(path) === `${CLEARS_KEY}.json`) {
        readingLastRecord.resolve();
        await finishRead.promise;
      }
      return read(path);
    };
    unreadable = false;
    blocked.clock.advance(30_000);
    await readingLastRecord.promise;
    const duringRecovery = await blocked.service.open({
      requestId: "open-during-recovery",
      importReport: { kind: "failed" },
    });
    finishRead.resolve();
    await blocked.service.flush();

    const reopened = start(dir, new FsControl());
    const snapshot = await reopened.service.open({
      requestId: "recovered-hold",
      importReport: { kind: "failed" },
    });
    expect(duringRecovery.records[SEEN_KEY].value).toBeNull();
    expect(duringRecovery.localStorageKeys).toEqual([]);
    expect(snapshot.records[SEEN_KEY].value).toEqual({
      version: 1,
      state: { seen: { before: START_MS, after: START_MS + 1 } },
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
    const confirmed = pinnedOn(null, "confirmed-theme");
    const ordinary = themeRecord("ordinary-seen");
    await service.setItem({
      requestId: "other-store",
      id: seenId,
      value: ordinary,
    });
    const saving = service.saveConfirmed(confirmPin("confirm-held", confirmed));
    const held = await hold.wait();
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

  it("drains blocked account retirements when clear recovers the ledger", async () => {
    const dir = requireDirectory();
    await writeStore(dir, "import", 1, []);
    const control = new FsControl();
    let failLedgerRead = true;
    control.readFileError = (path) =>
      failLedgerRead && basename(path) === "import.json" ? errno("EIO") : null;
    const { service } = start(dir, control);
    await service.load();

    let accepted = false;
    const accountId = "account-a";
    await service.retireAccount({
      requestId: "retire-account-before-clear-recovery",
      accountId,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);

    failLedgerRead = false;
    await service.clear({ requestId: "clear-recovers-pending-retirement" });
    expect(service.unsavedStores()).toEqual([]);
    expect(await retiredKeys(dir)).toContain(
      `${PINS_KEY}@${accountHash(accountId)}`,
    );
    const ledgerBytes = await readFile(join(dir, "import.json"), "utf8");
    await service.flush();
    expect(await readFile(join(dir, "import.json"), "utf8")).toBe(ledgerBytes);
  });

  it("removeItem and clear reject when the import ledger is blocked, and removeItem rejects when the folder sync fails after unlink", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("kept-blocked");
    const layoutBytes = await writeMarkedStore(dir, "layout", 1, stored);
    const newerLedger = await writeStore(dir, "import", 2, []);
    const newer = start(dir, new FsControl());
    await newer.service.load();
    const servedBeforeClear = await newer.service.open({
      requestId: "before-clear-newer-ledger",
      importReport: { kind: "failed" },
    });
    expect(servedBeforeClear.records[LAYOUT_KEY].value).toBeNull();
    const newerChanges = listen(newer.service);
    await expect(
      newer.service.clear({ requestId: "clear-newer-ledger" }),
    ).rejects.toThrow(/not cleared/);
    expect(newerChanges).toEqual([]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(layoutBytes);
    expect(await readFile(join(dir, "import.json"), "utf8")).toBe(newerLedger);
    const servedAfterClear = await newer.service.open({
      requestId: "after-clear-newer-ledger",
      importReport: { kind: "failed" },
    });
    expect(servedAfterClear.records[LAYOUT_KEY]).toEqual(
      servedBeforeClear.records[LAYOUT_KEY],
    );
    expect(servedAfterClear.retiredKeys).toEqual(servedBeforeClear.retiredKeys);
    await expect(
      newer.service.removeItem({
        requestId: "remove-newer-ledger",
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/cannot save retired keys/);
    expect(newerChanges).toEqual([]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(layoutBytes);
    const servedNewer = await newer.service.open({
      requestId: "served-newer-ledger",
      importReport: { kind: "failed" },
    });
    expect(servedNewer.records[LAYOUT_KEY].value).toBeNull();
    expect(servedNewer.retiredKeys).not.toContain(LAYOUT_KEY);
    expect((await readEnvelope(join(dir, "import.json"))).formatVersion).toBe(
      2,
    );

    const blockedLayout = await writeMarkedStore(dir, "layout", 1, stored);
    const blockedLedger = await readFile(join(dir, "import.json"), "utf8");
    const unreadableLedger = new FsControl();
    unreadableLedger.readFileError = (path) =>
      basename(path) === "import.json" ? errno("EIO") : null;
    const unreadable = start(dir, unreadableLedger);
    await unreadable.service.load();
    const servedBeforeUnreadableClear = await unreadable.service.open({
      requestId: "before-clear-unreadable-ledger",
      importReport: { kind: "failed" },
    });
    expect(servedBeforeUnreadableClear.records[LAYOUT_KEY].value).toBeNull();
    const unreadableChanges = listen(unreadable.service);
    await expect(
      unreadable.service.clear({ requestId: "clear-unreadable-ledger" }),
    ).rejects.toThrow(/not cleared/);
    expect(unreadableChanges).toEqual([]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(
      blockedLayout,
    );
    expect(await readFile(join(dir, "import.json"), "utf8")).toBe(
      blockedLedger,
    );
    const servedAfterUnreadableClear = await unreadable.service.open({
      requestId: "after-clear-unreadable-ledger",
      importReport: { kind: "failed" },
    });
    expect(servedAfterUnreadableClear.records[LAYOUT_KEY]).toEqual(
      servedBeforeUnreadableClear.records[LAYOUT_KEY],
    );
    await expect(
      unreadable.service.removeItem({
        requestId: "remove-unreadable-ledger",
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/cannot save retired keys/);
    expect(unreadableChanges).toEqual([]);
    expect(await readFile(join(dir, "layout.json"), "utf8")).toBe(
      blockedLayout,
    );
    const servedUnreadable = await unreadable.service.open({
      requestId: "served-unreadable-ledger",
      importReport: { kind: "failed" },
    });
    expect(servedUnreadable.records[LAYOUT_KEY].value).toBeNull();
    expect((await readEnvelope(join(dir, "import.json"))).formatVersion).toBe(
      2,
    );

    await writeStore(dir, "layout", 1, stored);
    await writeStore(dir, "import", 1, [LAYOUT_KEY]);
    const syncControl = new FsControl();
    let syncs = 0;
    let successfulSyncs = 0;
    syncControl.syncDirectoryError = () => {
      syncs += 1;
      // The cutoff syncs first. The unlink's own sync is next.
      if (syncs === 2) return errno("EIO");
      successfulSyncs += 1;
      return null;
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
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/could not delete/);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(nullRecordBroadcasts(syncChanges)).toEqual([
      {
        kind: "record",
        requestId: "remove-sync-after-unlink",
        id: layoutId,
        record: { value: null, revision: 1 },
      },
    ]);
    const stillServed = await syncing.service.open({
      requestId: "served-after-unsynced-unlink",
      importReport: { kind: "failed" },
    });
    expect(stillServed.records[LAYOUT_KEY].value).toBeNull();
    expect(stillServed.records[LAYOUT_KEY].revision).toBeGreaterThan(
      beforeRemove.records[LAYOUT_KEY].revision,
    );
    const syncsBeforeRetry = successfulSyncs;
    await advanceSettled(syncing.clock, syncing.fs, 1_000);
    expect(successfulSyncs).toBeGreaterThan(syncsBeforeRetry);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, "kept-blocked")).toBe(false);
    const afterRetry = await syncing.service.open({
      requestId: "served-after-delete-retry",
      importReport: { kind: "failed" },
    });
    expect(afterRetry.records[LAYOUT_KEY].value).toBeNull();
  });

  it("clear succeeds when an unlink fails and retries the remaining file", async () => {
    const dir = requireDirectory();
    const layoutValue = themeRecord("layout-before-clear");
    const seenValue = themeRecord("seen-before-clear");
    await writeStore(dir, "layout", 1, layoutValue);
    const seenBytes = await writeStore(dir, SEEN_KEY, 1, seenValue);
    const control = new FsControl();
    let failSeenUnlink = true;
    let seenWrites = 0;
    control.unlinkError = (path) =>
      failSeenUnlink && basename(path) === `${SEEN_KEY}.json`
        ? errno("EIO")
        : null;
    control.writeFileError = (path) => {
      if (isStoreTemp(path, SEEN_KEY)) seenWrites += 1;
      return null;
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const changes = listen(service);

    await expect(
      service.clear({ requestId: "clear-seen-unlink-fails" }),
    ).resolves.toMatchObject({ requestId: "clear-seen-unlink-fails" });

    expect(changes.some((change) => change.kind === "cleared")).toBe(true);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await readFile(join(dir, `${SEEN_KEY}.json`), "utf8")).toBe(
      seenBytes,
    );
    const during = await service.open({
      requestId: "during-owed-clear",
      importReport: { kind: "failed" },
    });
    expect(during.records[LAYOUT_KEY].value).toBeNull();
    expect(during.records[SEEN_KEY].value).toBeNull();
    failSeenUnlink = false;
    await advanceSettled(clock, fs, 1_000);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, `${SEEN_KEY}.json`))).toBe(false);
    expect(await directoryHasText(dir, "layout-before-clear")).toBe(false);
    expect(await directoryHasText(dir, "seen-before-clear")).toBe(false);
    expect(seenWrites).toBe(0);
  });

  it("warns once per folder-sync failure streak, and a refused confirmed save does not say it will retry", async () => {
    const dir = requireDirectory();
    const ordinary = themeRecord("ordinary-sync");
    const confirmed = pinnedOn(ordinary, "confirmed-sync");
    const control = new FsControl();
    let phase: "streak" | "confirm" = "streak";
    let confirmSyncs = 0;
    control.syncDirectoryError = () => {
      if (phase === "streak") return errno("EIO");
      confirmSyncs += 1;
      if (confirmSyncs === 1) return errno("EIO");
      return null;
    };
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

    const changes = listen(service);
    phase = "confirm";
    const result = await service.saveConfirmed(
      confirmPin("confirm-during-streak", confirmed),
    );
    expect(result.saved).toBe(false);
    expect(result.record.value).toEqual(ordinary);
    expect(changes.some((change) => carriesValue(change, confirmed))).toBe(
      false,
    );
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      ordinary,
    );
    const writes = fs.layoutWrites;
    expect(writes).toBe(6);
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(fs.layoutWrites).toBe(writes + 1);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      ordinary,
    );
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
    ).rejects.toThrow(/takes only a persist record/);
    await expect(
      scanning.service.setItem({
        requestId: "reject-missing-version",
        id: layoutId,
        value: { state: { theme: "no-version" } },
      }),
    ).rejects.toThrow(/takes only a persist record/);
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
    expect(snapshot.records[LAYOUT_KEY]).toBeUndefined();
    expect(snapshot.records[SEEN_KEY]).toBeUndefined();
    expect(snapshot.localStorageKeys).toContain(LAYOUT_KEY);
    expect(snapshot.localStorageKeys).toContain(SEEN_KEY);
    expect(snapshot.retiredKeys).not.toContain(LAYOUT_KEY);
    expect(snapshot.retiredKeys).not.toContain(SEEN_KEY);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);
  });

  it("imports, saves and loads an object route's record that has no persist state", async () => {
    const dir = requireDirectory();
    const themeRoutes = [...routes, themeLibraryRoute];
    const scanned = themeLibrary("dusk");
    const scanning = startWithRoutes(dir, new FsControl(), themeRoutes);
    await scanning.service.load();
    const imported = await scanning.service.open({
      requestId: "import-theme-library",
      importReport: {
        kind: "complete",
        values: { [THEME_LIBRARY_KEY]: JSON.stringify(scanned) },
      },
    });
    expect(imported.records[THEME_LIBRARY_KEY].value).toEqual(scanned);
    expect(imported.retiredKeys).toContain(THEME_LIBRARY_KEY);
    expect((await readEnvelope(join(dir, "theme-library.json"))).body).toEqual(
      scanned,
    );

    // A library the theme schema cannot read takes only the reset.
    const saved = await scanning.service.saveConfirmed({
      requestId: "save-theme-library",
      id: themeLibraryId,
      operation: { kind: "theme-reset" },
      version: 0,
      clearRevision: 0,
    });
    expect(saved.saved).toBe(true);
    const chosen = saved.record.value;
    expect(chosen).toMatchObject({ version: 2, themes: [] });
    expect((await readEnvelope(join(dir, "theme-library.json"))).body).toEqual(
      chosen,
    );

    const loading = startWithRoutes(dir, new FsControl(), themeRoutes);
    await loading.service.load();
    const loaded = await loading.service.open({
      requestId: "load-theme-library",
      importReport: { kind: "failed" },
    });
    expect(loaded.records[THEME_LIBRARY_KEY].value).toEqual(chosen);
    expect(warningsFor(loading.logger, THEME_LIBRARY_KEY)).toEqual([]);
    expect(
      (await readdir(dir)).filter((name) => name.includes(".unreadable-")),
    ).toEqual([]);
  });

  it("refuses a route with members that is not a persist record", () => {
    expect(() =>
      startWithRoutes(requireDirectory(), new FsControl(), [
        {
          key: SEEN_KEY,
          file: "team-host-disclosure-seen",
          scope: "device",
          record: "object",
          members: { kind: "seen", cap: 2 },
        },
      ]),
    ).toThrow(/must be a persist record/);
  });

  it("a rejected delete is carried to completion by retry and stays gone across a restart", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("bring-back");
    await writeStore(dir, "layout", 1, stored);
    const control = new FsControl();
    let failUnlink = true;
    control.unlinkError = (path) =>
      failUnlink && basename(path) === "layout.json" ? errno("EIO") : null;
    const first = start(dir, control);
    await first.service.load();
    await expect(
      first.service.removeItem({
        requestId: "remove-rejects",
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/could not delete/);
    const during = await first.service.open({
      requestId: "during-rejected-delete",
      importReport: { kind: "failed" },
    });
    expect(during.records[LAYOUT_KEY].value).toBeNull();
    expect(await fileExists(join(dir, "layout.json"))).toBe(true);

    failUnlink = false;
    await advanceSettled(first.clock, first.fs, 1_000);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, "bring-back")).toBe(false);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);

    const second = start(dir, new FsControl());
    await second.service.load();
    const reopened = await second.service.open({
      requestId: "reopen-after-delete",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(stored) },
      },
    });
    expect(reopened.records[LAYOUT_KEY].value).toBeNull();
    expect(reopened.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, "bring-back")).toBe(false);
  });

  it("an accepted clear is carried to completion by retry and stays gone across a restart", async () => {
    const dir = requireDirectory();
    const layoutValue = themeRecord("clear-layout");
    const seenValue = themeRecord("clear-seen");
    await writeStore(dir, "layout", 1, layoutValue);
    await writeStore(dir, SEEN_KEY, 1, seenValue);
    const control = new FsControl();
    let failUnlink = true;
    control.unlinkError = (path) =>
      failUnlink && basename(path) === `${SEEN_KEY}.json` ? errno("EIO") : null;
    const first = start(dir, control);
    await first.service.load();
    await expect(
      first.service.clear({ requestId: "clear-owes-unlink" }),
    ).resolves.toMatchObject({ requestId: "clear-owes-unlink" });
    const during = await first.service.open({
      requestId: "during-clear-retry",
      importReport: { kind: "failed" },
    });
    expect(during.records[LAYOUT_KEY].value).toBeNull();
    expect(during.records[SEEN_KEY].value).toBeNull();
    expect(during.localStorageKeys).toEqual([]);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, `${SEEN_KEY}.json`))).toBe(true);

    failUnlink = false;
    await advanceSettled(first.clock, first.fs, 1_000);
    expect(await fileExists(join(dir, `${SEEN_KEY}.json`))).toBe(false);
    expect(await directoryHasText(dir, "clear-layout")).toBe(false);
    expect(await directoryHasText(dir, "clear-seen")).toBe(false);

    const second = start(dir, new FsControl());
    await second.service.load();
    const reopened = await second.service.open({
      requestId: "reopen-after-clear",
      importReport: {
        kind: "complete",
        values: {
          [LAYOUT_KEY]: JSON.stringify(layoutValue),
          [SEEN_KEY]: JSON.stringify(seenValue),
        },
      },
    });
    expect(reopened.records[LAYOUT_KEY].value).toBeNull();
    expect(reopened.records[SEEN_KEY].value).toBeNull();
    expect(reopened.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(reopened.localStorageKeys).not.toContain(SEEN_KEY);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, `${SEEN_KEY}.json`))).toBe(false);
  });

  it("a refused confirmed save reports the live file and preserves an earlier batched edit", async () => {
    const dir = requireDirectory();
    const earlier = themeRecord("value-a");
    const confirmed = pinnedOn(earlier, "value-b");
    const control = new FsControl();
    const sync = failArmedSync(control, 1);
    const { service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const written = await service.setItem({
      requestId: "value-a",
      id: layoutId,
      value: earlier,
    });
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    sync.arm();

    const result = await service.saveConfirmed(
      confirmPin("uncertain-b", confirmed),
    );
    expect(sync.consumed()).toBe(true);
    expect(result.saved).toBe(false);
    expect(result.record.value).toBeNull();
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);

    await service.flush();
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      earlier,
    );
    const served = await service.open({
      requestId: "served-after-flush",
      importReport: { kind: "failed" },
    });
    expect(served.records[LAYOUT_KEY].value).toEqual(earlier);
    expect(await directoryHasText(dir, "value-b")).toBe(false);
  });

  it("after a remove completes, a batch timer, a retry and a flush leave the file gone", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const { clock, logger, fs, service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    const batchValue = themeRecord("batch-value");
    await service.setItem({
      requestId: "batch-before-remove",
      id: layoutId,
      value: batchValue,
    });
    await service.removeItem({
      requestId: "remove-before-batch",
      clearRevision: 0,
      id: layoutId,
    });
    const writesAfterRemove = fs.layoutWrites;
    await advanceSettled(clock, fs, 100);
    expect(fs.layoutWrites).toBe(writesAfterRemove);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, "batch-value")).toBe(false);

    let failWrite = true;
    control.writeFileError = (path) =>
      failWrite && isLayoutTemp(path) ? errno("ENOSPC") : null;
    const retryValue = themeRecord("retry-value");
    await service.setItem({
      requestId: "retry-before-remove",
      id: layoutId,
      value: retryValue,
    });
    await advanceForWarn(clock, fs, logger, 100);
    failWrite = false;
    await service.removeItem({
      requestId: "remove-before-retry",
      clearRevision: 0,
      id: layoutId,
    });
    await service.flush();
    await advanceSettled(clock, fs, 1_000);
    await advanceSettled(clock, fs, 5_000);
    await advanceSettled(clock, fs, 30_000);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, "batch-value")).toBe(false);
    expect(await directoryHasText(dir, "retry-value")).toBe(false);
  });

  it("a listener that throws during a confirmed save leaves the next confirm working", async () => {
    const dir = requireDirectory();
    const firstValue = pinnedOn(null, "first-confirm");
    const secondValue = pinnedOn(firstValue, "second-confirm");
    const { logger, service } = start(dir, new FsControl());
    await service.load();
    await scanEmpty(service);
    service.onChange(() => {
      throw new Error("listener blew up");
    });

    const firstPromise = service.saveConfirmed(
      confirmPin("confirm-throw", firstValue),
    );
    await expect(firstPromise).resolves.toMatchObject({
      saved: true,
      record: { value: firstValue },
    });
    const first = await firstPromise;
    expect(
      logger.records.some(
        (record) =>
          record.level === "error" &&
          record.message.includes("change listener"),
      ),
    ).toBe(true);

    const second = await service.saveConfirmed(
      confirmPin("confirm-next", secondValue),
    );
    expect(second.saved).toBe(true);
    expect(second.record.revision).toBeGreaterThan(first.record.revision);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      secondValue,
    );
  });

  it("open during a held clear answers from the cleared records, and the scan does not reseed them", async () => {
    const dir = requireDirectory();
    await writeStore(dir, "layout", 1, themeRecord("before-held-clear"));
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
    const clearing = service.clear({ requestId: "held-clear" });
    const held = await hold.wait();
    const opened = service.open({
      requestId: "open-during-clear",
      importReport: {
        kind: "complete",
        values: {
          [LAYOUT_KEY]: JSON.stringify(themeRecord("reseed-layout")),
          [SEEN_KEY]: JSON.stringify(themeRecord("reseed-seen")),
          [CLEARS_KEY]: JSON.stringify(themeRecord("reseed-clears")),
        },
      },
    });
    await Promise.resolve();
    clock.advance(2_000);
    const snapshot = await opened;
    expect(snapshot.records[LAYOUT_KEY].value).toBeNull();
    expect(snapshot.records[SEEN_KEY].value).toBeNull();
    expect(snapshot.records[CLEARS_KEY].value).toBeNull();
    expect(snapshot.localStorageKeys).toEqual([]);
    expect(await directoryHasText(dir, "reseed-layout")).toBe(false);

    held.finish(null);
    await clearing;
    await fs.settled();
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, `${SEEN_KEY}.json`))).toBe(false);
    expect(await fileExists(join(dir, `${CLEARS_KEY}.json`))).toBe(false);
    expect(await directoryHasText(dir, "reseed-layout")).toBe(false);
    expect(await directoryHasText(dir, "reseed-seen")).toBe(false);
    expect(await directoryHasText(dir, "reseed-clears")).toBe(false);
  });

  it("removeItem retires a key that is served only from Local Storage", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("from-local");
    const { service } = start(dir, new FsControl());
    await service.load();
    const before = await service.open({
      requestId: "before-remove-local",
      importReport: { kind: "failed" },
    });
    expect(before.localStorageKeys).toContain(LAYOUT_KEY);
    const changes = listen(service);

    const removing = service.removeItem({
      requestId: "remove-local-only",
      clearRevision: 0,
      id: layoutId,
    });
    await expect(removing).resolves.toMatchObject({
      removeLocalStorage: true,
      record: { value: null },
    });
    const removed = await removing;
    expect(nullRecordBroadcasts(changes)).toEqual([
      {
        kind: "record",
        requestId: "remove-local-only",
        id: layoutId,
        record: removed.record,
      },
    ]);
    expect(await retiredKeys(dir)).toEqual([LAYOUT_KEY]);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    const after = await service.open({
      requestId: "after-remove-local",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(stored) },
      },
    });
    expect(after.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(after.records[LAYOUT_KEY].value).toBeNull();
    expect(await directoryHasText(dir, "from-local")).toBe(false);
  });

  it("clear refuses while the import ledger stays unreadable, imports the local value once it can be read, and proceeds when a re-read succeeds", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("only-local");
    const ledgerBytes = await writeStore(dir, "import", 1, []);
    const blocked = new FsControl();
    blocked.readFileError = (path) =>
      basename(path) === "import.json" ? errno("EIO") : null;
    const first = start(dir, blocked);
    await first.service.load();
    const before = await first.service.open({
      requestId: "before-refused-clear",
      importReport: { kind: "failed" },
    });
    expect(before.localStorageKeys).toEqual([]);
    expect(before.records[LAYOUT_KEY].value).toBeNull();
    expect(before.retiredKeys).not.toContain(LAYOUT_KEY);
    const changes = listen(first.service);

    await expect(
      first.service.clear({ requestId: "clear-still-unreadable" }),
    ).rejects.toThrow(/not cleared/);

    expect(changes).toEqual([]);
    expect((await readdir(dir)).toSorted()).toEqual(["import.json"]);
    expect(await readFile(join(dir, "import.json"), "utf8")).toBe(ledgerBytes);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    const after = await first.service.open({
      requestId: "after-refused-clear",
      importReport: { kind: "failed" },
    });
    expect(after.localStorageKeys).toEqual([]);
    expect(after.records[LAYOUT_KEY].value).toBeNull();
    expect(after.retiredKeys).toEqual(before.retiredKeys);
    expect(after.revision).toBe(before.revision);

    const second = start(dir, new FsControl());
    await second.service.load();
    const imported = await second.service.open({
      requestId: "import-after-refused-clear",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(stored) },
      },
    });
    expect(imported.records[LAYOUT_KEY].value).toEqual(stored);
    expect(imported.retiredKeys).toEqual([LAYOUT_KEY]);
    expect(imported.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(second.fs.layoutWrites).toBe(1);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(stored);
    const importedAgain = await second.service.open({
      requestId: "import-after-refused-clear-again",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(stored) },
      },
    });
    expect(importedAgain.records[LAYOUT_KEY].value).toEqual(stored);
    expect(second.fs.layoutWrites).toBe(1);

    const layoutBytes = await writeStore(
      dir,
      "layout",
      1,
      themeRecord("reread-clear"),
    );
    await writeStore(dir, "import", 1, []);
    const reread = new FsControl();
    let ledgerUnreadable = true;
    reread.readFileError = (path) =>
      ledgerUnreadable && basename(path) === "import.json"
        ? errno("EIO")
        : null;
    const third = start(dir, reread);
    await third.service.load();
    ledgerUnreadable = false;
    const rereadChanges = listen(third.service);
    await expect(
      third.service.clear({ requestId: "clear-reread" }),
    ).resolves.toEqual({ requestId: "clear-reread", revision: 1 });
    expect(rereadChanges).toEqual([
      { kind: "cleared", requestId: "clear-reread", revision: 1 },
      {
        kind: "retired",
        keys: [LAYOUT_KEY, CLEARS_KEY, SEEN_KEY].toSorted(),
      },
    ]);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, layoutBytes)).toBe(false);
    expect(await directoryHasText(dir, "reread-clear")).toBe(false);
    expect(await retiredKeys(dir)).toEqual(
      [LAYOUT_KEY, CLEARS_KEY, `${PINS_KEY}@*`, SEEN_KEY].toSorted(),
    );
  });

  it("an owed clear deletes an undiscovered bucket file and a restart serves nothing for that bucket", async () => {
    const dir = requireDirectory();
    const accountId = "acct-held";
    const bucketName = `surface-host-selection.${accountHash(accountId)}.json`;
    const oldPins = pinRecord("host-old");
    await writeStore(dir, bucketName.slice(0, -".json".length), 1, oldPins);
    const control = new FsControl();
    let listings = 0;
    control.readdirError = () => {
      listings += 1;
      if (listings === 1) return errno("EIO");
      return null;
    };
    let failUnlink = true;
    let bucketUnlinks = 0;
    control.unlinkError = (path) => {
      if (basename(path) !== bucketName) return null;
      if (failUnlink) return errno("EIO");
      bucketUnlinks += 1;
      return null;
    };
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const changes = listen(service);
    await expect(
      service.clear({ requestId: "clear-undiscovered-bucket" }),
    ).resolves.toMatchObject({ requestId: "clear-undiscovered-bucket" });
    expect(changes.some((change) => change.kind === "cleared")).toBe(true);
    expect(listings).toBeGreaterThanOrEqual(2);
    expect((await readEnvelope(join(dir, bucketName))).body).toEqual(oldPins);

    const id: DesktopStateRecordId = { key: PINS_KEY, accountId };
    await service.setPins({
      requestId: "later-bucket-edit",
      clearRevision: 0,
      id,
      version: 3,
      changes: [{ surfaceKey: "composer", hostId: "host-new" }],
    });
    expect((await readEnvelope(join(dir, bucketName))).body).toEqual(oldPins);
    const stray = "appeared-after-the-list\n";
    await writeFile(join(dir, "stray.json"), stray);

    failUnlink = false;
    await advanceSettled(clock, fs, 1_000);
    expect(bucketUnlinks).toBe(1);
    expect(await fileExists(join(dir, bucketName))).toBe(false);
    expect(await directoryHasText(dir, "host-old")).toBe(false);
    expect(await directoryHasText(dir, "host-new")).toBe(false);
    expect(await readFile(join(dir, "stray.json"), "utf8")).toBe(stray);

    await advanceSettled(clock, fs, 1_000);
    expect(bucketUnlinks).toBe(1);
    expect(await fileExists(join(dir, bucketName))).toBe(false);
    expect(await directoryHasText(dir, "host-old")).toBe(false);
    expect(await directoryHasText(dir, "host-new")).toBe(false);
    expect(await readFile(join(dir, "stray.json"), "utf8")).toBe(stray);

    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    expect(await fileExists(join(dir, bucketName))).toBe(false);
    expect(await directoryHasText(dir, "host-old")).toBe(false);
    expect(await directoryHasText(dir, "host-new")).toBe(false);
    const served = await restarted.service.setPins({
      requestId: "served-after-restart",
      clearRevision: 0,
      id,
      version: 3,
      changes: [{ surfaceKey: "terminal", hostId: "host-other" }],
    });
    expect(served.record).toEqual({
      value: {
        version: 3,
        state: { selections: { terminal: "host-other" } },
      },
      revision: 1,
    });
    expect(await readFile(join(dir, "stray.json"), "utf8")).toBe(stray);
  });

  it("a failed import report waits for an in-flight import and answers at once when none is in flight", async () => {
    const dir = requireDirectory();
    const value = themeRecord("imported-while-open");
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, "import"));
    const { clock, fs, service } = start(dir, control);
    await service.load();

    const first = service.open({
      requestId: "complete-scan",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(value) },
      },
    });
    const held = await hold.wait();
    let failedReady = false;
    const second = service
      .open({
        requestId: "failed-behind-import",
        importReport: { kind: "failed" },
      })
      .then((snapshot) => {
        failedReady = true;
        return snapshot;
      });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(failedReady).toBe(false);
    expect(clock.now()).toBe(START_MS);

    held.finish(null);
    await fs.settled();
    expect(failedReady).toBe(true);
    const behind = await second;
    await first;
    expect(behind.retiredKeys).toContain(LAYOUT_KEY);
    expect(clock.now()).toBe(START_MS);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(value);

    let idleReady = false;
    const idle = service
      .open({
        requestId: "failed-idle",
        importReport: { kind: "failed" },
      })
      .then((snapshot) => {
        idleReady = true;
        return snapshot;
      });
    await fs.settled();
    expect(idleReady).toBe(true);
    expect(clock.now()).toBe(START_MS);
    const idleSnapshot = await idle;
    expect(idleSnapshot.retiredKeys).toContain(LAYOUT_KEY);
    expect(idleSnapshot.records[LAYOUT_KEY].value).toEqual(value);
  });

  it("a confirmed save can finish another record's queued cutoff", async () => {
    const dir = requireDirectory();
    const bannerKey = "traycer-gui-app:host-update-banner";
    const withBanner: readonly DesktopStateRoute[] = [
      ...routes,
      {
        key: bannerKey,
        file: "host-update-banner",
        scope: "device",
        record: "persist",
        members: null,
      },
    ];
    const removed = themeRecord("removed-on-retry");
    const seeded = themeRecord("seeded-marked");
    const dismissal: DevicePreferenceOperation = {
      kind: "list-add",
      list: "update-banner-dismissed",
      item: "confirmed-other-route",
    };
    const applied = preferenceEditOutcome(seeded, {
      version: 1,
      fields: [],
      operation: dismissal,
    });
    if (applied.kind !== "applied") throw new Error("dismissal not applied");
    const confirmed = applied.record;
    await writeStore(dir, "layout", 1, removed);
    await writeMarkedStore(dir, "host-update-banner", 1, seeded);
    const control = new FsControl();
    let failLedger = true;
    control.writeFileError = (path) =>
      failLedger && isStoreTemp(path, "import") ? errno("ENOSPC") : null;
    const { clock, service } = startWithRoutes(dir, control, withBanner);
    await service.load();

    await expect(
      service.removeItem({
        requestId: "remove-ledger-fails",
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/retired keys/);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(
      removed,
    );
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    failLedger = false;
    expect(clock.now()).toBe(START_MS);
    const saved = await service.saveConfirmed({
      requestId: "confirm-other-route",
      id: { key: bannerKey, accountId: null },
      operation: dismissal,
      version: 1,
      clearRevision: 0,
    });
    expect(saved.saved).toBe(true);
    expect(clock.now()).toBe(START_MS);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await retiredKeys(dir)).toContain(LAYOUT_KEY);

    const restarted = startWithRoutes(dir, new FsControl(), withBanner);
    await restarted.service.load();
    const snapshot = await restarted.service.open({
      requestId: "restart-after-remove-retry",
      importReport: { kind: "failed" },
    });
    expect(snapshot.records[LAYOUT_KEY]).toEqual({
      value: null,
      revision: 0,
    });
    expect(snapshot.retiredKeys).toContain(LAYOUT_KEY);
    expect(snapshot.records[bannerKey].value).toEqual(confirmed);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, "removed-on-retry")).toBe(false);
  });

  it("refuses a clear when the folder cannot be listed, and a later clear deletes the set-aside copy", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("kept-until-listed");
    await writeMarkedStore(dir, "layout", 1, stored);
    const asideName = `layout.unreadable-${START_MS}.json`;
    const asideBody = "set-aside-layout";
    await writeFile(join(dir, asideName), asideBody);
    const control = new FsControl();
    let listings = 0;
    control.readdirError = () => {
      listings += 1;
      if (listings === 1) return null;
      return errno("EIO");
    };
    const first = start(dir, control);
    await first.service.load();
    expect(listings).toBe(1);
    const changes = listen(first.service);
    const before = await first.service.open({
      requestId: "before-unlisted-clear",
      importReport: { kind: "failed" },
    });
    expect(before.records[LAYOUT_KEY].value).toEqual(stored);

    await expect(
      first.service.clear({ requestId: "clear-unlisted" }),
    ).rejects.toThrow(/not cleared/);
    expect(changes).toEqual([]);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(stored);
    expect(await readFile(join(dir, asideName), "utf8")).toBe(asideBody);

    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    const served = await restarted.service.open({
      requestId: "served-after-refused-clear",
      importReport: { kind: "failed" },
    });
    expect(served.records[LAYOUT_KEY].value).toEqual(stored);
    expect(served.revision).toBe(before.revision);
    expect(await readFile(join(dir, asideName), "utf8")).toBe(asideBody);

    await restarted.service.clear({ requestId: "clear-listed" });
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, asideName))).toBe(false);

    const again = start(dir, new FsControl());
    await again.service.load();
    const empty = await again.service.open({
      requestId: "served-after-clear",
      importReport: { kind: "failed" },
    });
    expect(empty.records[LAYOUT_KEY]).toEqual({ value: null, revision: 0 });
    expect(empty.retiredKeys).toContain(LAYOUT_KEY);
    expect(empty.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await fileExists(join(dir, asideName))).toBe(false);
    expect(await directoryHasText(dir, "kept-until-listed")).toBe(false);
    expect(await directoryHasText(dir, asideBody)).toBe(false);
  });

  it("holds an edit of an undiscovered account bucket until its file is read by name, and a clear refuses the held one", async () => {
    const dir = requireDirectory();
    const accountId = "acct-memory";
    const control = new FsControl();
    let listings = 0;
    control.readdirError = () => {
      listings += 1;
      if (listings === 1) return errno("EIO");
      return null;
    };
    const { service } = start(dir, control);
    await service.load();
    const id: DesktopStateRecordId = { key: PINS_KEY, accountId };
    const beforeClear = await service.setPins({
      requestId: "pins-before-clear",
      id,
      version: 3,
      changes: [{ surfaceKey: "composer", hostId: "host-before-clear" }],
      clearRevision: 0,
    });
    expect(beforeClear.outcome).toBe("held");
    const cleared = await service.clear({ requestId: "clear-undiscovered" });
    expect(
      await service.awaitDurable({ requestId: "pins-before-clear" }),
    ).toMatchObject({ outcome: "refused" });
    const afterClear = await service.setPins({
      requestId: "pins-after-clear",
      id,
      version: 3,
      changes: [{ surfaceKey: "composer", hostId: "host-after-clear" }],
      clearRevision: cleared.revision,
    });
    expect(afterClear).toMatchObject({
      outcome: "held",
      record: { value: null },
    });
    expect(await shownPins(service, "read-by-name", accountId)).toEqual(
      pinRecord("host-after-clear"),
    );

    await service.flush();
    expect(
      await service.awaitDurable({ requestId: "pins-after-clear" }),
    ).toMatchObject({ outcome: "durable" });
    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    expect(
      await shownPins(restarted.service, "reopen-undiscovered", accountId),
    ).toEqual(pinRecord("host-after-clear"));
    expect(await directoryHasText(dir, "host-before-clear")).toBe(false);
  });

  it("isDrained is true when idle, false while a write is held, and true again after it lands", async () => {
    const dir = requireDirectory();
    const stored = pinnedOn(null, "drained-later");
    const control = new FsControl();
    const hold = holdFirstWrite(control, isLayoutTemp);
    const { service } = start(dir, control);
    await service.load();
    await scanEmpty(service);
    expect(service.isDrained()).toBe(true);

    const saving = service.saveConfirmed(confirmPin("drain-held", stored));
    const held = await hold.wait();
    expect(service.isDrained()).toBe(false);
    held.finish(null);
    const saved = await saving;
    expect(saved.saved).toBe(true);
    expect(service.isDrained()).toBe(true);

    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    expect(restarted.service.isDrained()).toBe(true);
    const snapshot = await restarted.service.open({
      requestId: "reopen-drained",
      importReport: { kind: "complete", values: {} },
    });
    expect(snapshot.records[LAYOUT_KEY].value).toEqual(stored);
    expect(snapshot.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(snapshot.retiredKeys).not.toContain(LAYOUT_KEY);
    const landed = await readEnvelope(join(dir, "layout.json"));
    expect(landed.body).toEqual(stored);
    expect(await fileImported(join(dir, "layout.json"))).toBe(false);
  });

  it("keeps a marked file when removeItem cannot read the ledger, then deletes it once a retry can write the ledger", async () => {
    const dir = requireDirectory();
    const value = themeRecord("imported-v");
    const next = themeRecord("edited-n");
    await importEditedWhileLedgerUnwritten(dir, value, next);

    const control = new FsControl();
    let ledgerUnreadable = true;
    control.readFileError = (path) =>
      ledgerUnreadable && basename(path) === "import.json"
        ? errno("EIO")
        : null;
    const blocked = start(dir, control);
    await blocked.service.load();
    const beforeDelete = await blocked.service.open({
      requestId: "served-before-unreadable-delete",
      importReport: { kind: "failed" },
    });
    expect(beforeDelete.records[LAYOUT_KEY].value).toBeNull();
    await expect(
      blocked.service.removeItem({
        requestId: "remove-while-ledger-unreadable",
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/cannot save retired keys/);
    const served = await blocked.service.open({
      requestId: "served-while-ledger-unreadable",
      importReport: { kind: "failed" },
    });
    expect(served.records[LAYOUT_KEY].value).toBeNull();
    expect(served.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(await fileImported(join(dir, "layout.json"))).toBe(true);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(next);

    ledgerUnreadable = false;
    await advanceSettled(blocked.clock, blocked.fs, 1_000);
    expect(await retiredKeys(dir)).toContain(LAYOUT_KEY);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await directoryHasText(dir, "imported-v")).toBe(false);
    expect(await directoryHasText(dir, "edited-n")).toBe(false);

    const fresh = start(dir, new FsControl());
    const reopened = await fresh.service.open({
      requestId: "fresh-still-holds-v",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(value) },
      },
    });
    expect(reopened.records[LAYOUT_KEY].value).toBeNull();
    expect(reopened.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(reopened.retiredKeys).toContain(LAYOUT_KEY);
  });

  it("serves an edited marked file, never the Local Storage value, when the process quits before the ledger can be read", async () => {
    const dir = requireDirectory();
    const value = themeRecord("imported-v");
    const next = themeRecord("edited-n");
    await importEditedWhileLedgerUnwritten(dir, value, next);

    const fresh = start(dir, new FsControl());
    const snapshot = await fresh.service.open({
      requestId: "quit-before-ledger-readable",
      importReport: {
        kind: "complete",
        values: { [LAYOUT_KEY]: JSON.stringify(value) },
      },
    });
    expect(snapshot.records[LAYOUT_KEY].value).toEqual(next);
    expect(snapshot.records[LAYOUT_KEY].value).not.toEqual(value);
    expect(snapshot.localStorageKeys).not.toContain(LAYOUT_KEY);
    expect(await fileImported(join(dir, "layout.json"))).toBe(true);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(next);
  });

  it("sets an unreadable account file aside and retires its bucket, and an account write after a clear carries the import mark", async () => {
    const dir = requireDirectory();
    const accountId = "acct-quarantine";
    const hash = accountHash(accountId);
    const stem = `surface-host-selection.${hash}`;
    const corrupt = "<<not json>>";
    await writeFile(join(dir, `${stem}.json`), corrupt);
    const { service } = start(dir, new FsControl());
    await service.load();

    const aside = join(dir, `${stem}.unreadable-${START_MS}.json`);
    expect(await readFile(aside, "utf8")).toBe(corrupt);
    expect(await fileExists(join(dir, `${stem}.json`))).toBe(false);
    expect(await retiredKeys(dir)).toEqual([`${PINS_KEY}@${hash}`]);

    const cleared = await service.clear({
      requestId: "clear-before-account-write",
    });
    await service.setPins({
      requestId: "account-write-after-clear",
      clearRevision: cleared.revision,
      id: { key: PINS_KEY, accountId },
      version: 3,
      changes: [{ surfaceKey: "composer", hostId: "host-after-clear" }],
    });
    await service.flush();
    const written = await readFile(join(dir, `${stem}.json`), "utf8");
    // The clear retired every account's bucket, so nothing is imported over
    // the record: the write carries the mark, as a device write does.
    expect(written).toContain('"imported"');
    expect(await fileImported(join(dir, `${stem}.json`))).toBe(true);
    expect((await readEnvelope(join(dir, `${stem}.json`))).body).toEqual(
      pinRecord("host-after-clear"),
    );
  });

  it("logs no account hash when an account file cannot be read or saved", async () => {
    const dir = requireDirectory();
    const unreadable = accountHash("acct-unreadable");
    const unsaved = accountHash("acct-unsaved");
    const unreadableName = `surface-host-selection.${unreadable}.json`;
    await writeFile(join(dir, unreadableName), "{}");
    // Node's own errors: their messages name the account files. A missing
    // file of the same name gives the read's message; its code is made a
    // fault, since a missing file is no failure.
    const missingRead: unknown = await readFile(
      join(dir, "missing", unreadableName),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    if (!(missingRead instanceof Error)) throw new Error("read succeeded");
    const readFailure = Object.assign(missingRead, { code: "EIO" });
    expect(readFailure.message).toContain(unreadable);
    const renameFailure: unknown = await rename(
      join(dir, "missing.tmp"),
      join(dir, `surface-host-selection.${unsaved}.json`),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    if (!(renameFailure instanceof Error)) throw new Error("rename succeeded");
    expect(renameFailure.message).toContain(unsaved);
    const control = new FsControl();
    control.readFileError = (path) =>
      basename(path) === unreadableName ? readFailure : null;
    control.renameError = (_from, to) =>
      basename(to) === `surface-host-selection.${unsaved}.json`
        ? renameFailure
        : null;
    const { service, logger } = start(dir, control);
    await service.load();
    await service.setPins({
      requestId: "pins-that-cannot-save",
      clearRevision: 0,
      id: { key: PINS_KEY, accountId: "acct-unsaved" },
      version: 1,
      changes: [{ surfaceKey: "composer", hostId: "host-a" }],
    });
    await service.flush().catch(() => undefined);
    const warned = logger.records.filter(
      (record) =>
        record.level === "warn" && metaStore(record.meta) === PINS_KEY,
    );
    // The read and the save each warned, naming the route.
    expect(warned.length).toBeGreaterThanOrEqual(2);
    const logged = inspect(logger.records, { depth: 10 });
    expect(logged).not.toContain(unreadable);
    expect(logged).not.toContain(unsaved);
  });

  it("a clear folds a pending retirement into the ledger it recovers", async () => {
    const dir = requireDirectory();
    const stored = themeRecord("pending-until-clear");
    await writeMarkedStore(dir, "layout", 1, stored);
    await writeStore(dir, "import", 1, []);
    const control = new FsControl();
    let ledgerUnreadable = true;
    control.readFileError = (path) =>
      ledgerUnreadable && basename(path) === "import.json"
        ? errno("EIO")
        : null;
    let importRenames = 0;
    control.renameError = (_from, to) => {
      if (basename(to) === "import.json") importRenames += 1;
      return null;
    };
    const { service } = start(dir, control);
    await service.load();
    await expect(
      service.removeItem({
        requestId: "delete-while-unreadable",
        clearRevision: 0,
        id: layoutId,
      }),
    ).rejects.toThrow(/cannot save retired keys/);
    expect(await fileImported(join(dir, "layout.json"))).toBe(true);
    expect((await readEnvelope(join(dir, "layout.json"))).body).toEqual(stored);

    ledgerUnreadable = false;
    await expect(
      service.clear({ requestId: "clear-folds-pending" }),
    ).resolves.toMatchObject({ requestId: "clear-folds-pending" });
    expect(service.unsavedStores()).not.toContain("import.json");
    const renamesAfterClear = importRenames;
    expect(renamesAfterClear).toBeGreaterThan(0);
    await service.flush();
    expect(importRenames).toBe(renamesAfterClear);
    expect(await fileExists(join(dir, "layout.json"))).toBe(false);
    expect(await retiredKeys(dir)).toContain(LAYOUT_KEY);

    const fresh = start(dir, new FsControl());
    const snapshot = await fresh.service.open({
      requestId: "fresh-after-folded-clear",
      importReport: { kind: "failed" },
    });
    expect(snapshot.retiredKeys).toContain(LAYOUT_KEY);
    expect(snapshot.records[LAYOUT_KEY].value).toBeNull();
    expect(snapshot.localStorageKeys).not.toContain(LAYOUT_KEY);
  });

  describe("durability of an answered write", () => {
    /** Reads whether `promise` has settled by the time it is asked. */
    function settlement(promise: Promise<unknown>): () => boolean {
      let settled = false;
      const mark = (): void => {
        settled = true;
      };
      void promise.then(mark, mark);
      return () => settled;
    }

    async function reopenedLayout(
      dir: string,
    ): Promise<DesktopStateRecordValue | null> {
      const reopened = start(dir, new FsControl());
      const snapshot = await reopened.service.open({
        requestId: "reopen-layout",
        importReport: { kind: "failed" },
      });
      return snapshot.records[LAYOUT_KEY]?.value ?? null;
    }

    it("answers a write applied at once, and awaitDurable answers durable only once the folder sync after the rename lands", async () => {
      const dir = requireDirectory();
      await writeMarkedStore(dir, "layout", 1, themeRecord("on-disk"));
      const control = new FsControl();
      const hold = holdFirstWrite(control, isLayoutTemp);
      const { clock, service } = start(dir, control);
      await service.load();

      const answer = await service.setItem({
        requestId: "applied-not-saved",
        id: layoutId,
        value: themeRecord("edited"),
      });
      expect(answer).toMatchObject({
        outcome: "applied",
        record: { value: themeRecord("edited") },
      });
      const durable = service.awaitDurable({
        requestId: "applied-not-saved",
      });
      const durableSettled = settlement(durable);
      clock.advance(BATCH_MS);
      const held = await hold.wait();
      // Main stops here: the answered edit was never on disk.
      expect(await reopenedLayout(dir)).toEqual(themeRecord("on-disk"));
      expect(durableSettled()).toBe(false);

      const syncHold = new WriteHold();
      control.syncHold = syncHold;
      held.finish(null);
      const heldSync = await syncHold.wait();
      // The rename landed, but the folder is not synced: not yet durable.
      expect(await reopenedLayout(dir)).toEqual(themeRecord("edited"));
      expect(durableSettled()).toBe(false);

      heldSync.finish(null);
      await expect(durable).resolves.toMatchObject({
        outcome: "durable",
        record: { value: themeRecord("edited") },
      });
    });

    it("answers owed while a failed write is retried, then durable once the retry lands", async () => {
      const dir = requireDirectory();
      await writeMarkedStore(dir, "layout", 1, themeRecord("on-disk"));
      const control = new FsControl();
      let failures = 1;
      control.writeFileError = (path) => {
        if (!isLayoutTemp(path) || failures === 0) return null;
        failures -= 1;
        return errno("ENOSPC");
      };
      const { clock, fs, service } = start(dir, control);
      await service.load();
      await service.setItem({
        requestId: "owed-write",
        id: layoutId,
        value: themeRecord("after-full-disk"),
      });
      const waiting = service.awaitDurable({ requestId: "owed-write" });
      await advanceSettled(clock, fs, BATCH_MS);

      await expect(waiting).resolves.toMatchObject({ outcome: "owed" });
      await expect(
        service.awaitDurable({ requestId: "owed-write" }),
      ).resolves.toMatchObject({ outcome: "owed" });
      expect(await reopenedLayout(dir)).toEqual(themeRecord("on-disk"));

      await advanceSettled(clock, fs, 1_000);
      await expect(
        service.awaitDurable({ requestId: "owed-write" }),
      ).resolves.toMatchObject({ outcome: "durable" });
      expect(await reopenedLayout(dir)).toEqual(themeRecord("after-full-disk"));
      await expect(
        service.awaitDurable({ requestId: "never-sent" }),
      ).resolves.toEqual({ requestId: "never-sent", outcome: "unknown" });
    });

    it("holds an edit of a record whose read failed, rereads it, and lands the edit on the record it read", async () => {
      const dir = requireDirectory();
      await writeMarkedStore(dir, "team-host-disclosure-seen", 1, {
        version: 1,
        state: { seen: { "mark-on-disk": 1 } },
      });
      const control = new FsControl();
      let failRead = true;
      control.readFileError = (path) =>
        failRead && basename(path) === "team-host-disclosure-seen.json"
          ? errno("EIO")
          : null;
      const { clock, fs, service } = start(dir, control);
      await service.load();
      const changes = listen(service);

      const marked = await service.markSeen({
        requestId: "mark-while-unread",
        id: seenId,
        version: 1,
        markKey: "mark-new",
        seenAt: 2,
        clearRevision: 0,
      });
      expect(marked).toMatchObject({
        outcome: "held",
        record: { value: null },
      });

      failRead = false;
      await advanceSettled(clock, fs, 1_000);
      const seen = {
        version: 1,
        state: { seen: { "mark-on-disk": 1, "mark-new": 2 } },
      };
      expect(
        changes.find(
          (change) =>
            change.kind === "record" &&
            change.requestId === "mark-while-unread",
        ),
      ).toMatchObject({
        applied: { outcome: "applied" },
        record: { value: seen },
      });
      await expect(
        service.awaitDurable({ requestId: "mark-while-unread" }),
      ).resolves.toMatchObject({ outcome: "durable" });

      const reopened = start(dir, new FsControl());
      const snapshot = await reopened.service.open({
        requestId: "reopen-seen",
        importReport: { kind: "failed" },
      });
      expect(snapshot.records[SEEN_KEY]?.value).toEqual(seen);
    });

    it("requires resubmission of a confirmed palette edit after its record read fails", async () => {
      const dir = requireDirectory();
      const original = pinnedOn(null, "pin-on-disk");
      await writeStore(dir, "layout", 1, original);
      const control = new FsControl();
      let failRead = true;
      control.readFileError = (path) =>
        failRead && basename(path) === "layout.json" ? errno("EIO") : null;
      const { clock, fs, service } = start(dir, control);
      await service.load();

      const held = await service.saveConfirmed(
        confirmPin(
          "confirm-while-unread",
          pinnedOn(original, "pin-after-read"),
        ),
      );
      expect(held).toMatchObject({ saved: false, held: true });

      failRead = false;
      await advanceSettled(clock, fs, 1_000);
      const reread = await service.open({
        requestId: "read-palette-after-reread",
        importReport: { kind: "failed" },
      });
      expect(reread.records[LAYOUT_KEY]?.value).toEqual(original);

      const resubmitted = await service.saveConfirmed(
        confirmPin(
          "confirm-after-reread",
          pinnedOn(original, "pin-after-read"),
        ),
      );
      expect(resubmitted).toMatchObject({
        requestId: "confirm-after-reread",
        saved: true,
        record: { value: pinnedOn(original, "pin-after-read") },
      });

      const reopened = start(dir, new FsControl());
      const snapshot = await reopened.service.open({
        requestId: "reopen-palette-after-confirm",
        importReport: { kind: "failed" },
      });
      expect(snapshot.records[LAYOUT_KEY]?.value).toEqual(
        pinnedOn(original, "pin-after-read"),
      );
    });

    it("imports the Local Storage value of a record whose reread finds no file", async () => {
      const dir = requireDirectory();
      const local = themeRecord("from-local-storage");
      const control = new FsControl();
      let failRead = true;
      control.readFileError = (path) =>
        failRead && basename(path) === "layout.json" ? errno("EIO") : null;
      const { clock, fs, service } = start(dir, control);
      await service.load();
      const opened = await service.open({
        requestId: "open-while-unread",
        importReport: {
          kind: "complete",
          values: { [LAYOUT_KEY]: JSON.stringify(local) },
        },
      });
      expect(opened.records[LAYOUT_KEY]?.value).toBeNull();

      failRead = false;
      await advanceSettled(clock, fs, 1_000);
      expect(await fileImported(join(dir, "layout.json"))).toBe(true);
      expect(await reopenedLayout(dir)).toEqual(local);
    });

    it("refuses member writes and a delete made before a clear, and keeps what was written after it", async () => {
      const dir = requireDirectory();
      const { clock, fs, service } = start(dir, new FsControl());
      await service.load();
      await scanEmpty(service);
      const cleared = await service.clear({ requestId: "clear-first" });
      const fresh = themeRecord("after-clear");
      await service.setItem({
        requestId: "fresh-after-clear",
        id: layoutId,
        value: fresh,
        clearRevision: cleared.revision,
      });

      const lateMark = await service.markSeen({
        requestId: "late-mark",
        id: seenId,
        version: 1,
        markKey: "before-clear",
        seenAt: 1,
        clearRevision: 0,
      });
      const lateTime = await service.setClearTime({
        requestId: "late-clear-time",
        id: { key: CLEARS_KEY, accountId: null },
        version: 1,
        scopeKey: "user::host",
        clearedAt: 1,
        clearRevision: 0,
      });
      const lateDelete = await service.removeItem({
        requestId: "late-delete",
        id: layoutId,
        clearRevision: 0,
      });
      for (const answer of [lateMark, lateTime]) {
        expect(answer).toMatchObject({
          outcome: "refused",
          refusal: "lifetime",
        });
      }
      expect(lateDelete).toMatchObject({
        refused: "lifetime",
        record: { value: fresh },
      });
      await advanceSettled(clock, fs, BATCH_MS);
      await service.flush();

      const reopened = start(dir, new FsControl());
      const snapshot = await reopened.service.open({
        requestId: "reopen-after-clear",
        importReport: { kind: "failed" },
      });
      expect(snapshot.records[LAYOUT_KEY]?.value).toEqual(fresh);
      expect(snapshot.records[SEEN_KEY]?.value).toBeNull();
      expect(snapshot.records[CLEARS_KEY]?.value).toBeNull();
    });
  });
});
