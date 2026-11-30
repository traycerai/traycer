import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  DesktopStateEmailImport,
  DesktopStateImportReport,
  DesktopStateRecordValue,
  DesktopStateRoute,
  JsonValue,
} from "../../../ipc-contracts/desktop-state-types";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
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
  type TrackedFs,
} from "./desktop-state-test-support";

const START_MS = 1_735_689_600_000;
const OPEN_IMPORT_WAIT_MS = 2_000;
const RUN_KEY = "traycer-gui-app:composer-run-settings";
const PINS_KEY = "traycer-gui-app:surface-host-selection";
const RUN_FILE = "composer-run-settings";
const PINS_FILE = "surface-host-selection";
const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const EMAIL_E = "legacy@example.com";
const EMAIL_Y = "other@example.com";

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

const accountRoutes = DESKTOP_STATE_ROUTES.filter(
  (route) => route.scope === "account",
);

interface Harness {
  readonly clock: FakeClock;
  readonly fs: TrackedFs;
  readonly service: DesktopStateService;
}

function startWithFs(
  directory: string,
  fs: TrackedFs,
  serviceRoutes: readonly DesktopStateRoute[],
): Harness {
  const clock = new FakeClock(START_MS);
  const service = new DesktopStateService({
    directory,
    routes: serviceRoutes,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  return { clock, fs, service };
}

function startWithRoutes(
  directory: string,
  control: FsControl,
  serviceRoutes: readonly DesktopStateRoute[],
): Harness {
  return startWithFs(directory, createTrackedFs(control), serviceRoutes);
}

function start(directory: string, control: FsControl): Harness {
  return startWithRoutes(directory, control, routes);
}

function accountHash(accountId: string): string {
  return createHash("sha256")
    .update(accountId, "utf8")
    .digest("hex")
    .slice(0, 16);
}

function emailRetireKey(key: string, email: string): string {
  return `${key}@email.${emailHash(email)}`;
}

function emailHash(email: string): string {
  return createHash("sha256").update(email, "utf8").digest("hex").slice(0, 16);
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
  values: Readonly<Record<string, string>>,
): DesktopStateImportReport {
  return { kind: "complete", values };
}

async function load(
  service: DesktopStateService,
  requestId: string,
  accountId: string,
  importReport: DesktopStateImportReport,
): Promise<DesktopStateAccountRecords> {
  const request: DesktopStateAccountLoad = {
    requestId,
    accountId,
    importReport,
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  };
  const loaded = await service.loadAccount(request);
  if (loaded === null) throw new Error("loadAccount refused an admitted load");
  return loaded;
}

async function loadWithEmail(
  service: DesktopStateService,
  requestId: string,
  accountId: string,
  importReport: DesktopStateImportReport,
  emailImport: DesktopStateEmailImport,
): Promise<DesktopStateAccountRecords> {
  const loaded = await service.loadAccount({
    requestId,
    accountId,
    importReport,
    emailImport,
    admit: () => true,
    stillAdmitted: () => true,
  });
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

function transientIoError(): NodeJS.ErrnoException {
  return Object.assign(new Error("transient filesystem error"), {
    code: "EIO",
  });
}

async function seedAccountPicks(directory: string): Promise<void> {
  const seed = startWithRoutes(
    directory,
    new FsControl(),
    DESKTOP_STATE_ROUTES,
  );
  await seed.service.load();
  for (const route of accountRoutes) {
    await seed.service.setItem({
      requestId: `seed-${route.key}`,
      id: { key: route.key, accountId: ACCOUNT_A },
      value: record(`on-disk-${route.key}`),
    });
  }
  await seed.service.flush();
}

async function seedAccountRecord(
  directory: string,
  accountId: string,
  key: string,
  value: DesktopStateRecordValue,
): Promise<void> {
  const seed = startWithRoutes(
    directory,
    new FsControl(),
    DESKTOP_STATE_ROUTES,
  );
  await seed.service.load();
  await seed.service.setItem({
    requestId: "seed-account-record",
    id: { key, accountId },
    value,
  });
  await seed.service.flush();
}

function expectAccountPicksAbsent(loaded: DesktopStateAccountRecords): void {
  expect(accountRoutes).toHaveLength(5);
  for (const route of accountRoutes) {
    expect(valueOf(loaded, route.key)).toBeNull();
  }
}

async function loadFreshAccount(
  directory: string,
): Promise<DesktopStateAccountRecords> {
  const fresh = startWithRoutes(
    directory,
    new FsControl(),
    DESKTOP_STATE_ROUTES,
  );
  await fresh.service.load();
  return load(fresh.service, "fresh-account-a", ACCOUNT_A, scan({}));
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
  it("retires all account records before a fresh service reopens them", async () => {
    const dir = requireDirectory();
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    await service.setItem({
      requestId: "write-before-retire",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: record("before-retire"),
    });
    await clockAdvance(clock, fs);

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-a",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await clockAdvance(clock, fs);

    const reopened = start(dir, new FsControl());
    await reopened.service.load();
    const loaded = await load(
      reopened.service,
      "reopen-after-retire",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(loaded, RUN_KEY)).toBeNull();
    expect(valueOf(loaded, PINS_KEY)).toBeNull();
  });

  it("unlinks a transient read-error account file but keeps writes blocked for the launch", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);
    const blockedPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await fileExists(blockedPath)).toBe(true);

    const fs = createTrackedFs(new FsControl());
    const readFile = fs.readFile;
    const rename = fs.rename;
    let failRead = true;
    let writesToBlockedFile = 0;
    fs.readFile = async (path) => {
      if (failRead && path === blockedPath) {
        failRead = false;
        throw transientIoError();
      }
      return readFile(path);
    };
    fs.rename = async (from, to) => {
      if (to === blockedPath) writesToBlockedFile += 1;
      return rename(from, to);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    expect(failRead).toBe(false);

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-read-error-a",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    const attemptedWrite = record("same-launch-write");
    await service.setItem({
      requestId: "write-after-retirement",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: attemptedWrite,
    });
    await service.flush();
    expect(writesToBlockedFile).toBe(0);

    failRead = false;
    const fresh = await loadFreshAccount(dir);
    expectAccountPicksAbsent(fresh);
    for (const route of accountRoutes) {
      expect(await fileExists(accountPath(dir, route.file, ACCOUNT_A))).toBe(
        false,
      );
    }
  });

  it("unlinks undiscovered account files after the folder becomes listable", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);

    const fs = createTrackedFs(new FsControl());
    const readdir = fs.readdir;
    let failListing = true;
    fs.readdir = async (path) => {
      if (failListing) {
        failListing = false;
        throw transientIoError();
      }
      return readdir(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    expect(failListing).toBe(false);

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-undiscovered-a",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();

    const fresh = await loadFreshAccount(dir);
    expectAccountPicksAbsent(fresh);
    for (const route of accountRoutes) {
      expect(await fileExists(accountPath(dir, route.file, ACCOUNT_A))).toBe(
        false,
      );
    }
  });

  it("keeps surviving legacy values retired after a blocked ledger recovers", async () => {
    const dir = requireDirectory();
    for (const route of accountRoutes) {
      await writeFile(
        accountPath(dir, route.file, ACCOUNT_A),
        `${JSON.stringify(
          { formatVersion: 1, body: record(`on-disk-${route.key}`) },
          null,
          2,
        )}\n`,
        "utf8",
      );
    }
    const legacyValues: Record<string, string> = {};
    for (const route of accountRoutes) {
      legacyValues[route.key] = JSON.stringify(record(`legacy-${route.key}`));
    }
    const legacyReport = scan(legacyValues);

    const fs = createTrackedFs(new FsControl());
    const readdir = fs.readdir;
    const readFile = fs.readFile;
    let folderUnavailable = true;
    let ledgerUnavailable = true;
    fs.readdir = async (path) => {
      if (folderUnavailable) throw transientIoError();
      return readdir(path);
    };
    fs.readFile = async (path) => {
      if (ledgerUnavailable && basename(path) === "import.json") {
        throw transientIoError();
      }
      return readFile(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-a-with-blocked-ledger",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(true);

    folderUnavailable = false;
    ledgerUnavailable = false;
    await service.flush();
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining(
        accountRoutes.map((route) => `${route.key}@${accountHash(ACCOUNT_A)}`),
      ),
    );
    for (const route of accountRoutes) {
      expect(await fileExists(accountPath(dir, route.file, ACCOUNT_A))).toBe(
        false,
      );
    }

    const fresh = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await fresh.service.load();
    const loaded = await load(
      fresh.service,
      "fresh-a-with-surviving-legacy-bucket",
      ACCOUNT_A,
      legacyReport,
    );
    expectAccountPicksAbsent(loaded);
  });

  it("imports an account's own bucket into its file", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("own-bucket");

    const loaded = await load(
      service,
      "load-own",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(own) }),
    );

    expect(valueOf(loaded, RUN_KEY)).toEqual(own);
    expect(valueOf(loaded, PINS_KEY)).toBeNull();
    expect(loaded.retiredKeys).toEqual([RUN_KEY]);
    expect(await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A))).toEqual(own);
    expect(await fileExists(accountPath(dir, PINS_FILE, ACCOUNT_A))).toBe(
      false,
    );

    const reopened = start(dir, new FsControl());
    await reopened.service.load();
    const reopenedRecord = await load(
      reopened.service,
      "reopen-imported",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopenedRecord, RUN_KEY)).toEqual(own);
  });

  it("imports a legacy account bucket after an unmarked degraded-launch write", async () => {
    const dir = requireDirectory();
    const first = start(dir, new FsControl());
    await first.service.load();
    const failed = await load(first.service, "launch-one-failed", ACCOUNT_A, {
      kind: "failed",
    });
    expect(valueOf(failed, RUN_KEY)).toBeNull();

    const firstWrite = record("degraded-launch-write");
    await first.service.setItem({
      requestId: "launch-one-write",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: firstWrite,
    });
    await first.service.flush();
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const firstEnvelope = await readFile(path, "utf8");
    expect(firstEnvelope).not.toContain('"imported": true');
    expect(await readBody(path)).toEqual(firstWrite);

    const legacy = record("legacy-account-bucket");
    const second = start(dir, new FsControl());
    await second.service.load();
    const admissionReached = Promise.withResolvers<void>();
    const importing = second.service.loadAccount({
      requestId: "launch-two-import",
      accountId: ACCOUNT_A,
      importReport: scan({ [RUN_KEY]: JSON.stringify(legacy) }),
      emailImport: null,
      admit: () => {
        admissionReached.resolve();
        return true;
      },
      stillAdmitted: () => true,
    });
    await admissionReached.promise;
    await second.service.flush();
    second.clock.advance(OPEN_IMPORT_WAIT_MS);
    const imported = await importing;
    if (imported === null)
      throw new Error("launch two account load was refused");
    expect(valueOf(imported, RUN_KEY)).toEqual(legacy);
    const secondEnvelope = await readFile(path, "utf8");
    expect(secondEnvelope).toContain('"imported": true');
    expect(imported.retiredKeys).toContain(RUN_KEY);
    expect(await readBody(path)).toEqual(legacy);

    const third = start(dir, new FsControl());
    await third.service.load();
    const reopened = await load(
      third.service,
      "launch-three-reopen",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(legacy) }),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(legacy);
    expect(reopened.retiredKeys).toContain(RUN_KEY);
    const thirdEnvelope = await readFile(path, "utf8");
    expect(thirdEnvelope).toContain('"imported": true');
    expect(await readBody(path)).toEqual(legacy);
  });

  it("keeps an unmarked account file ahead of an email bucket across three launches", async () => {
    const dir = requireDirectory();
    const edit = record("account-file-edit");
    const emailValue = record("email-bucket");
    const first = start(dir, new FsControl());
    await first.service.load();
    await load(first.service, "inverse-launch-one", ACCOUNT_A, scan({}));
    await first.service.setItem({
      requestId: "inverse-launch-one-edit",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: edit,
    });
    await first.service.flush();

    const second = start(dir, new FsControl());
    await second.service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const secondLoad = await loadWithEmail(
      second.service,
      "inverse-launch-two",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(valueOf(secondLoad, RUN_KEY)).toEqual(edit);
    expect(await readBody(path)).toEqual(edit);
    await second.service.flush();
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        emailRetireKey(RUN_KEY, EMAIL_E),
      ]),
    );
    const decided = await loadWithEmail(
      second.service,
      "inverse-email-decision",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(decided, RUN_KEY)).toEqual(edit);
    expect(decided.retiredEmailKeys).toContain(RUN_KEY);

    const third = start(dir, new FsControl());
    await third.service.load();
    const reopened = await loadWithEmail(
      third.service,
      "inverse-launch-three",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(edit);
    expect(await readBody(path)).toEqual(edit);
    expect(reopened.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("imports an email-named bucket into a missing account file and retires both keys", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const emailValue = record("email-only");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };

    const loaded = await loadWithEmail(
      service,
      "email-only-import",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );

    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(valueOf(loaded, RUN_KEY)).toEqual(emailValue);
    expect((await readFile(path, "utf8")).includes('"imported": true')).toBe(
      true,
    );
    expect(await readBody(path)).toEqual(emailValue);
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        emailRetireKey(RUN_KEY, EMAIL_E),
      ]),
    );
    expect(loaded.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("uses the account bucket ahead of its email bucket without deciding the email source", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("canonical-wins");
    const emailValue = record("email-loses");
    const loaded = await loadWithEmail(
      service,
      "canonical-email-precedence",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(own) }),
      {
        email: EMAIL_E,
        values: { [RUN_KEY]: JSON.stringify(emailValue) },
      },
    );

    expect(valueOf(loaded, RUN_KEY)).toEqual(own);
    expect(loaded.retiredEmailKeys).not.toContain(RUN_KEY);
    expect(await retiredList(dir)).toContain(
      `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
    );
    expect(await retiredList(dir)).not.toContain(
      emailRetireKey(RUN_KEY, EMAIL_E),
    );
  });

  it("reports an email decline only after its ledger write commits", async () => {
    const dir = requireDirectory();
    const edit = record("existing-file");
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, edit);
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, "import"));
    const first = start(dir, control);
    await first.service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(record("email-value")) },
    };
    const pending = loadWithEmail(
      first.service,
      "held-email-decline",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    const held = await hold.wait();
    first.clock.advance(OPEN_IMPORT_WAIT_MS);
    const beforeDurable = await pending;
    expect(valueOf(beforeDurable, RUN_KEY)).toEqual(edit);
    expect(beforeDurable.retiredEmailKeys).not.toContain(RUN_KEY);

    const second = start(dir, new FsControl());
    await second.service.load();
    const afterFreshDecline = await loadWithEmail(
      second.service,
      "fresh-email-decline",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(afterFreshDecline, RUN_KEY)).toEqual(edit);
    expect(afterFreshDecline.retiredEmailKeys).toContain(RUN_KEY);

    held.finish(transientIoError());
    await first.fs.settled();
  });

  it("lets an email report find an existing file after the renderer stopped before deciding it", async () => {
    const dir = requireDirectory();
    const existing = record("renderer-stopped");
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, existing);
    const interrupted = start(dir, new FsControl());
    await interrupted.service.load();

    const later = start(dir, new FsControl());
    await later.service.load();
    const loaded = await loadWithEmail(
      later.service,
      "email-after-stopped-renderer",
      ACCOUNT_A,
      scan({}),
      {
        email: EMAIL_E,
        values: { [RUN_KEY]: JSON.stringify(record("too-late-email")) },
      },
    );

    expect(valueOf(loaded, RUN_KEY)).toEqual(existing);
    expect(await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A))).toEqual(
      existing,
    );
    expect(loaded.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("holds an email import against a sibling until its account file commits", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(record("shared-email")) },
    };
    const firstLoad = loadWithEmail(
      service,
      "email-import-account-a",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    const held = await hold.wait();
    let failWrites = true;
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (
        failWrites &&
        path.includes(accountHash(ACCOUNT_A)) &&
        isStoreTemp(path, RUN_FILE)
      ) {
        throw transientIoError();
      }
      return writeFile(path, data);
    };
    held.finish(transientIoError());
    await fs.settled();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    const first = await firstLoad;
    expect(valueOf(first, RUN_KEY)).toEqual(record("shared-email"));

    const sibling = await loadWithEmail(
      service,
      "email-import-account-b-before-commit",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    expect(valueOf(sibling, RUN_KEY)).toBeNull();
    expect(sibling.retiredEmailKeys).not.toContain(RUN_KEY);

    failWrites = false;
    await service.flush();
    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const siblingAfterCommit = await loadWithEmail(
      fresh.service,
      "email-import-account-b-after-commit",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    const ownerAfterCommit = await loadWithEmail(
      fresh.service,
      "email-import-account-a-after-commit",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(siblingAfterCommit, RUN_KEY)).toBeNull();
    expect(valueOf(ownerAfterCommit, RUN_KEY)).toEqual(record("shared-email"));
    expect(ownerAfterCommit.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("declines only known-file email buckets while a ledger read is blocked", async () => {
    const dir = requireDirectory();
    const edit = record("known-file");
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, edit);
    const fs = createTrackedFs(new FsControl());
    const readFile = fs.readFile;
    let ledgerUnavailable = true;
    fs.readFile = async (path) => {
      if (ledgerUnavailable && basename(path) === "import.json") {
        throw transientIoError();
      }
      return readFile(path);
    };
    const { clock, service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const emailImport = {
      email: EMAIL_E,
      values: {
        [RUN_KEY]: JSON.stringify(record("email-for-file")),
        [PINS_KEY]: JSON.stringify(record("email-for-missing-file")),
      },
    };
    const blocked = await loadWithEmail(
      service,
      "blocked-email-decision",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(blocked, RUN_KEY)).toEqual(edit);
    expect(valueOf(blocked, PINS_KEY)).toBeNull();
    expect(blocked.retiredEmailKeys).toEqual([]);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    ledgerUnavailable = false;
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    const retired = await retiredList(dir);
    expect(retired).toContain(`${RUN_KEY}@${accountHash(ACCOUNT_A)}`);
    expect(retired).toContain(emailRetireKey(RUN_KEY, EMAIL_E));
    expect(retired).not.toContain(emailRetireKey(PINS_KEY, EMAIL_E));

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const reopened = await loadWithEmail(
      fresh.service,
      "blocked-email-reopen",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(edit);
    expect(valueOf(reopened, PINS_KEY)).toEqual(
      record("email-for-missing-file"),
    );
    expect(reopened.retiredEmailKeys).toEqual([RUN_KEY, PINS_KEY]);
  });

  it("reports email declines only after a failed ledger write retries", async () => {
    const dir = requireDirectory();
    const edit = record("ledger-write-file");
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, edit);
    const fs = createTrackedFs(new FsControl());
    let ledgerWriteFailed = true;
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (ledgerWriteFailed && isStoreTemp(path, "import")) {
        throw transientIoError();
      }
      return writeFile(path, data);
    };
    const first = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await first.service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(record("email-decline")) },
    };
    const beforeRetry = await loadWithEmail(
      first.service,
      "email-decline-write-fails",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(beforeRetry, RUN_KEY)).toEqual(edit);
    expect(beforeRetry.retiredEmailKeys).toEqual([]);

    const second = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await second.service.load();
    const freshBeforeRetry = await loadWithEmail(
      second.service,
      "email-decline-fresh-before-retry",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(freshBeforeRetry, RUN_KEY)).toEqual(edit);
    expect(freshBeforeRetry.retiredEmailKeys).toEqual([]);

    ledgerWriteFailed = false;
    second.clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    const third = start(dir, new FsControl());
    await third.service.load();
    const afterRetry = await loadWithEmail(
      third.service,
      "email-decline-after-retry",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(afterRetry, RUN_KEY)).toEqual(edit);
    expect(afterRetry.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("leaves email buckets undecided when account files were undiscovered", async () => {
    const dir = requireDirectory();
    const fs = createTrackedFs(new FsControl());
    fs.readdir = async () => {
      throw transientIoError();
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(record("undiscovered-email")) },
    };
    const undiscovered = await loadWithEmail(
      service,
      "email-with-undiscovered-folder",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(undiscovered, RUN_KEY)).toBeNull();
    expect(undiscovered.retiredEmailKeys).toEqual([]);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    const healthy = start(dir, new FsControl());
    await healthy.service.load();
    const imported = await loadWithEmail(
      healthy.service,
      "email-after-folder-recovers",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(imported, RUN_KEY)).toEqual(record("undiscovered-email"));
    expect(imported.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("rebuilds an email source's retirement from the imported file after a lost ledger write", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, "import"));
    const first = start(dir, control);
    await first.service.load();
    const emailValue = record("email-owned-by-a");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const importing = loadWithEmail(
      first.service,
      "email-source-lost-ledger-a",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    const held = await hold.wait();
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await fileExists(path)).toBe(true);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );
    first.clock.advance(OPEN_IMPORT_WAIT_MS);
    const answer = await importing;
    expect(valueOf(answer, RUN_KEY)).toEqual(emailValue);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    held.finish(transientIoError());
    await first.fs.settled();

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-source-rebuilt-before-b",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
    await fresh.service.flush();
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));

    const a = await loadWithEmail(
      fresh.service,
      "email-source-rebuilt-a",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(a, RUN_KEY)).toEqual(emailValue);
  });

  it("imports an email source learned after an empty scan, and after a blocked ledger recovers", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const emailValue = record("email-learned-later");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    await load(service, "email-source-empty-first", ACCOUNT_A, scan({}));
    const loadedLater = await loadWithEmail(
      service,
      "email-source-second-scan",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(loadedLater, RUN_KEY)).toEqual(emailValue);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readFile(path, "utf8")).toContain('"imported": true');
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );
    await service.flush();
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        emailRetireKey(RUN_KEY, EMAIL_E),
      ]),
    );

    const blockedDir = join(dir, "blocked-ledger");
    const blockedFs = createTrackedFs(new FsControl());
    const readOriginal = blockedFs.readFile;
    let ledgerUnavailable = true;
    blockedFs.readFile = async (file) => {
      if (ledgerUnavailable && basename(file) === "import.json") {
        throw transientIoError();
      }
      return readOriginal(file);
    };
    const blocked = startWithFs(blockedDir, blockedFs, DESKTOP_STATE_ROUTES);
    await blocked.service.load();
    await load(
      blocked.service,
      "email-blocked-empty-first",
      ACCOUNT_A,
      scan({}),
    );
    const leftUndecided = await loadWithEmail(
      blocked.service,
      "email-blocked-second-scan",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(leftUndecided, RUN_KEY)).toBeNull();
    expect(leftUndecided.retiredEmailKeys).toEqual([]);
    expect(await fileExists(join(blockedDir, "import.json"))).toBe(false);

    ledgerUnavailable = false;
    const recovered = start(blockedDir, new FsControl());
    await recovered.service.load();
    const importedAfterRecovery = await loadWithEmail(
      recovered.service,
      "email-blocked-healthy-reopen",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(importedAfterRecovery, RUN_KEY)).toEqual(emailValue);
    expect(
      await readFile(accountPath(blockedDir, RUN_FILE, ACCOUNT_A), "utf8"),
    ).toContain(`"importedFrom": "${emailHash(EMAIL_E)}"`);
    await recovered.service.flush();
    expect(await retiredList(blockedDir)).toContain(
      emailRetireKey(RUN_KEY, EMAIL_E),
    );
  });

  it("keeps an email source retired when sign-out follows a failed import write", async () => {
    const dir = requireDirectory();
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (
        path.includes(accountHash(ACCOUNT_A)) &&
        isStoreTemp(path, RUN_FILE)
      ) {
        throw transientIoError();
      }
      return writeFile(path, data);
    };
    const emailValue = record("email-failed-before-sign-out");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const importing = loadWithEmail(
      service,
      "email-failed-before-sign-out",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    await fs.settled();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    const beforeRetirement = await importing;
    expect(valueOf(beforeRetirement, RUN_KEY)).toEqual(emailValue);
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-a-after-email-write-failure",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-source-retired-before-b",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
    expect(b.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("keeps a deleted record's email source through a re-creation while the ledger cannot be written", async () => {
    const dir = requireDirectory();
    const fs = createTrackedFs(new FsControl());
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (isStoreTemp(path, "import")) throw transientIoError();
      return writeFile(path, data);
    };
    const { clock, service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const importedValue = record("email-x-original");
    const emailImportX = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(importedValue) },
    };
    const firstLoad = loadWithEmail(
      service,
      "email-x-sticky-first-load",
      ACCOUNT_A,
      scan({}),
      emailImportX,
    );
    await fs.settled();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    const imported = await firstLoad;
    expect(valueOf(imported, RUN_KEY)).toEqual(importedValue);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );

    let accepted = false;
    await service.retireAccount({
      requestId: "email-x-sticky-retire",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    expect(await fileExists(path)).toBe(true);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );

    const readmitted = await load(
      service,
      "email-x-sticky-readmit",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(readmitted, RUN_KEY)).toBeNull();
    const recreatedValue = record("email-x-recreated");
    await service.setItem({
      requestId: "email-x-sticky-recreate",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: recreatedValue,
    });
    await clockAdvance(clock, fs);
    expect(await readBody(path)).toEqual(recreatedValue);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );

    const freshFs = createTrackedFs(new FsControl());
    const freshWriteFile = freshFs.writeFile;
    freshFs.writeFile = async (file, data) => {
      if (isStoreTemp(file, "import")) throw transientIoError();
      return freshWriteFile(file, data);
    };
    const fresh = startWithFs(dir, freshFs, DESKTOP_STATE_ROUTES);
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-x-sticky-b-first",
      ACCOUNT_B,
      scan({}),
      emailImportX,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
  });

  it("waits for the email source's retirement when the record's key is already on disk", async () => {
    const dir = requireDirectory();
    const fs = createTrackedFs(new FsControl());
    let failRecordWrites = true;
    let failLedgerWrites = false;
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (failLedgerWrites && isStoreTemp(path, "import")) {
        throw transientIoError();
      }
      if (
        failRecordWrites &&
        path.includes(accountHash(ACCOUNT_A)) &&
        isStoreTemp(path, RUN_FILE)
      ) {
        throw transientIoError();
      }
      return writeFile(path, data);
    };
    const { clock, service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const emailValueX = record("email-x-pending-record");
    const emailImportX = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValueX) },
    };
    const firstLoad = loadWithEmail(
      service,
      "email-x-uncommitted-first-load",
      ACCOUNT_A,
      scan({}),
      emailImportX,
    );
    await fs.settled();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    const failedWriteLoad = await firstLoad;
    expect(valueOf(failedWriteLoad, RUN_KEY)).toEqual(emailValueX);
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);

    const emailValueY = record("email-y-declined");
    const emailImportY = {
      email: EMAIL_Y,
      values: { [RUN_KEY]: JSON.stringify(emailValueY) },
    };
    const declined = await loadWithEmail(
      service,
      "email-y-decline-after-record-write-attempt",
      ACCOUNT_A,
      scan({}),
      emailImportY,
    );
    expect(valueOf(declined, RUN_KEY)).toEqual(emailValueX);
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        emailRetireKey(RUN_KEY, EMAIL_Y),
      ]),
    );
    expect(await retiredList(dir)).not.toContain(
      emailRetireKey(RUN_KEY, EMAIL_E),
    );

    failRecordWrites = false;
    failLedgerWrites = true;
    await clockAdvance(clock, fs);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readBody(path)).toEqual(emailValueX);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );
    expect(await retiredList(dir)).not.toContain(
      emailRetireKey(RUN_KEY, EMAIL_E),
    );

    let accepted = false;
    await service.retireAccount({
      requestId: "email-x-owed-retirement",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    expect(await fileExists(path)).toBe(true);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );

    const fresh = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-x-owed-b-first",
      ACCOUNT_B,
      scan({}),
      emailImportX,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
  });

  it("a failed account scan imports nothing and answers every key unset", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();

    const loaded = await load(service, "load-failed", ACCOUNT_A, {
      kind: "failed",
    });

    expect(valueOf(loaded, RUN_KEY)).toBeNull();
    expect(valueOf(loaded, PINS_KEY)).toBeNull();
    expect(loaded.retiredKeys).toEqual([]);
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
    const report = scan({ [RUN_KEY]: JSON.stringify(imported) });
    const loading = load(service, "load-pending", ACCOUNT_A, report);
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

    const again = await load(service, "load-after-remove", ACCOUNT_A, report);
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
      scan({ [RUN_KEY]: JSON.stringify(own) }),
    );
    const second = await load(
      service,
      "load-after-clear-b",
      ACCOUNT_B,
      scan({ [PINS_KEY]: JSON.stringify(own) }),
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

  it("reports retiredKeys only after the import commit", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const own = record("own-retired");
    const pins = record("pins-retired");
    const loading = load(
      service,
      "load-before-commit",
      ACCOUNT_A,
      scan({
        [RUN_KEY]: JSON.stringify(own),
        [PINS_KEY]: JSON.stringify(pins),
      }),
    );
    const held = await hold.wait();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    const beforeCommit = await loading;

    expect(valueOf(beforeCommit, RUN_KEY)).toEqual(own);
    expect(valueOf(beforeCommit, PINS_KEY)).toEqual(pins);
    expect(beforeCommit.retiredKeys).toEqual([]);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    held.finish(null);
    await fs.settled();
    const afterCommit = await load(
      service,
      "load-after-commit",
      ACCOUNT_A,
      scan({}),
    );

    expect(afterCommit.retiredKeys).toEqual([RUN_KEY, PINS_KEY]);
    const retired = await retiredList(dir);
    expect(retired).toEqual([
      `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
      `${PINS_KEY}@${accountHash(ACCOUNT_A)}`,
    ]);
    expect(retired.join("\n")).not.toContain("@email-");
  });

  it("returns null and imports nothing when admit answers false", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("refused-import");

    const loaded = await service.loadAccount({
      requestId: "load-refused",
      accountId: ACCOUNT_A,
      importReport: scan({ [RUN_KEY]: JSON.stringify(own) }),
      emailImport: null,
      admit: () => false,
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
      scan({}),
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
      importReport: scan({ [RUN_KEY]: JSON.stringify(own) }),
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => false,
    });

    expect(loaded).toBeNull();
    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    const again = await load(
      restarted.service,
      "reopen-kept",
      ACCOUNT_A,
      scan({}),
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
