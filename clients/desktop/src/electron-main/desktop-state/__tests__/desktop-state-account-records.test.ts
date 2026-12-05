import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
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
import type {
  CredentialAccountRetirement,
  CredentialRetirementHistory,
} from "@traycer/protocol/config/credentials-wal";
import { DesktopPreferredHostStore } from "../../selection/preferred-host-store";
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
  keptReceipts,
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

it("carries import and account evidence through an index rewrite and restart", async () => {
  const dir = requireDirectory();
  const importFile = join(dir, "import.json");
  const evidence = {
    draftImagesFrom: 1,
    legacyMarks: { sends: { generation: 2, state: "imported" } },
    receiptsJudgedThrough: 11,
    accountsProven: { through: 7, accounts: [accountHash(ACCOUNT_A)] },
  };
  await writeFile(
    importFile,
    JSON.stringify({
      formatVersion: 1,
      body: [],
      clearGeneration: 3,
      clearCutoff: 3,
      recordCutoffs: {},
      clearFiles: [],
      ...evidence,
    }),
  );
  const { service } = start(dir, new FsControl());
  await service.load();
  await service.clear({ requestId: "first-clear" });
  await service.flush();

  const { service: reopened } = start(dir, new FsControl());
  await reopened.load();
  expect(reopened.clearFence()).toMatchObject({
    generation: 4,
    imagesFrom: evidence.draftImagesFrom,
  });
  await reopened.clear({ requestId: "second-clear" });
  await reopened.flush();
  const saved: unknown = JSON.parse(await readFile(importFile, "utf8"));
  expect(saved).toMatchObject({ clearGeneration: 5, ...evidence });
});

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

/** The service's private record of the keys its last certain ledger write holds. */
function retiredOnDisk(service: DesktopStateService): readonly string[] {
  const ledger: unknown = Reflect.get(service, "ledger");
  if (typeof ledger !== "object" || ledger === null) {
    throw new Error("service has no ledger");
  }
  const keys: unknown = Reflect.get(ledger, "retiredOnDisk");
  if (!(keys instanceof Set)) throw new Error("ledger has no retiredOnDisk");
  const list: string[] = [];
  for (const key of keys) {
    if (typeof key !== "string")
      throw new Error("retiredOnDisk holds a non-key");
    list.push(key);
  }
  return list.toSorted();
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
  expect(accountRoutes).toHaveLength(6);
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
  it("leaves the harness memory file untouched when a later pick remembers the same model and effort", async () => {
    const dir = requireDirectory();
    const file = "composer-harness-memory";
    const disk = createTrackedFs(new FsControl());
    let writes = 0;
    const { service } = startWithFs(
      dir,
      {
        ...disk,
        async writeFile(path, data) {
          if (isStoreTemp(path, file)) writes += 1;
          await disk.writeFile(path, data);
        },
      },
      accountRoutes,
    );
    await service.load();
    await load(service, "empty-scan", ACCOUNT_A, scan({}));
    const remember = (updatedAt: number, reasoningEffort: string) =>
      service.setItem({
        requestId: `remember-${updatedAt}`,
        id: {
          key: "traycer-gui-app:composer-harness-memory",
          accountId: ACCOUNT_A,
        },
        edit: {
          version: 3,
          fields: [],
          operation: {
            kind: "harness-model",
            hostId: "host-a",
            updatedAt,
            settings: {
              harnessId: "claude",
              model: "sonnet",
              permissionMode: "auto_accept_edits",
              reasoningEffort,
              serviceTier: null,
              agentMode: "regular",
              profileId: null,
              ultracode: false,
            },
          },
        },
      });
    await remember(100, "medium");
    await service.flush();
    const path = accountPath(dir, file, ACCOUNT_A);
    const saved = await readFile(path);
    const before = writes;

    expect((await remember(200, "medium")).outcome).toBe("unchanged");
    await service.flush();
    expect(writes).toBe(before);
    expect(await readFile(path)).toEqual(saved);

    expect((await remember(300, "high")).outcome).toBe("applied");
    await service.flush();
    expect(await readFile(path, "utf8")).toContain('"updatedAt": 300');
  });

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

  it("holds no superseded sign-out receipt in memory across repeated sign-out and sign-in", async () => {
    const dir = requireDirectory();
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    for (let round = 1; round <= 6; round += 1) {
      await service.setItem({
        requestId: `signed-in-${round}`,
        id: { key: RUN_KEY, accountId: ACCOUNT_A },
        value: record(`signed-in-${round}`),
      });
      await clockAdvance(clock, fs);
      await service.retireAccount({
        requestId: `sign-out-${round}`,
        accountId: ACCOUNT_A,
        retirementId: `receipt-${round}`,
        accepted: () => undefined,
      });
      await clockAdvance(clock, fs);
      service.acknowledgeRendererRetirements([
        { accountHash: accountHash(ACCOUNT_A), id: `receipt-${round}` },
      ]);
      await clockAdvance(clock, fs);
    }
    const onDisk = await retiredList(dir);
    expect(onDisk.filter((key) => key.startsWith("renderer-receipt."))).toEqual(
      [`renderer-receipt.${accountHash(ACCOUNT_A)}.receipt-6`],
    );
    // What main believes is on disk is what import.json proves, not every
    // receipt it ever wrote.
    expect(retiredOnDisk(service)).toEqual(onDisk);
  });

  it("keeps a WAL gap's fence when it overtakes another account's cutoff write", async () => {
    const dir = requireDirectory();
    // B's is the only receipt left to commit.
    await seedRetiredReceipts(dir, droppedHistory().receipts.slice(1));
    const control = new FsControl();
    const { service } = start(dir, control);
    await service.load();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, "import"));
    const signedOutB = service.retireAccount({
      requestId: "receipt-b",
      accountId: ACCOUNT_B,
      retirementId: "receipt-b",
      accepted: () => undefined,
    });
    const pending = await hold.wait();
    // The gap is judged while B's cutoff write, begun before it, is held.
    const gap = service.observeAccountRetirements(droppedHistory());
    pending.finish(null);
    await Promise.all([signedOutB, gap]);
    await service.flush();

    const reopened = start(dir, new FsControl()).service;
    await reopened.load();
    await reopened.observeAccountRetirements(droppedHistory());
    const loaded = await load(
      reopened,
      "after-gap",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(record("before-missed-sign-out")) }),
    );
    expect(valueOf(loaded, RUN_KEY)).toBeNull();
    await reopened.flush();
  });

  it("answers no account choice for an account the WAL cannot prove until it is retired", async () => {
    const dir = requireDirectory();
    await seedRetiredReceipts(dir, droppedHistory().receipts);
    const { service } = start(dir, new FsControl());
    const preferred = new DesktopPreferredHostStore(
      join(dir, "desktop-preferred-host.json"),
      new RecordingLogger(),
    );
    // A's only trace on this machine is its old preferred host.
    expect(preferred.save(ACCOUNT_A, "old-host")).toEqual({ ok: true });
    preferred.fenceByRetirement((accountId) =>
      service.accountChoiceRetirementCutoff(accountId),
    );
    await service.load();
    await service.observeAccountRetirements(droppedHistory());

    expect(await service.legacyLandingEligibility(ACCOUNT_A)).toBe("pending");
    expect(preferred.load(ACCOUNT_A)).toBeNull();
    await service.flush();

    expect(await service.legacyLandingEligibility(ACCOUNT_A)).toBe("retired");
    expect(preferred.load(ACCOUNT_A)).toBeNull();
    // A choice made after the retirement is A's own.
    expect(preferred.save(ACCOUNT_A, "new-host")).toEqual({ ok: true });
    expect(preferred.load(ACCOUNT_A)).toBe("new-host");
  });

  it.each([
    { gap: "still pending", written: false },
    { gap: "already written", written: true },
  ])(
    "keeps a WAL gap's fence, $gap, on a preferred host that Clear leaves on disk",
    async ({ written }) => {
      const dir = requireDirectory();
      await seedRetiredReceipts(dir, droppedHistory().receipts);
      const fs = createTrackedFs(new FsControl());
      const writeFile = fs.writeFile;
      let refuseGapWrites = !written;
      let refusedGapWrites = 0;
      // Refusing every ledger write that carries the gap leaves it pending
      // until Clear writes it.
      fs.writeFile = async (path, data) => {
        if (
          refuseGapWrites &&
          isStoreTemp(path, "import") &&
          String(data).includes('"accountsProven": {')
        ) {
          refusedGapWrites += 1;
          throw Object.assign(new Error("gap write refused"), { code: "EIO" });
        }
        return writeFile(path, data);
      };
      const { service } = startWithFs(dir, fs, routes);
      const standalone = join(dir, "standalone");
      await mkdir(standalone);
      const file = join(standalone, "desktop-preferred-host.json");
      const writer = new DesktopPreferredHostStore(file, new RecordingLogger());
      expect(writer.save(ACCOUNT_A, "retired-host")).toEqual({ ok: true });
      // The preferred-host file cannot be read while the gap is judged, so its
      // accounts cannot be listed for retirement.
      const aside = join(standalone, "parked-preferred-host.json");
      await rename(file, aside);
      await mkdir(file);
      const preferred = new DesktopPreferredHostStore(
        file,
        new RecordingLogger(),
      );
      const cutoff = (accountId: string) =>
        service.accountChoiceRetirementCutoff(accountId);
      preferred.fenceByRetirement(cutoff);
      const stop = service.onRetirementLifetimeChanged(() =>
        preferred.pruneRetired(cutoff),
      );
      try {
        await service.load();
        await service.observeAccountRetirements(droppedHistory());
        expect(preferred.pruneRetired(cutoff)).toBe(false);
        if (written) {
          const ledger: unknown = JSON.parse(
            await readFile(join(dir, "import.json"), "utf8"),
          );
          expect(ledger).toMatchObject({
            receiptsJudgedThrough: 66,
            accountsProven: {
              through: 2,
              accounts: expect.arrayContaining([accountHash(ACCOUNT_B)]),
            },
          });
        } else {
          expect(refusedGapWrites).toBeGreaterThan(0);
          const ledger: unknown = JSON.parse(
            await readFile(join(dir, "import.json"), "utf8"),
          );
          expect(ledger).not.toHaveProperty("accountsProven");
        }
        refuseGapWrites = false;
        await service.clear({ requestId: "clear" });
        await service.flush();
        await rm(file, { recursive: true });
        await rename(aside, file);
        preferred.pruneRetired(cutoff);
        expect(preferred.load(ACCOUNT_A)).toBeNull();
        await service.flush();
        // A choice made after the retirement is A's own.
        expect(preferred.save(ACCOUNT_A, "new-host")).toEqual({ ok: true });
        expect(preferred.load(ACCOUNT_A)).toBe("new-host");
      } finally {
        stop();
      }
    },
  );

  it.each([
    { path: "without a Clear", clear: false },
    { path: "across a Clear", clear: true },
  ])(
    "keeps a choice made after a gap's retirement, $path, when a restart meets the same gap unjudged",
    async ({ clear }) => {
      const dir = requireDirectory();
      await seedRetiredReceipts(dir, droppedHistory().receipts);
      const file = join(dir, "desktop-preferred-host.json");
      const fs = createTrackedFs(new FsControl());
      const writeFile = fs.writeFile;
      // The judged mark never lands, so the next launch judges the same gap.
      fs.writeFile = async (path, data) => {
        if (
          isStoreTemp(path, "import") &&
          String(data).includes('"receiptsJudgedThrough": 66')
        )
          throw Object.assign(new Error("judged mark refused"), {
            code: "EIO",
          });
        return writeFile(path, data);
      };
      const { service } = startWithFs(dir, fs, routes);
      const preferred = new DesktopPreferredHostStore(
        file,
        new RecordingLogger(),
      );
      preferred.fenceByRetirement((accountId) =>
        service.accountChoiceRetirementCutoff(accountId),
      );
      await service.load();
      await service.observeAccountRetirements(droppedHistory());
      if (clear) await service.clear({ requestId: "clear" });
      // A, unproven, is retired at its first choice read.
      expect(preferred.load(ACCOUNT_A)).toBeNull();
      await service.flush();
      expect(preferred.save(ACCOUNT_A, "new-host")).toEqual({ ok: true });
      const ledger: unknown = JSON.parse(
        await readFile(join(dir, "import.json"), "utf8"),
      );
      expect(ledger).toMatchObject({
        receiptsJudgedThrough: 0,
        accountsProven: {
          through: 2,
          accounts: expect.arrayContaining([accountHash(ACCOUNT_A)]),
        },
      });

      const restarted = start(dir, new FsControl()).service;
      const reopened = new DesktopPreferredHostStore(
        file,
        new RecordingLogger(),
      );
      const cutoff = (accountId: string) =>
        restarted.accountChoiceRetirementCutoff(accountId);
      reopened.fenceByRetirement(cutoff);
      await restarted.load();
      await restarted.observeAccountRetirements(droppedHistory());
      reopened.pruneRetired(cutoff);
      await restarted.flush();
      reopened.pruneRetired(cutoff);
      expect(reopened.load(ACCOUNT_A)).toBe("new-host");
    },
  );

  it("unlinks a transient read-error account file on retirement, and a later write starts a new record", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);
    const blockedPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await fileExists(blockedPath)).toBe(true);

    const fs = createTrackedFs(new FsControl());
    const readFile = fs.readFile;
    let failRead = true;
    fs.readFile = async (path) => {
      if (failRead && path === blockedPath) {
        failRead = false;
        throw transientIoError();
      }
      return readFile(path);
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
    await service.flush();
    for (const route of accountRoutes) {
      expect(await fileExists(accountPath(dir, route.file, ACCOUNT_A))).toBe(
        false,
      );
    }

    // The cutoff made the unread file moot: a write after it is a new record.
    const written = record("same-launch-write");
    await service.setItem({
      requestId: "write-after-retirement",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: written,
    });
    await service.flush();
    const fresh = await loadFreshAccount(dir);
    for (const route of accountRoutes) {
      expect(valueOf(fresh, route.key)).toEqual(
        route.key === RUN_KEY ? written : null,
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

  it("declines the email bucket when the account's own bucket wins", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("canonical-wins");
    const emailValue = record("email-loses");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const loaded = await loadWithEmail(
      service,
      "canonical-email-precedence",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(own) }),
      emailImport,
    );

    expect(valueOf(loaded, RUN_KEY)).toEqual(own);
    expect(loaded.retiredEmailKeys).toContain(RUN_KEY);
    expect(await retiredList(dir)).toContain(
      `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
    );
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));

    const other = await loadWithEmail(
      service,
      "email-declined-for-account-b",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    expect(valueOf(other, RUN_KEY)).toBeNull();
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

  it("declines the account's email bucket despite a blocked ledger and B opening first", async () => {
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
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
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
      scan({ [RUN_KEY]: JSON.stringify(record("a-legacy-own")) }),
      emailImport,
    );
    ledgerUnavailable = false;
    await service.retireAccount({
      requestId: "recover-through-retirement",
      accountId: "another-account",
      accepted: () => undefined,
    });
    await service.flush();
    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "other-account-first-after-recovery",
      ACCOUNT_B,
      scan({}),
      { email: EMAIL_E, values: { [RUN_KEY]: emailImport.values[RUN_KEY] } },
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
    expect(valueOf(blocked, RUN_KEY)).toBeNull();
    expect(valueOf(blocked, PINS_KEY)).toBeNull();
    expect(blocked.retiredEmailKeys).toEqual([]);
    const retired = await retiredList(dir);
    expect(retired).toContain(`${RUN_KEY}@${accountHash(ACCOUNT_A)}`);
    expect(retired).toContain(emailRetireKey(RUN_KEY, EMAIL_E));
    expect(retired).toContain(emailRetireKey(PINS_KEY, EMAIL_E));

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
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));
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

  it("reads account files and email buckets by name when the folder cannot be listed", async () => {
    const dir = requireDirectory();
    const missingDir = join(dir, "email-file-missing");
    const missingFs = createTrackedFs(new FsControl());
    missingFs.readdir = async () => {
      throw transientIoError();
    };
    const missingService = startWithFs(
      missingDir,
      missingFs,
      DESKTOP_STATE_ROUTES,
    );
    await missingService.service.load();
    const emailValue = record("undiscovered-email");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const imported = await loadWithEmail(
      missingService.service,
      "email-with-undiscovered-folder-and-no-file",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(imported, RUN_KEY)).toEqual(emailValue);
    expect(imported.retiredEmailKeys).toContain(RUN_KEY);
    expect(
      await readBody(accountPath(missingDir, RUN_FILE, ACCOUNT_A)),
    ).toEqual(emailValue);

    const existingDir = join(dir, "email-file-present");
    const accountValue = record("undiscovered-account-file");
    await seedAccountRecord(existingDir, ACCOUNT_A, RUN_KEY, accountValue);
    const existingFs = createTrackedFs(new FsControl());
    existingFs.readdir = async () => {
      throw transientIoError();
    };
    const existingService = startWithFs(
      existingDir,
      existingFs,
      DESKTOP_STATE_ROUTES,
    );
    await existingService.service.load();
    const declined = await loadWithEmail(
      existingService.service,
      "email-with-undiscovered-folder-and-file",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(declined, RUN_KEY)).toEqual(accountValue);
    expect(declined.retiredEmailKeys).toContain(RUN_KEY);
    expect(
      await readBody(accountPath(existingDir, RUN_FILE, ACCOUNT_A)),
    ).toEqual(accountValue);
  });

  it("reads an account's files by name when the folder cannot be listed", async () => {
    const dir = requireDirectory();
    const first = createTrackedFs(new FsControl());
    let failLedgerWrites = true;
    const firstWriteFile = first.writeFile;
    first.writeFile = async (path, data) => {
      if (failLedgerWrites && isStoreTemp(path, "import")) {
        throw transientIoError();
      }
      return firstWriteFile(path, data);
    };
    const launchOne = startWithFs(dir, first, DESKTOP_STATE_ROUTES);
    await launchOne.service.load();
    const importedValue = record("marked-before-unlisted-launch");
    const importing = load(
      launchOne.service,
      "unlisted-run-import-launch-one",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(importedValue) }),
    );
    await first.settled();
    launchOne.clock.advance(OPEN_IMPORT_WAIT_MS);
    await first.settled();
    const marked = await importing;
    expect(valueOf(marked, RUN_KEY)).toEqual(importedValue);
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const pinsPath = accountPath(dir, PINS_FILE, ACCOUNT_A);
    expect(await readFile(runPath, "utf8")).toContain('"imported": true');
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    const pinsValue = record("pins-before-unlisted-launch");
    await launchOne.service.setItem({
      requestId: "unlisted-pins-launch-one",
      id: { key: PINS_KEY, accountId: ACCOUNT_A },
      value: pinsValue,
    });
    await clockAdvance(launchOne.clock, first);
    expect(await readBody(pinsPath)).toEqual(pinsValue);
    failLedgerWrites = false;

    const secondFs = createTrackedFs(new FsControl());
    const readdir = secondFs.readdir;
    let failListing = true;
    secondFs.readdir = async (path) => {
      if (failListing) {
        failListing = false;
        throw transientIoError();
      }
      return readdir(path);
    };
    const launchTwo = startWithFs(dir, secondFs, DESKTOP_STATE_ROUTES);
    await launchTwo.service.load();
    const loaded = await load(
      launchTwo.service,
      "unlisted-run-load-launch-two",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(loaded, RUN_KEY)).toEqual(importedValue);
    expect(valueOf(loaded, PINS_KEY)).toEqual(pinsValue);
    expect(await retiredList(dir)).toContain(
      `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
    );

    const edit = record("edit-while-folder-unlisted");
    await launchTwo.service.setItem({
      requestId: "unlisted-run-edit-launch-two",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: edit,
    });
    await clockAdvance(launchTwo.clock, secondFs);
    expect(await readBody(runPath)).toEqual(edit);

    const launchThree = start(dir, new FsControl());
    await launchThree.service.load();
    const reopened = await load(
      launchThree.service,
      "unlisted-run-load-launch-three",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(edit);
    expect(valueOf(reopened, PINS_KEY)).toEqual(pinsValue);
    expect(reopened.retiredKeys).toContain(RUN_KEY);
    expect(await readBody(runPath)).toEqual(edit);
  });

  it("waits for a held by-name account read past the open import budget", async () => {
    const dir = requireDirectory();
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, record("saved-run"));
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const fs = createTrackedFs(new FsControl());
    const readdir = fs.readdir;
    const readFile = fs.readFile;
    const readStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    fs.readdir = async () => {
      throw transientIoError();
    };
    fs.readFile = async (path) => {
      if (path === runPath) {
        readStarted.resolve();
        await releaseRead.promise;
      }
      return readFile(path);
    };
    const first = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    const schedule = first.clock.schedule.bind(first.clock);
    first.clock.schedule = (delayMs, callback) => {
      const timer = schedule(delayMs, callback);
      if (
        first.clock.now() >= START_MS + OPEN_IMPORT_WAIT_MS &&
        delayMs === 0
      ) {
        first.clock.advance(0);
      }
      return timer;
    };
    await first.service.load();
    const loading = load(
      first.service,
      "held-unlisted-run",
      ACCOUNT_A,
      scan({}),
    );
    let answered = false;
    void loading.then(() => {
      answered = true;
    });
    await readStarted.promise;
    first.clock.advance(OPEN_IMPORT_WAIT_MS);
    first.clock.advance(0);
    // Past the budget the load is still waiting on the held read.
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    expect(answered).toBe(false);
    releaseRead.resolve();

    const answer = await loading;
    expect(valueOf(answer, RUN_KEY)).toEqual(record("saved-run"));

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const reopened = await load(
      fresh.service,
      "reopen-unlisted-run",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(record("saved-run"));
  });

  it("answers an unlisted marked account read while its recovered ledger write is held", async () => {
    const dir = requireDirectory();
    const seed = start(dir, new FsControl());
    await seed.service.load();
    const saved = record("marked-account-with-lost-ledger");
    await load(
      seed.service,
      "seed-marked-account-with-lost-ledger",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(saved) }),
    );
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readFile(runPath, "utf8")).toContain('"imported": true');
    await seed.service.flush();
    await rm(join(dir, "import.json"), { force: true });

    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, "import"));
    const fs = createTrackedFs(control);
    fs.readdir = async () => {
      throw transientIoError();
    };
    const unlisted = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    const serviceBudgetScheduled = Promise.withResolvers<void>();
    const schedule = unlisted.clock.schedule.bind(unlisted.clock);
    let observedServiceBudget = false;
    unlisted.clock.schedule = (delayMs, callback) => {
      const timer = schedule(delayMs, callback);
      if (!observedServiceBudget && delayMs === OPEN_IMPORT_WAIT_MS) {
        observedServiceBudget = true;
        serviceBudgetScheduled.resolve();
      }
      return timer;
    };
    await unlisted.service.load();
    const loading = load(
      unlisted.service,
      "load-marked-account-with-held-ledger",
      ACCOUNT_A,
      scan({}),
    );
    const held = await hold.wait();
    const fallback = Promise.withResolvers<void>();
    schedule(OPEN_IMPORT_WAIT_MS + 1, () => fallback.resolve());
    unlisted.clock.advance(OPEN_IMPORT_WAIT_MS + 1);
    const returnedWithinBudget = await Promise.race([
      serviceBudgetScheduled.promise.then(() => true),
      fallback.promise.then(() => false),
    ]);
    if (!returnedWithinBudget) {
      held.finish(null);
      expect(returnedWithinBudget).toBe(true);
      return;
    }
    const answered = await loading;
    expect(valueOf(answered, RUN_KEY)).toEqual(saved);

    held.finish(null);
    await unlisted.service.flush();
    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const reopened = await load(
      fresh.service,
      "reopen-marked-account-with-held-ledger",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(saved);
    expect(reopened.retiredKeys).toContain(RUN_KEY);
  });

  it("keeps an unreadable account file blocked when the folder cannot be listed", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const originalRun = await readBody(runPath);
    const fs = createTrackedFs(new FsControl());
    const readFile = fs.readFile;
    const readdir = fs.readdir;
    fs.readdir = async () => {
      throw transientIoError();
    };
    fs.readFile = async (path) => {
      if (path === runPath) throw transientIoError();
      return readFile(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const loaded = await load(
      service,
      "unlisted-run-read-error",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(loaded, RUN_KEY)).toBeNull();
    expect(valueOf(loaded, PINS_KEY)).toEqual(record(`on-disk-${PINS_KEY}`));

    const edit = record("blocked-unlisted-edit");
    await service.setItem({
      requestId: "blocked-unlisted-run-edit",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: edit,
    });
    await service.flush();
    expect(await readBody(runPath)).toEqual(originalRun);
  });

  it("imports an account bucket for a missing file under an unlisted folder", async () => {
    const dir = requireDirectory();
    const fs = createTrackedFs(new FsControl());
    fs.readdir = async () => {
      throw transientIoError();
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const ownValue = record("unlisted-folder-own-bucket");
    const loaded = await load(
      service,
      "unlisted-folder-missing-file-import",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(ownValue) }),
    );
    expect(valueOf(loaded, RUN_KEY)).toEqual(ownValue);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readBody(path)).toEqual(ownValue);
    expect(await readFile(path, "utf8")).toContain('"imported": true');
  });

  it("holds an unlisted account's pre-clear file while unlink is owed", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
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
    let failUnlink = true;
    const unlink = fs.unlink;
    fs.unlink = async (path) => {
      if (failUnlink && path === runPath) throw transientIoError();
      await unlink(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    await expect(
      service.clear({ requestId: "unlisted-clear-sweep" }),
    ).resolves.toMatchObject({ requestId: "unlisted-clear-sweep" });
    expect(await fileExists(runPath)).toBe(true);

    const whileOwed = await load(
      service,
      "unlisted-load-during-clear-sweep",
      ACCOUNT_A,
      { kind: "failed" },
    );
    expect(valueOf(whileOwed, RUN_KEY)).toBeNull();

    failUnlink = false;
    await service.flush();
    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const afterSweep = await load(
      fresh.service,
      "unlisted-load-after-clear-sweep",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(afterSweep, RUN_KEY)).toBeNull();
    expect(await fileExists(runPath)).toBe(false);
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

  it("keeps a re-entry edit and its email provenance after a sign-out unlink fails", async () => {
    const dir = requireDirectory();
    const fs = createTrackedFs(new FsControl());
    let failLedger = true;
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (failLedger && isStoreTemp(path, "import")) throw transientIoError();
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

    failLedger = false;
    const unlink = fs.unlink;
    fs.unlink = async (file) => {
      if (file === path) throw transientIoError();
      await unlink(file);
    };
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

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-x-sticky-b-first",
      ACCOUNT_B,
      scan({}),
      emailImportX,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
    const reopened = await load(
      fresh.service,
      "re-entry-reopen",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(recreatedValue);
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
      clearRevision: 0,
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

  it("keeps every account's records and the ledger when import.json reads again after a launch it could not, with sign-out receipts in the WAL", async () => {
    const dir = requireDirectory();
    const receipts: CredentialAccountRetirement[] = [];
    const startWithReceipts = (fs: TrackedFs): Harness =>
      startReadingReceipts(dir, fs, receipts);
    const pins = (
      selections: Record<string, string>,
    ): DesktopStateRecordValue => ({
      version: 1,
      state: { selections },
    });

    // Launch 1: A and B each signed out once, then signed in again and saved.
    const first = startWithReceipts(createTrackedFs(new FsControl()));
    await first.service.load();
    for (const accountId of [ACCOUNT_A, ACCOUNT_B]) {
      receipts.push({
        accountHash: accountHash(accountId),
        id: `signed-out-${accountId}`,
        epoch: receipts.length + 1,
      });
      await first.service.observeAccountRetirements(
        keptReceipts([...receipts]),
      );
      await first.service.flush();
      await first.service.setItem({
        requestId: `saved-run-${accountId}`,
        id: { key: RUN_KEY, accountId },
        value: record(`saved-${accountId}`),
      });
      await first.service.setItem({
        requestId: `saved-pins-${accountId}`,
        id: { key: PINS_KEY, accountId },
        value: pins({ saved: `host-${accountId}` }),
      });
    }
    await first.service.flush();
    const ledgerBefore = await ledgerFields(dir);
    expect(ledgerBefore.accountRetirements).toEqual({
      [accountHash(ACCOUNT_A)]: `signed-out-${ACCOUNT_A}`,
      [accountHash(ACCOUNT_B)]: `signed-out-${ACCOUNT_B}`,
    });

    // Launch 2: import.json cannot be read; each of A's two windows picks.
    const ledger = unreadableLedger();
    const second = startWithReceipts(ledger.fs);
    const fences: string[] = [];
    second.service.onAccountFence((fence) => fences.push(fence.kind));
    await second.service.load();
    await load(second.service, "window-1-a", ACCOUNT_A, scan({}));
    await load(second.service, "window-2-a", ACCOUNT_A, scan({}));
    for (const windowId of ["window-1", "window-2"]) {
      const answer = await second.service.setPins({
        requestId: `fault-pick-${windowId}`,
        id: { key: PINS_KEY, accountId: ACCOUNT_A },
        version: 1,
        changes: [{ surfaceKey: windowId, hostId: `fault-${windowId}` }],
        clearRevision: 0,
      });
      expect(answer.outcome).toBe("held");
    }

    ledger.recover();
    await second.service.flush();
    // Windows are told of no sign-out: none happened.
    expect(fences).not.toContain("retirement");

    const expected = {
      [ACCOUNT_A]: {
        run: record(`saved-${ACCOUNT_A}`),
        pins: pins({
          saved: `host-${ACCOUNT_A}`,
          "window-1": "fault-window-1",
          "window-2": "fault-window-2",
        }),
      },
      [ACCOUNT_B]: {
        run: record(`saved-${ACCOUNT_B}`),
        pins: pins({ saved: `host-${ACCOUNT_B}` }),
      },
    };
    const expectKept = async (service: DesktopStateService): Promise<void> => {
      expect(await ledgerFields(dir)).toEqual(ledgerBefore);
      for (const [accountId, kept] of Object.entries(expected)) {
        const loaded = await load(
          service,
          `reopen-${accountId}`,
          accountId,
          scan({}),
        );
        expect(valueOf(loaded, RUN_KEY)).toEqual(kept.run);
        expect(valueOf(loaded, PINS_KEY)).toEqual(kept.pins);
      }
    };
    await expectKept(second.service);
    await expectKept(
      startWithReceipts(createTrackedFs(new FsControl())).service,
    );
  });

  it("keeps an account a sign-out notice names with a receipt the unread ledger already holds", async () => {
    const dir = requireDirectory();
    const receipt: CredentialAccountRetirement = {
      accountHash: accountHash(ACCOUNT_A),
      id: "signed-out-once",
      epoch: 1,
    };
    const first = start(dir, new FsControl());
    await first.service.load();
    await first.service.observeAccountRetirements(keptReceipts([receipt]));
    await first.service.flush();
    await first.service.setItem({
      requestId: "saved-after-sign-in",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: record("saved-after-sign-in"),
    });
    await first.service.flush();
    const ledgerBefore = await ledgerFields(dir);

    const ledger = unreadableLedger();
    const second = startWithFs(dir, ledger.fs, routes);
    await second.service.load();
    await load(second.service, "window-a", ACCOUNT_A, scan({}));
    expect(
      await second.service.setPins({
        requestId: "pick-before-notice",
        id: { key: PINS_KEY, accountId: ACCOUNT_A },
        version: 1,
        changes: [{ surfaceKey: "window-1", hostId: "picked" }],
        clearRevision: 0,
      }),
    ).toMatchObject({ outcome: "held" });
    const fences: string[] = [];
    second.service.onAccountFence((fence) => fences.push(fence.kind));
    const firstNotices: boolean[] = [];
    await second.service.retireAccount({
      requestId: receipt.id,
      accountId: ACCOUNT_A,
      retirementId: receipt.id,
      accepted: (firstNotice) => firstNotices.push(firstNotice),
    });
    // The credential ends at once; its windows hear of no sign-out.
    expect(firstNotices).toEqual([false]);
    ledger.recover();
    await second.service.flush();

    expect(fences).not.toContain("retirement");
    expect(await ledgerFields(dir)).toEqual(ledgerBefore);
    const fresh = start(dir, new FsControl());
    const loaded = await load(fresh.service, "reopen-a", ACCOUNT_A, scan({}));
    expect(valueOf(loaded, RUN_KEY)).toEqual(record("saved-after-sign-in"));
    expect(valueOf(loaded, PINS_KEY)).toEqual({
      version: 1,
      state: { selections: { "window-1": "picked" } },
    });
  });

  it("removes an account a sign-out notice names with a new receipt while import.json cannot be read, once it reads", async () => {
    const dir = requireDirectory();
    const first = start(dir, new FsControl());
    await first.service.load();
    await first.service.setItem({
      requestId: "saved-run",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: record("saved-before-sign-out"),
    });
    await first.service.flush();

    const ledger = unreadableLedger();
    const second = startWithFs(dir, ledger.fs, routes);
    await second.service.load();
    const fences: string[] = [];
    second.service.onAccountFence((fence) => fences.push(fence.kind));
    await second.service.retireAccount({
      requestId: "new-sign-out",
      accountId: ACCOUNT_A,
      retirementId: "new-sign-out",
      accepted: () => undefined,
    });
    ledger.recover();
    await second.service.flush();

    expect(fences).toContain("retirement");
    expect((await ledgerFields(dir)).accountRetirements).toEqual({
      [accountHash(ACCOUNT_A)]: "new-sign-out",
    });
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
  });

  it("removes an account signed out while import.json could not be read, with the pick its window made meanwhile", async () => {
    const dir = requireDirectory();
    const receipts: CredentialAccountRetirement[] = [];
    const first = startReadingReceipts(
      dir,
      createTrackedFs(new FsControl()),
      receipts,
    );
    await first.service.load();
    await first.service.setItem({
      requestId: "saved-run",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: record("saved-before-sign-out"),
    });
    await first.service.flush();

    // Signed out by the CLI while import.json cannot be read.
    receipts.push({
      accountHash: accountHash(ACCOUNT_A),
      id: "cli-sign-out",
      epoch: 1,
    });
    const ledger = unreadableLedger();
    const second = startReadingReceipts(dir, ledger.fs, receipts);
    await second.service.load();
    await load(second.service, "window-a", ACCOUNT_A, scan({}));
    const held = await second.service.setPins({
      requestId: "pick-before-recovery",
      id: { key: PINS_KEY, accountId: ACCOUNT_A },
      version: 1,
      changes: [{ surfaceKey: "window-1", hostId: "picked" }],
      clearRevision: 0,
    });
    expect(held.outcome).toBe("held");

    ledger.recover();
    await second.service.flush();

    await expect(
      second.service.awaitDurable({ requestId: "pick-before-recovery" }),
    ).resolves.toMatchObject({ outcome: "refused" });
    expect((await ledgerFields(dir)).accountRetirements).toEqual({
      [accountHash(ACCOUNT_A)]: "cli-sign-out",
    });
    for (const file of [RUN_FILE, PINS_FILE]) {
      expect(await fileExists(accountPath(dir, file, ACCOUNT_A))).toBe(false);
    }
    const fresh = startReadingReceipts(
      dir,
      createTrackedFs(new FsControl()),
      receipts,
    );
    const loaded = await load(fresh.service, "reopen-a", ACCOUNT_A, scan({}));
    expect(valueOf(loaded, RUN_KEY)).toBeNull();
    expect(valueOf(loaded, PINS_KEY)).toBeNull();
  });

  it("judges a sign-out that arrives while recovery commits another, before the held picks replay", async () => {
    const dir = requireDirectory();
    const receipts: CredentialAccountRetirement[] = [];
    const first = startReadingReceipts(
      dir,
      createTrackedFs(new FsControl()),
      receipts,
    );
    await first.service.load();
    for (const accountId of [ACCOUNT_A, ACCOUNT_B]) {
      await first.service.setItem({
        requestId: `saved-${accountId}`,
        id: { key: RUN_KEY, accountId },
        value: record("saved"),
      });
    }
    await first.service.flush();

    const ledger = unreadableLedger();
    const second = startReadingReceipts(dir, ledger.fs, receipts);
    await second.service.load();
    await load(second.service, "window-b", ACCOUNT_B, scan({}));
    expect(
      await second.service.setPins({
        requestId: "pick-of-b",
        id: { key: PINS_KEY, accountId: ACCOUNT_B },
        version: 1,
        changes: [{ surfaceKey: "window-b", hostId: "picked" }],
        clearRevision: 0,
      }),
    ).toMatchObject({ outcome: "held" });
    receipts.push({
      accountHash: accountHash(ACCOUNT_A),
      id: "sign-out-a",
      epoch: 1,
    });
    await second.service.observeAccountRetirements(keptReceipts([...receipts]));
    // B is signed out while A's cutoff is being written.
    const writeFile = ledger.fs.writeFile;
    let observedB = false;
    ledger.fs.writeFile = async (path, text) => {
      if (!observedB && basename(path).startsWith("import.")) {
        observedB = true;
        receipts.push({
          accountHash: accountHash(ACCOUNT_B),
          id: "sign-out-b",
          epoch: 2,
        });
        await second.service.observeAccountRetirements(
          keptReceipts([...receipts]),
        );
      }
      await writeFile(path, text);
    };
    ledger.recover();
    await second.service.flush();

    expect(observedB).toBe(true);
    expect((await ledgerFields(dir)).accountRetirements).toEqual({
      [accountHash(ACCOUNT_A)]: "sign-out-a",
      [accountHash(ACCOUNT_B)]: "sign-out-b",
    });
    await expect(
      second.service.awaitDurable({ requestId: "pick-of-b" }),
    ).resolves.toMatchObject({ outcome: "refused" });
    for (const accountId of [ACCOUNT_A, ACCOUNT_B]) {
      for (const file of [RUN_FILE, PINS_FILE]) {
        expect(await fileExists(accountPath(dir, file, accountId))).toBe(false);
      }
    }
  });
});

const STAGING_KEY = "traycer-gui-app:worktree-intent-staging";
const STAGING_FILE = "worktree-intent-staging";
const routesWithoutStaging = DESKTOP_STATE_ROUTES.filter(
  (route) => route.key !== STAGING_KEY,
);

/** A Local Storage staging bucket as the renderer wrote it before the route. */
function stagingBucket(branch: string, stagingGeneration: number): string {
  return JSON.stringify({
    version: 2,
    state: {
      intentByKey: {
        "landing:host-1:draft-1": {
          entries: [
            {
              kind: "worktree",
              workspacePath: "/repo",
              isPrimary: true,
              repoIdentifier: null,
              branch: { type: "existing", name: branch },
            },
          ],
        },
      },
      consumeIdBySlot: {},
      stagingGeneration,
    },
  });
}

function stagedBranch(value: DesktopStateRecordValue | null): string | null {
  const text = JSON.stringify(value);
  const match = /"name":"([^"]+)"/.exec(text);
  return match === null ? null : (match[1] ?? null);
}

async function reopenStaging(
  dir: string,
  accountId: string,
): Promise<DesktopStateRecordValue | null> {
  const reopened = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
  await reopened.service.load();
  const loaded = await load(
    reopened.service,
    `reopen-staging-${accountId}`,
    accountId,
    scan({}),
  );
  return valueOf(loaded, STAGING_KEY);
}

async function importStaging(
  harness: Harness,
  accountId: string,
  branch: string,
): Promise<DesktopStateAccountRecords> {
  const loaded = await load(
    harness.service,
    `import-staging-${accountId}`,
    accountId,
    scan({ [STAGING_KEY]: stagingBucket(branch, 0) }),
  );
  await harness.service.flush();
  return loaded;
}

describe("worktree staging records", () => {
  it("retries staging reconciliation after discovery becomes available", async () => {
    const dir = requireDirectory();
    await importStaging(
      startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES),
      ACCOUNT_A,
      "pending-retirement",
    );
    const fs = createTrackedFs(new FsControl());
    const list = fs.readdir;
    let canList = false;
    fs.readdir = (path) =>
      canList ? list(path) : Promise.reject(transientIoError());
    const { service, clock } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const retirement = service.trackLandingStaging(
      {
        retiredState: (id) => (id === "draft-1" ? "retired" : "live"),
        retirementReady: () => true,
        onRetirementChange: () => () => undefined,
      },
      () => "shown",
    );
    try {
      await service.flush();
      expect(stagedBranch(await reopenStaging(dir, ACCOUNT_A))).toBe(
        "pending-retirement",
      );

      canList = true;
      clock.advance(1_000);
      await service.flush();
      expect(stagedBranch(await reopenStaging(dir, ACCOUNT_A))).toBeNull();
    } finally {
      retirement.dispose();
    }
  });

  it.each(["newer format", "unreadable"])(
    "reconciles a healthy staging bucket while another is %s",
    async (problem) => {
      const directory = requireDirectory();
      const initial = startWithRoutes(
        directory,
        new FsControl(),
        DESKTOP_STATE_ROUTES,
      );
      await importStaging(initial, ACCOUNT_A, "first-account-pick");
      await importStaging(initial, ACCOUNT_B, "second-account-pick");

      const blocked = accountPath(directory, STAGING_FILE, ACCOUNT_A);
      const healthy = accountPath(directory, STAGING_FILE, ACCOUNT_B);
      const newer = JSON.stringify({ formatVersion: 99, generation: 0 });
      const control = new FsControl();
      if (problem === "newer format") {
        await writeFile(blocked, newer);
      } else {
        control.readFileError = (path) =>
          path === blocked ? transientIoError() : null;
      }
      const fs = createTrackedFs(control);
      const list = fs.readdir;
      fs.readdir = async (path) => {
        const names = await list(path);
        return [...names].sort(
          (left, right) =>
            Number(right === basename(blocked)) -
            Number(left === basename(blocked)),
        );
      };
      const { service, clock } = startWithFs(
        directory,
        fs,
        DESKTOP_STATE_ROUTES,
      );
      await service.load();
      let retired = false;
      const worker = service.trackLandingStaging(
        {
          retiredState: () => (retired ? "retired" : "live"),
          retirementReady: () => true,
          onRetirementChange: () => () => undefined,
        },
        () => "shown",
      );
      try {
        await fs.settled();
        expect(await readFile(healthy, "utf8")).toContain(
          "second-account-pick",
        );
        retired = true;
        worker.reconcile();
        await fs.settled();
        expect(await readFile(healthy, "utf8")).not.toContain(
          "second-account-pick",
        );

        if (problem === "newer format") {
          expect(await readFile(blocked, "utf8")).toBe(newer);
        } else {
          expect(await readFile(blocked, "utf8")).toContain(
            "first-account-pick",
          );
          control.readFileError = () => null;
          clock.advance(1_000);
          await fs.settled();
          expect(await readFile(blocked, "utf8")).not.toContain(
            "first-account-pick",
          );
        }
      } finally {
        worker.dispose();
      }
    },
  );

  it("publishes a live pick to an account that joined during a later retirement hold", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    const { service } = harness;
    await importStaging(harness, ACCOUNT_A, "live-pick");
    let ready = true;
    const changes = new EventEmitter();
    const retirement = service.trackLandingStaging(
      {
        retiredState: () => (ready ? "live" : "unknown"),
        retirementReady: () => ready,
        onRetirementChange: (listener) => {
          changes.on("state", listener);
          return () => {
            changes.off("state", listener);
          };
        },
      },
      () => "shown",
    );
    await service.flush();
    const seen: Array<DesktopStateRecordValue | null> = [];
    const stop = service.onChange((change) => {
      if (change.kind === "record" && change.id.key === STAGING_KEY)
        seen.push(change.record.value);
    });
    try {
      ready = false;
      changes.emit("state");
      const during = await load(
        service,
        "join-while-held",
        ACCOUNT_A,
        scan({}),
      );
      expect(valueOf(during, STAGING_KEY)).toBeNull();
      expect(seen).toEqual([]);

      ready = true;
      changes.emit("state");
      await service.flush();
      expect(seen.map(stagedBranch)).toContain("live-pick");
    } finally {
      stop();
      retirement.dispose();
    }
  });

  it.each(["retired draft", "unshown placement"])(
    "rechecks a held staging edit for a %s",
    async (reason) => {
      const dir = requireDirectory();
      const { service } = startWithRoutes(
        dir,
        new FsControl(),
        DESKTOP_STATE_ROUTES,
      );
      await service.load();
      let ready = false;
      const recovered = new EventEmitter();
      const reconciliation = service.trackLandingStaging(
        {
          retiredState: (draftId) =>
            !ready
              ? "unknown"
              : draftId === "draft-1" && reason === "retired draft"
                ? "retired"
                : "live",
          retirementReady: () => ready,
          onRetirementChange: (listener) => {
            recovered.on("read", listener);
            return () => {
              recovered.off("read", listener);
            };
          },
        },
        (slot) =>
          slot === "landing:host-1:draft-1" && reason === "unshown placement"
            ? "unshown"
            : "pending",
      );
      try {
        const pick = (draftId: string) =>
          service.setItem({
            requestId: draftId,
            id: { key: STAGING_KEY, accountId: ACCOUNT_A },
            edit: {
              version: 2,
              fields: [],
              operation: {
                kind: "staging-merge",
                slot: `landing:host-1:${draftId}`,
                onlyMissing: false,
                entries: [
                  {
                    kind: "local",
                    workspacePath: `/${draftId}`,
                    repoIdentifier: null,
                    isPrimary: true,
                  },
                ],
              },
            },
          });
        await expect(pick("draft-1")).resolves.toMatchObject({
          outcome: "held",
        });
        await expect(pick("fresh-draft")).resolves.toMatchObject({
          outcome: "held",
        });

        ready = true;
        recovered.emit("read");
        await service.flush();
        await expect(
          service.awaitDurable({ requestId: "draft-1" }),
        ).resolves.toMatchObject({ outcome: "refused" });
        await expect(
          service.awaitDurable({ requestId: "fresh-draft" }),
        ).resolves.toMatchObject({ outcome: "durable" });
        const saved = JSON.stringify(await reopenStaging(dir, ACCOUNT_A));
        expect(saved).toContain("/fresh-draft");
        expect(saved).not.toContain("/draft-1");
      } finally {
        reconciliation.dispose();
      }
    },
  );

  it("filters a legacy staging scan against resolved placements", async () => {
    const directory = requireDirectory();
    const harness = startWithRoutes(
      directory,
      new FsControl(),
      DESKTOP_STATE_ROUTES,
    );
    await harness.service.load();
    const worker = harness.service.trackLandingStaging(
      {
        retiredState: () => "live",
        retirementReady: () => true,
        onRetirementChange: () => () => undefined,
      },
      (slot) => (slot === "landing:host-1:draft-1" ? "unshown" : "pending"),
    );
    try {
      const loaded = await importStaging(harness, ACCOUNT_A, "abandoned-host");
      expect(stagedBranch(valueOf(loaded, STAGING_KEY))).toBeNull();
      expect(
        stagedBranch(await reopenStaging(directory, ACCOUNT_A)),
      ).toBeNull();
    } finally {
      worker.dispose();
    }
  });

  it("imports an account's staging bucket once, without its generation", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();

    const loaded = await importStaging(harness, ACCOUNT_A, "feat/a");

    const body = await readBody(accountPath(dir, STAGING_FILE, ACCOUNT_A));
    expect(loaded.retiredKeys).toContain(STAGING_KEY);
    expect(JSON.stringify(body)).not.toContain("stagingGeneration");
    // A second launch still offering a bucket does not import it again.
    const again = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await again.service.load();
    await importStaging(again, ACCOUNT_A, "feat/later");
    expect(stagedBranch(await reopenStaging(dir, ACCOUNT_A))).toBe("feat/a");
  });

  it("removes the staging file on an in-app or CLI sign-out with the app open", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();
    await importStaging(harness, ACCOUNT_A, "feat/a");

    await harness.service.retireAccount({
      requestId: "sign-out-a",
      accountId: ACCOUNT_A,
      retirementId: "receipt-a",
      accepted: () => undefined,
    });
    await clockAdvance(harness.clock, harness.fs);

    expect(await fileExists(accountPath(dir, STAGING_FILE, ACCOUNT_A))).toBe(
      false,
    );
    expect(await reopenStaging(dir, ACCOUNT_A)).toBeNull();
  });

  it("removes the staging file at startup after a CLI logout while quit", async () => {
    const dir = requireDirectory();
    const first = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await first.service.load();
    await importStaging(first, ACCOUNT_A, "feat/a");

    const next = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await next.service.load();
    await next.service.observeAccountRetirements(
      keptReceipts([
        { accountHash: accountHash(ACCOUNT_A), id: "cli-receipt-a", epoch: 1 },
      ]),
    );
    await clockAdvance(next.clock, next.fs);

    expect(await fileExists(accountPath(dir, STAGING_FILE, ACCOUNT_A))).toBe(
      false,
    );
    expect(await reopenStaging(dir, ACCOUNT_A)).toBeNull();
  });

  it("declines a bucket saved before a retirement that predates the route", async () => {
    const dir = requireDirectory();
    // A build without the route signs A out while A's bucket stays in Local
    // Storage: only the account's staging cutoff records that retirement.
    const before = startWithRoutes(dir, new FsControl(), routesWithoutStaging);
    await before.service.load();
    await before.service.observeAccountRetirements(
      keptReceipts([
        { accountHash: accountHash(ACCOUNT_A), id: "cli-receipt-a", epoch: 1 },
      ]),
    );
    await clockAdvance(before.clock, before.fs);

    const upgraded = startWithRoutes(
      dir,
      new FsControl(),
      DESKTOP_STATE_ROUTES,
    );
    await upgraded.service.load();
    const loaded = await importStaging(upgraded, ACCOUNT_A, "feat/retired");

    expect(valueOf(loaded, STAGING_KEY)).toBeNull();
    expect(loaded.retiredKeys).toContain(STAGING_KEY);
    expect(await reopenStaging(dir, ACCOUNT_A)).toBeNull();
  });

  it("keeps A's staging through an outside switch to B and back", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();
    await importStaging(harness, ACCOUNT_A, "feat/a");

    await load(harness.service, "switch-to-b", ACCOUNT_B, scan({}));
    await harness.service.flush();

    expect(stagedBranch(await reopenStaging(dir, ACCOUNT_A))).toBe("feat/a");
  });

  it("removes the staging file on Clear local app state", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();
    await importStaging(harness, ACCOUNT_A, "feat/a");

    await harness.service.clear({ requestId: "clear-staging" });
    await clockAdvance(harness.clock, harness.fs);

    expect(await fileExists(accountPath(dir, STAGING_FILE, ACCOUNT_A))).toBe(
      false,
    );
    expect(await reopenStaging(dir, ACCOUNT_A)).toBeNull();
  });
});

function startReadingReceipts(
  directory: string,
  fs: TrackedFs,
  receipts: readonly CredentialAccountRetirement[],
): Harness {
  const clock = new FakeClock(START_MS);
  const service = new DesktopStateService({
    directory,
    routes,
    fs,
    clock,
    logger: new RecordingLogger(),
    readAccountRetirements: async () => keptReceipts([...receipts]),
  });
  return { clock, fs, service };
}

/**
 * A ledger that already retired these receipts, written by a build with no
 * judged-through mark, so the gap is judged without committing each in turn.
 */
async function seedRetiredReceipts(
  directory: string,
  receipts: readonly CredentialAccountRetirement[],
): Promise<void> {
  await writeFile(
    join(directory, "import.json"),
    JSON.stringify({
      formatVersion: 1,
      body: [],
      clearGeneration: 0,
      clearCutoff: 0,
      recordCutoffs: {},
      clearFiles: [],
      accountRetirements: Object.fromEntries(
        receipts.map(({ accountHash: hash, id }) => [hash, id]),
      ),
    }),
  );
}

/** The WAL after its cap dropped receipt 2: B's sign-out and 63 others kept. */
function droppedHistory(): CredentialRetirementHistory {
  return {
    receipts: Array.from({ length: 64 }, (_, index) => ({
      accountHash: accountHash(index === 0 ? ACCOUNT_B : `other-${index}`),
      id: index === 0 ? "receipt-b" : `receipt-${index}`,
      epoch: 3 + index,
    })),
    evictedThrough: 2,
  };
}

/** A folder whose import.json cannot be read until `recover`. */
function unreadableLedger(): { readonly fs: TrackedFs; recover(): void } {
  const fs = createTrackedFs(new FsControl());
  const readFile = fs.readFile;
  let unavailable = true;
  fs.readFile = async (path) => {
    if (unavailable && basename(path) === "import.json") {
      throw transientIoError();
    }
    return readFile(path);
  };
  return {
    fs,
    recover: () => {
      unavailable = false;
    },
  };
}

/** The ledger's cutoffs and receipts, without the list of retired keys. */
async function ledgerFields(
  directory: string,
): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(
    await readFile(join(directory, "import.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("import.json is not an object");
  }
  const fields: Record<string, unknown> = { ...parsed };
  delete fields.body;
  return fields;
}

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
