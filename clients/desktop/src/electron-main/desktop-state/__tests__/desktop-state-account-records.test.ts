import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  DesktopStateAccountImportReport,
  DesktopStateAccountScan,
  DesktopStateRecordValue,
  DesktopStateRoute,
  JsonValue,
} from "../../../ipc-contracts/desktop-state-types";
import {
  DesktopStateService,
  type DesktopStateAccountLoad,
  type DesktopStateAccountRecords,
} from "../desktop-state-service";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  holdFirstWrite,
  isStoreTemp,
  RecordingLogger,
  type HeldWrite,
  type TrackedFs,
} from "./desktop-state-test-support";

const START_MS = 1_735_689_600_000;
const OPEN_IMPORT_WAIT_MS = 2_000;
/** The service's first retry delay after a failed write. */
const RETRY_MS = 1_000;
const RUN_KEY = "traycer-gui-app:composer-run-settings";
const PINS_KEY = "traycer-gui-app:surface-host-selection";
const RUN_FILE = "composer-run-settings";
const PINS_FILE = "surface-host-selection";
const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const SHARED_EMAIL = "shared@example.com";

const routes: readonly DesktopStateRoute[] = [
  {
    key: RUN_KEY,
    file: RUN_FILE,
    scope: "account",
    record: "persist",
    members: null,
  },
  {
    key: PINS_KEY,
    file: PINS_FILE,
    scope: "account",
    record: "persist",
    members: { kind: "surface-host-selection" },
  },
];

interface Harness {
  readonly clock: FakeClock;
  readonly fs: TrackedFs;
  readonly service: DesktopStateService;
}

function start(directory: string, control: FsControl): Harness {
  const clock = new FakeClock(START_MS);
  const fs = createTrackedFs(control);
  const service = new DesktopStateService({
    directory,
    routes,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  return { clock, fs, service };
}

function accountHash(accountId: string): string {
  return createHash("sha256")
    .update(accountId, "utf8")
    .digest("hex")
    .slice(0, 16);
}

function accountPath(
  directory: string,
  file: string,
  accountId: string,
): string {
  return join(directory, `${file}.${accountHash(accountId)}.json`);
}

function record(label: string): DesktopStateRecordValue {
  const state: DesktopStateRecordValue = { label };
  return { version: 1, state };
}

function scan(
  values: Readonly<Record<string, DesktopStateAccountScan>>,
  legacyEmail: string | null,
): DesktopStateAccountImportReport {
  return { kind: "complete", values, legacyEmail };
}

async function load(
  service: DesktopStateService,
  requestId: string,
  accountId: string,
  sessionEmail: string | null,
  importReport: DesktopStateAccountImportReport,
): Promise<DesktopStateAccountRecords> {
  const request: DesktopStateAccountLoad = {
    requestId,
    accountId,
    importReport,
    admit: () => ({ sessionEmail }),
    stillAdmitted: () => true,
  };
  const loaded = await service.loadAccount(request);
  if (loaded === null) throw new Error("loadAccount refused an admitted load");
  return loaded;
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = error.code;
  return typeof code === "string" ? code : null;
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
  if (typeof value === "object") return Object.values(value).every(isJsonValue);
  return false;
}

async function readBody(path: string): Promise<JsonValue> {
  const raw = await readFile(path, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || !("body" in parsed)) {
    throw new Error(`store file is not an envelope: ${path}`);
  }
  const body = parsed.body;
  if (!isJsonValue(body))
    throw new Error(`store file body is not JSON: ${path}`);
  return body;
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

async function retiredList(directory: string): Promise<readonly string[]> {
  const body = await readBody(join(directory, "import.json"));
  if (!Array.isArray(body)) throw new Error("import.json body is not a list");
  const keys: string[] = [];
  for (const entry of body) {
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

function valueOf(
  loaded: DesktopStateAccountRecords,
  key: string,
): DesktopStateRecordValue | null {
  const found = Object.hasOwn(loaded.records, key)
    ? loaded.records[key]
    : undefined;
  if (found === undefined) {
    throw new Error(`loadAccount left ${key} out of records and local storage`);
  }
  return found.value;
}

let directory: string | null = null;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-desktop-state-account-"));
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

describe("account records", () => {
  it("imports an account's own bucket into its file", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("own-bucket");

    const loaded = await load(
      service,
      "load-own",
      ACCOUNT_A,
      null,
      scan({ [RUN_KEY]: { own: JSON.stringify(own), legacy: null } }, null),
    );

    expect(valueOf(loaded, RUN_KEY)).toEqual(own);
    expect(loaded.localStorageKeys).toEqual([]);
    expect(await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A))).toEqual(own);
    expect(await fileExists(accountPath(dir, PINS_FILE, ACCOUNT_A))).toBe(
      false,
    );
  });

  it("adopts an email-named bucket once, and a second account with that email gets defaults", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const legacy = record("email-bucket");
    const report = scan(
      { [RUN_KEY]: { own: null, legacy: JSON.stringify(legacy) } },
      SHARED_EMAIL,
    );

    // The adoption entry is on disk before this held record write, so the
    // second account is refused even though the record itself has not landed.
    const firstLoad = load(
      service,
      "load-first",
      ACCOUNT_A,
      SHARED_EMAIL,
      report,
    );
    const held = await hold.wait();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    const first = await firstLoad;
    const secondLoad = load(
      service,
      "load-second",
      ACCOUNT_B,
      SHARED_EMAIL,
      report,
    );
    held.finish(Object.assign(new Error("EIO"), { code: "EIO" }));
    const second = await secondLoad;

    expect(valueOf(first, RUN_KEY)).toEqual(legacy);
    expect(valueOf(second, RUN_KEY)).toBeNull();
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@email-${accountHash(SHARED_EMAIL)}@${accountHash(ACCOUNT_A)}`,
      ]),
    );
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_B))).toBe(false);

    clock.advance(RETRY_MS);
    await fs.settled();
    expect(await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A))).toEqual(
      legacy,
    );
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_B))).toBe(false);
  });

  it("answers localStorageKeys when the account scan failed", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();

    const loaded = await load(service, "load-failed", ACCOUNT_A, SHARED_EMAIL, {
      kind: "failed",
    });

    expect(loaded.localStorageKeys).toEqual([RUN_KEY, PINS_KEY]);
    expect(loaded.records).toEqual({});
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
    expect(await fileExists(accountPath(dir, PINS_FILE, ACCOUNT_A))).toBe(
      false,
    );
  });

  it("removeItem during a pending import leaves no file and a later load imports nothing", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const imported = record("pending-import");
    const report = scan(
      { [RUN_KEY]: { own: JSON.stringify(imported), legacy: null } },
      null,
    );
    const loading = load(service, "load-pending", ACCOUNT_A, null, report);
    const held = await hold.wait();

    const removedPromise = service.removeItem({
      requestId: "remove-pending",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
    });
    held.finish(null);
    const removed = await removedPromise;
    await loading;
    await fs.settled();

    expect(removed.removeLocalStorage).toBe(true);
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
    expect(await directoryHasText(dir, "pending-import")).toBe(false);
    await clockAdvance(clock, fs);

    const again = await load(
      service,
      "load-after-remove",
      ACCOUNT_A,
      null,
      report,
    );
    await fs.settled();

    expect(valueOf(again, RUN_KEY)).toBeNull();
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
    expect(await directoryHasText(dir, "pending-import")).toBe(false);
  });

  it("a clear's @* retirement stops a later import for every account", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("after-clear");
    await service.clear({ requestId: "clear-accounts" });

    const first = await load(
      service,
      "load-after-clear-a",
      ACCOUNT_A,
      null,
      scan({ [RUN_KEY]: { own: JSON.stringify(own), legacy: null } }, null),
    );
    const second = await load(
      service,
      "load-after-clear-b",
      ACCOUNT_B,
      null,
      scan({ [PINS_KEY]: { own: JSON.stringify(own), legacy: null } }, null),
    );

    expect(valueOf(first, RUN_KEY)).toBeNull();
    expect(valueOf(second, PINS_KEY)).toBeNull();
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
    expect(await fileExists(accountPath(dir, PINS_FILE, ACCOUNT_B))).toBe(
      false,
    );
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([`${RUN_KEY}@*`, `${PINS_KEY}@*`]),
    );
  });

  it("reports retiredKeys and retiredLegacyKeys only after the import commit", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const own = record("own-retired");
    const legacy = record("legacy-retired");
    const loading = load(
      service,
      "load-before-commit",
      ACCOUNT_A,
      SHARED_EMAIL,
      scan(
        {
          [RUN_KEY]: { own: JSON.stringify(own), legacy: null },
          [PINS_KEY]: { own: null, legacy: JSON.stringify(legacy) },
        },
        SHARED_EMAIL,
      ),
    );
    const held = await hold.wait();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    const beforeCommit = await loading;

    expect(valueOf(beforeCommit, RUN_KEY)).toEqual(own);
    expect(valueOf(beforeCommit, PINS_KEY)).toEqual(legacy);
    expect(beforeCommit.retiredKeys).toEqual([]);
    expect(beforeCommit.retiredLegacyKeys).toEqual([]);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    held.finish(null);
    await fs.settled();
    const afterCommit = await load(
      service,
      "load-after-commit",
      ACCOUNT_A,
      SHARED_EMAIL,
      scan({}, null),
    );

    expect(afterCommit.retiredKeys).toEqual([RUN_KEY, PINS_KEY]);
    expect(afterCommit.retiredLegacyKeys).toEqual([PINS_KEY]);
    const retired = await retiredList(dir);
    expect(retired).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        `${PINS_KEY}@${accountHash(ACCOUNT_A)}`,
        `${PINS_KEY}@email-${accountHash(SHARED_EMAIL)}@${accountHash(ACCOUNT_A)}`,
      ]),
    );
  });

  it("a crash after the adoption entry lands leaves the next account at defaults, and the same account imports once", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, service } = start(dir, control);
    await service.load();
    const legacy = record("email-bucket");
    const report = scan(
      { [RUN_KEY]: { own: null, legacy: JSON.stringify(legacy) } },
      SHARED_EMAIL,
    );
    let held: HeldWrite | null = null;
    try {
      const loading = load(
        service,
        "load-adopt",
        ACCOUNT_A,
        SHARED_EMAIL,
        report,
      );
      held = await hold.wait();
      clock.advance(OPEN_IMPORT_WAIT_MS);
      const adopted = await loading;
      expect(valueOf(adopted, RUN_KEY)).toEqual(legacy);

      const restarted = start(dir, new FsControl());
      await restarted.service.load();
      const other = await load(
        restarted.service,
        "load-other-account",
        ACCOUNT_B,
        SHARED_EMAIL,
        report,
      );
      expect(valueOf(other, RUN_KEY)).toBeNull();
      expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_B))).toBe(
        false,
      );

      const again = await load(
        restarted.service,
        "load-same-account",
        ACCOUNT_A,
        SHARED_EMAIL,
        report,
      );
      expect(valueOf(again, RUN_KEY)).toEqual(legacy);
      expect(await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A))).toEqual(
        legacy,
      );
      const otherAgain = await load(
        restarted.service,
        "load-other-again",
        ACCOUNT_B,
        SHARED_EMAIL,
        report,
      );
      expect(valueOf(otherAgain, RUN_KEY)).toBeNull();
    } finally {
      held?.finish(Object.assign(new Error("crashed"), { code: "EIO" }));
    }
  });

  it("returns null and imports nothing when admit answers null", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("refused-import");

    const loaded = await service.loadAccount({
      requestId: "load-refused",
      accountId: ACCOUNT_A,
      importReport: scan(
        { [RUN_KEY]: { own: JSON.stringify(own), legacy: null } },
        null,
      ),
      admit: () => null,
      stillAdmitted: () => true,
    });

    expect(loaded).toBeNull();
    await service.flush();
    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    const again = await load(
      restarted.service,
      "reopen-refused",
      ACCOUNT_A,
      null,
      scan({}, null),
    );
    expect(valueOf(again, RUN_KEY)).toBeNull();
  });

  it("returns null when stillAdmitted is false at answer time and keeps the import", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("admitted-import");

    const loaded = await service.loadAccount({
      requestId: "load-ended",
      accountId: ACCOUNT_A,
      importReport: scan(
        { [RUN_KEY]: { own: JSON.stringify(own), legacy: null } },
        null,
      ),
      admit: () => ({ sessionEmail: null }),
      stillAdmitted: () => false,
    });

    expect(loaded).toBeNull();
    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    const again = await load(
      restarted.service,
      "reopen-kept",
      ACCOUNT_A,
      null,
      scan({}, null),
    );
    expect(valueOf(again, RUN_KEY)).toEqual(own);
  });
});

async function clockAdvance(clock: FakeClock, fs: TrackedFs): Promise<void> {
  clock.advance(100);
  await fs.settled();
  clock.advance(1_000);
  await fs.settled();
  clock.advance(5_000);
  await fs.settled();
  clock.advance(30_000);
  await fs.settled();
}
